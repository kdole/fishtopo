"""`fishtopo build --region <name> [--steps merge relief dem contours mpa navaids land-topo land-photo] [--workers N] [--force]`."""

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
    build,
    coast,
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
STEPS = (*RASTER_STEPS, *LAYER_STEPS)
OPT_IN_STEPS = ("land-topo", "land-photo")  # only when named: big downloads (ADR-050)
BATHY_ATTRIBUTION = "Bathymetry: NOAA surveys H12110/H12113, USGS / CSUMB Seafloor Mapping Lab (CSMP), NOAA BlueTopo. Not for navigation."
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
        landmap.build_topo(cfg, reg.name, d)
    if "land-photo" in steps:
        landmap.build_photo(cfg, reg.name, reg.area_lonlat(), d)
    if not set(steps) & set(RASTER_STEPS):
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
    shore = coast.dry_land(
        d["work"], reg, build.region_blocks(cfg, reg, land)[0], land, cfg
    )
    tcfg, dcfg = cfg["tiles"], cfg["derive"]
    meta = {
        "name": f"FishTopo {reg.name}",
        "attribution": BATHY_ATTRIBUTION,
        "vertical_datum": "MLLW",
    }
    _, s, _, n = reg.bbox
    area = reg.area_work().area / 1e6  # km²: the polygon's (ADR-020), or the bbox's

    # Tiles outside a region polygon would be empty: not rendered (box regions: every tile).
    touching: dict[int, set] = {}

    def touching_set(z: int) -> set | None:
        """The zoom-z tiles touching the region polygon (None: a box region, every tile)."""
        if reg.polygon is None:
            return None
        if z not in touching:
            touching[z] = tiles.tiles_touching(reg.area_lonlat(), reg.bbox, z)
        return touching[z]

    def inside(z: int, x: int, y: int) -> bool:
        t = touching_set(z)
        return t is None or (x, y) in t

    lat = (s + n) / 2
    lv = levels(cfg, reg.name)

    def at(key: str):
        """Reader of a merge output with every level stacked (ADR-031), for tile grids."""
        return lambda tr, shp: stack.read(d["work"], key, "EPSG:3857", tr, shp)

    if "relief" in steps:
        ramp = render.load_ramp(REPO_DIR / "styles/ramps/depth-ft.txt")
        hs = dcfg["hillshade"]
        hd = tcfg["relief_hd"]
        top = hd["zoom"]

        def relief_zoom(cell):
            """Last relief zoom for data of this cell size: one past its data's zoom (ADR-017,
            ADR-025, ADR-031: 2 m → z17, 1 m → z18, 4 m → z16), at most relief_hd.zoom."""
            z = (
                tiles.data_zoom(cell, lat, tcfg["tile_size"])
                + tcfg["relief_zooms_past_data"]
            )
            return np.minimum(z, top)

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
            relief_zoom(cmax)
        )  # every tile up to here; past it, only where data is fine enough

        def zfac_at(z):
            return hs["z_factor"] * hs["z_factor_per_zoom_out"] ** max(
                reg.max_zoom - z, 0
            )

        def relief(z, tr, shp, px):
            # Hillshade from the full DEM (land included) so the coast edge isn't a false cliff.
            # Levels coarser than the pixels are interpolated (averaging would give blocky steps),
            # finer ones averaged (`stack.read`).
            zf = np.minimum(at("dem_full")(tr, shp), hs["land_cap_m"])
            rgb = render.relief_rgb(zf, px, ramp, hs, zfac_at(z), dcfg["band_gradient"])
            if zfac_at(z) != hs["z_factor"] and z >= full:
                # Areas whose relief ends at this zoom are shaded as at the max zoom (ADR-031): the
                # app shows their last tiles enlarged next to max-zoom tiles of finer areas.
                cl = render.fill_nearest(at("cell")(tr, shp))
                ends = relief_zoom(cl) <= z
                if ends.any():
                    from scipy.ndimage import gaussian_filter

                    wgt = gaussian_filter(
                        ends.astype("float64"), cfg["fine_blend_m"] / 2 / px
                    )
                    alt = render.relief_rgb(
                        zf, px, ramp, hs, hs["z_factor"], dcfg["band_gradient"]
                    )
                    rgb = (
                        (rgb * (1 - wgt[..., None]) + alt * wgt[..., None])
                        .round()
                        .astype("uint8")
                    )
            a = tiles.water_alpha(shore, tr, shp)
            if reg.polygon:  # cut at the polygon (outputs are stored a little past it)
                a = tiles.inside_alpha(reg.area_lonlat(), a, tr)
            a[np.isnan(zf)] = 0  # no data (the water-only DEM is NaN wherever this is)
            return np.dstack([rgb, a])

        picks = {}
        for z in range(full + 1, top + 1):
            hd_zoom = z > reg.relief_max_zoom
            frac = tiles.tile_fractions(
                at("cell"),
                reg.bbox,
                z,
                lambda c, z=z: relief_zoom(c) >= z,
                16 if hd_zoom else 32,
                want=touching_set(z),
            )
            mf = hd["min_fraction"] if hd_zoom else 0.0
            picks[z] = {k for k, f in frac.items() if f > 0 and f >= mf}
        last = max([full, *(z for z, p in picks.items() if p)])
        out = d["out"] / "bathy-relief.pmtiles"
        st = tiles.write_pyramid(
            out,
            reg.bbox,
            range(reg.min_zoom, last + 1),
            tcfg["tile_size"],
            relief,
            tcfg["relief_format"],
            tcfg["relief_quality"],
            {**meta, "layer": "relief"},
            tcfg["relief_webp_method"],
            want=lambda z, x, y: inside(z, x, y) and (z <= full or (x, y) in picks[z]),
        )
        tiles.write_stats(d["out"] / "bathy-relief.stats.json", st, area)
        (d["out"] / "relief.json").write_text(
            json.dumps({"full_zoom": full, "max_zoom": last})
        )
        # z18 used to be a file of its own (ADR-025); it's now one of the partial zooms
        (d["out"] / "bathy-relief-hd.pmtiles").unlink(missing_ok=True)
        (d["out"] / "bathy-relief-hd.stats.json").unlink(missing_ok=True)

    if "dem" in steps:
        q = tcfg["dem_quantum_m"]
        cap = dcfg["hillshade"]["land_cap_m"]

        def dem(z, tr, shp, px):
            # Land capped (the app draws land on top; avoids cliff noise), rounded to q (compression).
            zz = np.minimum(at("dem_full")(tr, shp), cap)
            return render.terrarium(np.round(zz / q) * q)

        # One zoom, for tap-for-depth only (ADR-026).
        out = d["out"] / "bathy-dem.pmtiles"
        st = tiles.write_pyramid(
            out,
            reg.bbox,
            range(tcfg["dem_zoom"], tcfg["dem_zoom"] + 1),
            tcfg["tile_size"],
            dem,
            tcfg["dem_format"],
            0,
            {**meta, "layer": "dem", "encoding": "terrarium"},
            want=inside,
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
            args.workers,
            args.force,
            {L: reg if L == reg.res else grid_on(reg, L, o) for L, o in lv},
            build.region_blocks(cfg, reg, land)[0],
        )

    # Land polygon for the app to draw above the bathymetry (ADR-011): the coast matches the mask exactly.
    (d["out"] / "land.geojson").write_text(coast.geojson(shore))
    (d["out"] / "manifest.json").write_text(
        json.dumps(
            {
                "region": reg.name,
                "bbox": reg.bbox,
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
                },
                "attribution": attribution(cfg, d["out"]),
            },
            indent=1,
        )
    )
    log.info("done in %.1f s → %s", time.time() - t0, d["out"])


EXTRA_LAYERS = {
    "mpa": "mpa.geojson",
    "navaids": "navaids.pmtiles",
    "land-topo": "land-topo.pmtiles",
    "land-topo-fine": "land-topo-fine.pmtiles",
    "land-contours": "land-contours.pmtiles",
    "land-places": "land-places.geojson",
    "land-photo": "land-photo.pmtiles",
    "land-photo-fine": "land-photo-fine.pmtiles",
}  # manifest key → file


def extra_layers(out) -> dict[str, str]:
    """Layers built by their own steps (not every build writes them) that exist: manifest key → file."""
    return {k: f for k, f in EXTRA_LAYERS.items() if (out / f).exists()}


def attribution(cfg: dict, out) -> str:
    """The manifest's attribution line: each extra layer's source, then the bathymetry's (which ends
    with "Not for navigation."). The land map's credit is with its sources in the app."""
    return " ".join(
        [
            *(cfg[k]["attribution"] for k in extra_layers(out) if k in LAYER_STEPS),
            BATHY_ATTRIBUTION,
        ]
    )


def update_manifest(cfg: dict, out) -> None:
    """After steps that don't touch the bathymetry: add their layers to the region's manifest."""
    path = out / "manifest.json"
    if not path.exists():
        raise SystemExit(f"no manifest in {out}: build the region's bathymetry first")
    m = json.loads(path.read_text())
    m["layers"].update(extra_layers(out))
    m["attribution"] = attribution(cfg, out)
    m["built"] = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
    path.write_text(json.dumps(m, indent=1))


def cmd_publish(args):
    cfg = load_config()
    reg = region(cfg, args.region)
    out = dirs(cfg, reg.name)["out"]
    if not (out / "manifest.json").exists():
        raise SystemExit(
            f"nothing built for {reg.name}: run `fishtopo build --region {reg.name}`"
        )
    publish.run(cfg, reg.name, out, args.dry_run, args.force, args.verify_only)


def main():
    p = argparse.ArgumentParser(prog="fishtopo")
    sub = p.add_subparsers(dest="cmd", required=True)
    b = sub.add_parser("build", help="build a region's tilesets")
    b.add_argument("--region", required=True)
    b.add_argument("--steps", nargs="+", choices=(*STEPS, *OPT_IN_STEPS))
    b.add_argument(
        "--workers",
        type=int,
        help="merge blocks in parallel (default: config blocks.workers)",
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
    pb.set_defaults(func=cmd_publish)
    args = p.parse_args()
    logging.basicConfig(
        level=logging.INFO,
        format="%(asctime)s %(name)s %(message)s",
        datefmt="%H:%M:%S",
    )
    args.func(args)
