"""`fishtopo build --region <name> [--steps merge relief dem contours] [--workers N] [--force]`."""

from __future__ import annotations

import argparse
import json
import logging
import time

import numpy as np
from rasterio.enums import Resampling
from shapely.geometry import shape

from . import build, contours, render, tiles
from .config import REPO_DIR, dirs, load_config, region

STEPS = ("merge", "relief", "dem", "contours")
log = logging.getLogger("fishtopo")


def cmd_build(args):
    cfg = load_config()
    reg = region(cfg, args.region)
    d = dirs(cfg, reg.name)
    steps = args.steps or STEPS
    paths = build.outputs(d["work"])
    t0 = time.time()
    if "merge" in steps:
        build.run(cfg, reg, d["raw"], d["work"], args.workers, args.force)
    elif not paths["dem_full"].exists():
        raise SystemExit(f"no {paths['dem_full'].name}: run the merge step first")
    land = shape(json.loads(paths["land"].read_text())["geometry"])
    tcfg, dcfg = cfg["tiles"], cfg["derive"]
    meta = {
        "name": f"FishTopo {reg.name}",
        "attribution": "Bathymetry: NOAA surveys H12110/H12113, USGS / CSUMB Seafloor Mapping Lab (CSMP), NOAA BlueTopo. Not for navigation.",
        "vertical_datum": "MLLW",
    }
    w, s, e, n = reg.bbox
    area = (e - w) * 111.32 * np.cos(np.radians((s + n) / 2)) * (n - s) * 110.57

    if "relief" in steps:
        ramp = render.load_ramp(REPO_DIR / "styles/ramps/depth-ft.txt")
        hs = dcfg["hillshade"]

        def relief(z, tr, shp, px):
            # Hillshade from the full DEM (land included) so the coast edge isn't a false cliff.
            # Past the data's zoom, interpolate (averaging would give blocky 2 m steps).
            rs = Resampling.average if z <= reg.max_zoom else Resampling.bilinear
            zf = np.minimum(
                tiles.warp_to(paths["dem_full"], tr, shp, rs), hs["land_cap_m"]
            )
            zw = tiles.warp_to(paths["dem"], tr, shp, rs)
            zfac = hs["z_factor"] * hs["z_factor_per_zoom_out"] ** max(
                reg.max_zoom - z, 0
            )
            rgb = render.relief_rgb(zf, px, ramp, hs, zfac, dcfg["band_gradient"])
            a = tiles.water_alpha(land, tr, shp)
            a[np.isnan(zw) & np.isnan(zf)] = 0
            return np.dstack([rgb, a])

        out = d["out"] / "bathy-relief.pmtiles"
        st = tiles.write_pyramid(
            out,
            reg.bbox,
            range(reg.min_zoom, reg.relief_max_zoom + 1),
            tcfg["tile_size"],
            relief,
            tcfg["relief_format"],
            tcfg["relief_quality"],
            {**meta, "layer": "relief"},
            tcfg["relief_webp_method"],
        )
        tiles.write_stats(d["out"] / "bathy-relief.stats.json", st, area)

        # One more zoom only where the data has ≤ 1 m cells, as an overlay file (ADR-025).
        hd = tcfg["relief_hd"]
        out_hd = d["out"] / "bathy-relief-hd.pmtiles"
        if not paths["cell"].exists():
            log.warning("no %s: run the merge step for relief-hd", paths["cell"].name)
            frac = {}
        else:
            frac = tiles.tile_fractions(
                paths["cell"], reg.bbox, hd["zoom"], lambda c: c <= hd["max_cell_m"]
            )
        pick = {k for k, f in frac.items() if f >= hd["min_fraction"]}
        if pick and hd["zoom"] > reg.relief_max_zoom:
            st = tiles.write_pyramid(
                out_hd,
                reg.bbox,
                range(hd["zoom"], hd["zoom"] + 1),
                tcfg["tile_size"],
                relief,
                tcfg["relief_format"],
                tcfg["relief_quality"],
                {**meta, "layer": "relief-hd"},
                tcfg["relief_webp_method"],
                want=lambda z, x, y: (x, y) in pick,
            )
            tiles.write_stats(d["out"] / "bathy-relief-hd.stats.json", st, area)
        else:
            log.info("no relief-hd tiles: no data with cells ≤ %s m", hd["max_cell_m"])
            out_hd.unlink(missing_ok=True)
            (d["out"] / "bathy-relief-hd.stats.json").unlink(missing_ok=True)

    if "dem" in steps:
        q = tcfg["dem_quantum_m"]
        cap = dcfg["hillshade"]["land_cap_m"]

        def dem(z, tr, shp, px):
            # Land capped (the app draws land on top; avoids cliff noise), rounded to q (compression).
            zz = np.minimum(tiles.warp_to(paths["dem_full"], tr, shp), cap)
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
        )
        tiles.write_stats(d["out"] / "bathy-dem.stats.json", st, area)

    if "contours" in steps:
        contours.build(
            paths["dem"],
            d["work"],
            d["out"] / "contours.pmtiles",
            dcfg["contours"],
            reg,
            cfg["blocks"],
            args.workers,
            args.force,
        )

    # Land polygon for the app to draw above the bathymetry (ADR-011): the coast matches the mask exactly.
    (d["out"] / "land.geojson").write_text(paths["land"].read_text())
    (d["out"] / "manifest.json").write_text(
        json.dumps(
            {
                "region": reg.name,
                "bbox": reg.bbox,
                "min_zoom": reg.min_zoom,
                "max_zoom": reg.max_zoom,
                "relief_max_zoom": reg.relief_max_zoom,
                "built": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
                "layers": {
                    **{
                        k: f"{k}.pmtiles"
                        for k in (
                            "bathy-relief",
                            "bathy-relief-hd",
                            "bathy-dem",
                            "contours",
                        )
                        if (d["out"] / f"{k}.pmtiles").exists()
                    },
                    "land": "land.geojson",
                },
                "dem": {
                    "encoding": "terrarium",
                    "format": tcfg["dem_format"],
                    "zoom": tcfg["dem_zoom"],
                },
                "attribution": meta["attribution"],
            },
            indent=1,
        )
    )
    log.info("done in %.1f s → %s", time.time() - t0, d["out"])


def main():
    p = argparse.ArgumentParser(prog="fishtopo")
    sub = p.add_subparsers(dest="cmd", required=True)
    b = sub.add_parser("build", help="build a region's tilesets")
    b.add_argument("--region", required=True)
    b.add_argument("--steps", nargs="+", choices=STEPS)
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
    args = p.parse_args()
    logging.basicConfig(
        level=logging.INFO,
        format="%(asctime)s %(name)s %(message)s",
        datefmt="%H:%M:%S",
    )
    args.func(args)
