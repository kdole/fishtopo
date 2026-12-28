"""`fishtopo build --region <name> [--steps merge relief dem contours confidence mpa navaids land-topo land-photo] [--workers N] [--force]`."""

from __future__ import annotations

import argparse
import json
import logging
import time

import numpy as np
import rasterio
from rasterio.windows import Window
from shapely.geometry import shape
from shapely.geometry.polygon import orient

from . import (
    bathy,
    build,
    check,
    coast,
    confidence,
    contours,
    landmap,
    mpa,
    navaids,
    publish,
    render,
    stack,
    tiles,
)
from .config import REPO_DIR, dirs, grid_on, levels, load_config, region

RASTER_STEPS = ("merge", "relief", "dem", "contours")
LAYER_STEPS = ("mpa", "navaids")  # need only the region outline (ADR-045, ADR-046)
STEPS = (
    *RASTER_STEPS,
    "confidence",
    *LAYER_STEPS,
)  # confidence: needs the merge (ADR-073)
OPT_IN_STEPS = ("land-topo", "land-photo")  # only when named: big downloads (ADR-050)
CSUMB_ATTRIBUTION = "Seafloor off San Gregorio, Big Sur, Point Cabrillo and Cordell Bank: Seafloor Mapping Lab, California State University Monterey Bay."
USGS_ATTRIBUTION = "Tomales Bay, Rittenburg Bank and Farallon Escarpment: U.S. Geological Survey (OFR 2008-1237, 2014-1234)."
TOPOBATHY_ATTRIBUTION = "Gaps near shore: NOAA 2009-2011 California topobathy."
BATHY_ATTRIBUTION = "Bathymetry: NOAA surveys H12110/H12113, USGS / CSUMB Seafloor Mapping Lab (CSMP), USACE JALBTCX lidar, NOAA BlueTopo. Not for navigation."
SFBAY_ATTRIBUTION = (
    "SF Bay: U.S. Geological Survey (Fregoso, Jaffe and Foxgrover 2021)."
)
GMRT_ATTRIBUTION = "Deep water: GMRT (Ryan and others 2009, CC BY 4.0)."
log = logging.getLogger("fishtopo")


def cmd_build(args):
    cfg = load_config()
    reg = region(cfg, args.region)
    d = dirs(cfg, reg.name)
    steps = args.steps or STEPS
    paths = build.outputs(d["work"])
    t0 = time.time()
    if "mpa" in steps:
        mpa.build(cfg["mpa"], d["raw"], reg.area_lonlat(), d["out"] / "mpa.geojson")
    if "navaids" in steps:
        navaids.build(
            cfg["navaids"],
            d["raw"],
            d["work"],
            reg.area_lonlat(),
            d["out"] / "navaids.pmtiles",
        )
    if set(steps) & set(OPT_IN_STEPS) and set(steps) & set(RASTER_STEPS):
        raise SystemExit("build the bathymetry first, then the land steps alone")
    if "land-topo" in steps:
        landmap.build_topo(cfg, reg.name, reg.area_lonlat(), d)
    if "land-photo" in steps:
        landmap.build_photo(cfg, reg.name, reg.area_lonlat(), d)
    if not set(steps) & set(RASTER_STEPS):
        if "confidence" in steps:
            build_confidence(cfg, reg, d, args.workers)
        update_manifest(cfg, d["out"])
        log.info("done in %.1f s → %s", time.time() - t0, d["out"])
        return
    if "merge" in steps:
        build.run(cfg, reg, d["raw"], d["work"], args.workers, args.force)
    elif not stack.exists(d["work"]):
        raise SystemExit("no merged levels in work/: run the merge step first")
    land = shape(json.loads(paths["land"].read_text())["geometry"])
    # The outputs' coast: OSM land grown by the surveys' dry ground beside it (ADR-039); the merge and
    # the choice of blocks keep the OSM polygon.
    workers = args.workers or cfg["tiles"]["workers"]
    shore = coast.dry_land(
        d["work"], reg, build.region_blocks(cfg, reg, land)[0], land, cfg, workers
    )
    tcfg, dcfg = cfg["tiles"], cfg["derive"]
    meta = {
        "name": f"FishTopo {reg.name}",
        "attribution": bathy_attribution(reg.sources),
        "vertical_datum": "MLLW",
    }
    _, s, _, n = reg.extent
    area = reg.area_work().area / 1e6  # km²: the polygon's (ADR-020), or the bbox's

    # Tiles outside a region polygon would be empty: not rendered (box regions: every tile).
    touching: dict[int, set] = {}

    def touching_set(z: int) -> set | None:
        """The zoom-z tiles touching the region polygon (None: a box region, every tile)."""
        if reg.polygon is None:
            return None
        if z not in touching:
            touching[z] = tiles.tiles_touching(reg.area_lonlat(), reg.extent, z)
        return touching[z]

    def inside(z: int, x: int, y: int) -> bool:
        t = touching_set(z)
        return t is None or (x, y) in t

    lat = (s + n) / 2
    lv = levels(cfg, reg.name)

    block_m = tcfg["max_block_m"]

    if "relief" in steps:
        ramp = render.load_ramp(REPO_DIR / "styles/ramps/depth-ft.txt")
        hd = tcfg["relief_hd"]
        top = hd["zoom"]

        cl_paths = stack.level_paths(d["work"], "cell")
        cmax = -np.inf
        with rasterio.open(
            cl_paths[max(cl_paths)]
        ) as c:  # the coarsest level covers everything
            for r0 in range(
                0, c.height, 2048
            ):  # in strips: big regions' mosaics don't fit in memory
                win = Window(0, r0, c.width, min(2048, c.height - r0))
                cells = c.read(1, window=win)
                if np.isfinite(cells).any():
                    cmax = max(cmax, float(np.nanmax(cells)))
        cmax = cmax if np.isfinite(cmax) else reg.res
        full = int(
            bathy.relief_zoom(tcfg, lat, cmax)
        )  # every tile up to here; past it, only where data is fine enough

        relief = bathy.Relief(
            d["work"],
            shore,
            reg.area_lonlat() if reg.polygon else None,
            lat,
            reg.max_zoom,
            full,
            ramp,
            cfg,
        )

        picks = {}
        for z in range(full + 1, top + 1):
            hd_zoom = z > reg.relief_max_zoom
            frac = tiles.tile_fractions(
                bathy.CellSize(d["work"]),
                reg.extent,
                z,
                bathy.FineEnough(tcfg, lat, z),
                16 if hd_zoom else 32,
                want=touching_set(z),
                workers=workers,
            )
            mf = hd["min_fraction"] if hd_zoom else 0.0
            picks[z] = {k for k, f in frac.items() if f > 0 and f >= mf}
        last = max([full, *(z for z, p in picks.items() if p)])
        out = d["out"] / "bathy-relief.pmtiles"
        st = tiles.write_pyramid(
            out,
            reg.extent,
            range(reg.min_zoom, last + 1),
            tcfg["tile_size"],
            relief,
            tcfg["relief_format"],
            tcfg["relief_quality"],
            {**meta, "layer": "relief"},
            tcfg["relief_webp_method"],
            want=lambda z, x, y: inside(z, x, y) and (z <= full or (x, y) in picks[z]),
            workers=workers,
            max_block_m=block_m,
        )
        tiles.write_stats(d["out"] / "bathy-relief.stats.json", st, area)
        (d["out"] / "relief.json").write_text(
            json.dumps({"full_zoom": full, "max_zoom": last})
        )
        # z18 used to be a file of its own (ADR-025); it's now one of the partial zooms
        (d["out"] / "bathy-relief-hd.pmtiles").unlink(missing_ok=True)
        (d["out"] / "bathy-relief-hd.stats.json").unlink(missing_ok=True)

    if "dem" in steps:
        dem = bathy.Dem(
            d["work"], dcfg["hillshade"]["land_cap_m"], tcfg["dem_quantum_m"]
        )

        # For tap-for-depth only (ADR-026): a coarse zoom everywhere, the fine one where it adds
        # something (ADR-063).
        fine, coarse = tcfg["dem_zoom"], tcfg["dem_coarse_zoom"]
        near = {
            k
            for src, test in (
                (bathy.CellSize(d["work"]), bathy.Below(tcfg["dem_fine"]["cell_m"])),
                (bathy.Depth(d["work"]), bathy.Below(tcfg["dem_fine"]["depth_m"])),
            )
            for k, f in tiles.tile_fractions(
                src,
                reg.extent,
                fine,
                test,
                32,
                want=touching_set(fine),
                workers=workers,
            ).items()
            if f > 0
        }
        out = d["out"] / "bathy-dem.pmtiles"
        st = tiles.write_pyramid(
            out,
            reg.extent,
            (coarse, fine),
            tcfg["tile_size"],
            dem,
            tcfg["dem_format"],
            0,
            {**meta, "layer": "dem", "encoding": "terrarium"},
            want=lambda z, x, y: inside(z, x, y) and (z < fine or (x, y) in near),
            workers=workers,
            max_block_m=block_m,
        )
        tiles.write_stats(d["out"] / "bathy-dem.stats.json", st, area)

    if "contours" in steps:
        contours.build(
            d["work"],
            shore,
            d["work"],
            d["out"] / "contours.pmtiles",
            dcfg["contours"],
            reg,
            cfg["blocks"],
            workers,
            args.force,
            {L: reg if L == reg.res else grid_on(reg, L, o) for L, o in lv},
            build.region_blocks(cfg, reg, land)[0],
        )

    if "confidence" in steps:
        build_confidence(cfg, reg, d, args.workers)

    # Land polygon for the app to draw above the bathymetry (ADR-011): the coast matches the mask exactly.
    (d["out"] / "land.geojson").write_text(coast.geojson(shore))
    (d["out"] / "manifest.json").write_text(
        json.dumps(
            {
                "region": reg.name,
                "bbox": reg.extent,
                # region polygon (lon/lat ring, clockwise: the app cuts it out of its outside mask)
                "polygon": list(orient(reg.area_lonlat(), sign=-1.0).exterior.coords)
                if reg.polygon
                else None,
                "min_zoom": reg.min_zoom,
                "max_zoom": reg.max_zoom,
                # relief: every tile to full_zoom, then only where the data is fine enough, to
                # max_zoom (ADR-031); the app draws one source per partial zoom
                "relief": json.loads((d["out"] / "relief.json").read_text())
                if (d["out"] / "relief.json").exists()
                else None,
                "built": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
                "layers": {
                    **{
                        k: f"{k}.pmtiles"
                        for k in (
                            "bathy-relief",
                            "bathy-dem",
                            "contours",
                        )
                        if (d["out"] / f"{k}.pmtiles").exists()
                    },
                    "land": "land.geojson",
                    **extra_layers(d["out"]),
                },
                "dem": {
                    "encoding": "terrarium",
                    "format": tcfg["dem_format"],
                    "zoom": tcfg["dem_zoom"],
                    "coarse_zoom": tcfg["dem_coarse_zoom"],
                },
                "attribution": attribution(cfg, d["out"], reg.sources),
            },
            indent=1,
        )
    )
    log.info("done in %.1f s → %s", time.time() - t0, d["out"])


def build_confidence(cfg: dict, reg, d: dict, workers: int | None) -> None:
    confidence.build(
        cfg,
        reg,
        d["work"],
        d["out"] / "confidence.pmtiles",
        workers or cfg["blocks"]["workers"],
    )


EXTRA_LAYERS = {
    "confidence": "confidence.pmtiles",
    "mpa": "mpa.geojson",
    "navaids": "navaids.pmtiles",
    "land-topo": "land-topo.pmtiles",
    "land-contours": "land-contours.pmtiles",
    "land-places": "land-places.geojson",
    "land-photo": "land-photo.pmtiles",
    "land-photo-fine": "land-photo-fine.pmtiles",
}  # manifest key → file


def extra_layers(out) -> dict[str, str]:
    """Layers built by their own steps (not every build writes them) that exist: manifest key → file."""
    return {k: f for k, f in EXTRA_LAYERS.items() if (out / f).exists()}


def bathy_attribution(sources) -> str:
    extra = [
        ("usgs_sfbay", SFBAY_ATTRIBUTION),
        ("csumb_bigsur", CSUMB_ATTRIBUTION),
        ("usgs_rittenburg", USGS_ATTRIBUTION),
        ("noaa_topobathy", TOPOBATHY_ATTRIBUTION),
        ("gmrt", GMRT_ATTRIBUTION),
    ]
    return " ".join([*(a for n, a in extra if n in sources), BATHY_ATTRIBUTION])


def attribution(cfg: dict, out, sources=()) -> str:
    """The manifest's attribution line: each extra layer's source, then the bathymetry's (which ends
    with "Not for navigation."). The land map's credit is with its sources in the app."""
    return " ".join(
        [
            *(cfg[k]["attribution"] for k in extra_layers(out) if k in LAYER_STEPS),
            bathy_attribution(sources),
        ]
    )


def update_manifest(cfg: dict, out) -> None:
    """After steps that don't touch the bathymetry: add their layers to the region's manifest."""
    path = out / "manifest.json"
    if not path.exists():
        raise SystemExit(f"no manifest in {out}: build the region's bathymetry first")
    m = json.loads(path.read_text())
    m["layers"].update(extra_layers(out))
    m["attribution"] = attribution(cfg, out, cfg["regions"][m["region"]]["sources"])
    m["built"] = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
    path.write_text(json.dumps(m, indent=1))


def cmd_publish(args):
    cfg = load_config()
    reg = region(cfg, args.region)
    if args.rollback is not None:
        publish.rollback(cfg, reg.name, args.rollback)
        return
    d = dirs(cfg, reg.name)
    out = d["out"]
    if not (out / "manifest.json").exists():
        raise SystemExit(
            f"nothing built for {reg.name}: run `fishtopo build --region {reg.name}`"
        )

    def check_depths() -> list[str]:
        c = cfg["publish"]["check"]
        pts = check.soundings(d["raw"], reg.area_lonlat(), c["min_band"])
        return check.depths(out / "bathy-dem.pmtiles", pts, c)

    publish.run(
        cfg,
        reg.name,
        out,
        args.dry_run,
        args.force,
        args.verify_only,
        None if args.skip_checks else check_depths,
    )


def cmd_prune(args):
    publish.prune(load_config(), args.region, args.keep, args.delete)


def main():
    p = argparse.ArgumentParser(prog="fishtopo")
    sub = p.add_subparsers(dest="cmd", required=True)
    b = sub.add_parser("build", help="build a region's tilesets")
    b.add_argument("--region", required=True)
    b.add_argument("--steps", nargs="+", choices=(*STEPS, *OPT_IN_STEPS))
    b.add_argument(
        "--workers",
        type=int,
        help="worker processes in every step (default: config blocks.workers, tiles.workers)",
    )
    b.add_argument(
        "--force",
        action="store_true",
        help="rebuild every block, even those whose inputs haven't changed",
    )
    b.set_defaults(func=cmd_build)
    pb = sub.add_parser(
        "publish",
        help="upload a region's outputs to R2 and point its manifest at them (ADR-042)",
    )
    pb.add_argument("--region", required=True)
    pb.add_argument(
        "--dry-run",
        action="store_true",
        help="show what would be uploaded; change nothing",
    )
    pb.add_argument(
        "--force",
        action="store_true",
        help="publish a new build even if nothing changed",
    )
    pb.add_argument(
        "--verify-only",
        action="store_true",
        help="only check the live build through the public URL (range requests, CORS)",
    )
    pb.add_argument(
        "--skip-checks",
        action="store_true",
        help="publish although a layer shrank or depths are off the chart's (ADR-077)",
    )
    pb.add_argument(
        "--rollback",
        metavar="BUILD",
        nargs="?",
        const="",
        help="make an earlier build live again; without BUILD, list them",
    )
    pb.set_defaults(func=cmd_publish)
    pr = sub.add_parser(
        "prune",
        help="list a region's files on R2 that no kept build uses; --delete deletes them (ADR-085)",
    )
    pr.add_argument("--region", required=True)
    pr.add_argument(
        "--keep",
        type=int,
        metavar="N",
        help="builds to keep, the live one included (default: config publish.keep_builds)",
    )
    pr.add_argument(
        "--delete", action="store_true", help="delete them; this can't be undone"
    )
    pr.set_defaults(func=cmd_prune)
    args = p.parse_args()
    logging.basicConfig(
        level=logging.INFO,
        format="%(asctime)s %(name)s %(message)s",
        datefmt="%H:%M:%S",
    )
    args.func(args)
