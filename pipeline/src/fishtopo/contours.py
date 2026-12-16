"""Depth contours in feet, per processing block (ADR-028): smoothed DEM → gdal_contour on each block's
core plus a margin → lines clipped to the core → pieces joined across block edges → GeoJSON
(EPSG:4326) → tippecanoe → PMTiles."""

from __future__ import annotations

import json
import logging
import os
import subprocess
import time
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

import numpy as np
import rasterio
from rasterio.windows import Window
from scipy.ndimage import gaussian_filter

from .config import Block, Region, blocks

log = logging.getLogger(__name__)

TRUNCATE = 4.0  # scipy's default Gaussian truncation, in sigmas


def smooth_px(sigma_px: float) -> int:
    """Pixels the smoothing reaches (scipy's kernel radius)."""
    return int(TRUNCATE * sigma_px + 0.5)


def smoothed_feet(z: np.ndarray, sigma_px: float) -> np.ndarray:
    """Depth in feet (positive down) of the σ-smoothed elevation; NaN where there's no water data."""
    valid = ~np.isnan(z)
    # Normalized convolution so the coast edge isn't pulled toward 0 by NaN filling.
    num = gaussian_filter(np.where(valid, z, 0.0), sigma_px, truncate=TRUNCATE)
    den = gaussian_filter(valid.astype("float64"), sigma_px, truncate=TRUNCATE)
    zs = np.where(valid & (den > 0.2), num / np.maximum(den, 1e-9), np.nan)
    return -zs / 0.3048


def margin_px(sigma_m: float, res: float) -> int:
    """Margin around a block core for its contours: the smoothing's reach plus 2 px, so every grid
    cell gdal_contour traces inside the core has exactly the whole-region smoothed values."""
    return smooth_px(sigma_m / res) + 2


def _window(reg: Region, b: Block, m: int) -> tuple[Window, tuple[int, int]]:
    r0, r1 = max(b.core[0].start - m, 0), min(b.core[0].stop + m, reg.height)
    c0, c1 = max(b.core[1].start - m, 0), min(b.core[1].stop + m, reg.width)
    return Window(c0, r0, c1 - c0, r1 - r0), (r0, c0)


def block_lines(
    dem: Path, reg: Region, b: Block, sigma_m: float, interval_ft: float, tmp: Path
) -> list[tuple[float, list]]:
    """Contour lines of one block's core, in the working CRS: (depth_ft, coordinates) per piece."""
    from shapely import box, get_parts
    from shapely.geometry import shape

    win, _ = _window(reg, b, margin_px(sigma_m, reg.res))
    with rasterio.open(dem) as d:
        z = d.read(1, window=win, masked=True).filled(np.nan).astype("float64")
        t = d.window_transform(win)
        crs = d.crs
    ft = smoothed_feet(z, sigma_m / reg.res)
    tif, raw = tmp.with_suffix(".tif"), tmp.with_suffix(".geojson")
    tif.parent.mkdir(parents=True, exist_ok=True)
    with rasterio.open(
        tif,
        "w",
        driver="GTiff",
        width=ft.shape[1],
        height=ft.shape[0],
        count=1,
        dtype="float32",
        crs=crs,
        transform=t,
        nodata=-9999.0,
    ) as o:
        o.write(np.where(np.isnan(ft), -9999.0, ft).astype("float32"), 1)
    raw.unlink(missing_ok=True)
    subprocess.run(
        [
            "gdal_contour",
            "-q",
            "-a",
            "depth_ft",
            "-i",
            str(interval_ft),
            "-snodata",
            "-9999",
            "-f",
            "GeoJSON",
            str(tif),
            str(raw),
        ],
        check=True,
        stdout=subprocess.DEVNULL,  # progress dots despite -q
    )
    feats = json.loads(raw.read_text())["features"]
    tif.unlink()
    raw.unlink()
    g = b.core_grid
    left, top = g.transform.c, g.transform.f
    core = box(left, top - g.height * g.res, left + g.width * g.res, top)
    out = []
    for f in feats:
        clipped = shape(f["geometry"]).intersection(core)
        for part in get_parts(clipped):
            if part.geom_type == "LineString" and not part.is_empty:
                out.append((f["properties"]["depth_ft"], list(part.coords)))
            elif part.geom_type == "MultiLineString":
                out += [
                    (f["properties"]["depth_ft"], list(p.coords)) for p in part.geoms
                ]
    return out


def join_pieces(pieces: list[tuple[float, list]], snap_m: float = 1e-3) -> list:
    """Join pieces of the same depth that meet at a block edge (their clip points agree to ~1e-9 m;
    snapped to `snap_m` so they match exactly). Returns (depth_ft, LineString) per joined line."""
    from shapely import LineString, line_merge, multilinestrings

    by_depth: dict[float, list] = {}
    for d, coords in pieces:
        c = np.round(np.asarray(coords) / snap_m) * snap_m
        if len(c) >= 2:
            by_depth.setdefault(d, []).append(c)
    out = []
    for d, lines in sorted(by_depth.items()):
        merged = line_merge(
            multilinestrings([LineString(c) for c in lines]), directed=True
        )
        for g in getattr(merged, "geoms", [merged]):
            if not g.is_empty:
                out.append((d, g))
    return out


def _block_job(job) -> tuple[Block, int, float]:
    from . import cache

    dem, reg, b, ccfg, path, key = job
    t0 = time.time()
    lines = block_lines(
        dem,
        reg,
        b,
        ccfg["smooth_sigma_m"],
        ccfg["interval_ft"],
        path.with_name(path.stem + ".tmp"),
    )
    cache.write(path, {"key": key, "lines": lines}, indent=None)
    return b, len(lines), time.time() - t0


def block_key(
    work: Path, reg: Region, b: Block, bl: list[Block], ccfg: dict
) -> str | None:
    """Cache key of a block's contours: the merge keys of every block under its window (ADR-028),
    the contour settings and this module's code. None if a merge key is missing (always rebuild)."""
    from . import cache

    win, _ = _window(reg, b, margin_px(ccfg["smooth_sigma_m"], reg.res))
    r0, r1 = win.row_off, win.row_off + win.height
    c0, c1 = win.col_off, win.col_off + win.width
    keys = []
    for o in bl:
        if (
            o.core[0].start < r1
            and o.core[0].stop > r0
            and o.core[1].start < c1
            and o.core[1].stop > c0
        ):
            k = cache.read(work / "blocks" / "keys" / f"{o.row:03d}_{o.col:03d}.json")
            if k is None:
                return None
            keys.append(k["key"])
    return cache.digest(
        {
            "merge": keys,
            "window": [r0, r1, c0, c1],
            "core": [[s.start, s.stop] for s in b.core],
            "contours": {k: ccfg[k] for k in ("smooth_sigma_m", "interval_ft")},
            "code": cache.code_version(("contours.py", "config.py")),
        }
    )


def build(
    dem: Path,
    work: Path,
    out_pmtiles: Path,
    ccfg: dict,
    reg: Region,
    bcfg: dict,
    workers: int | None = None,
    force: bool = False,
) -> Path:
    from pyproj import Transformer

    from . import cache

    bl = blocks(reg, bcfg["size_m"], bcfg["margin_m"])
    cdir = work / "blocks" / "contours"
    names = {f"{b.row:03d}_{b.col:03d}" for b in bl}
    for p in cdir.glob("*"):  # blocks no longer in the list, leftovers of a crashed run
        if p.suffix != ".json" or p.stem not in names:
            p.unlink()
    for p in (
        "depth_ft_smooth.tif",
        "contours_raw.geojson",
    ):  # whole-region files from before
        (work / p).unlink(missing_ok=True)

    jobs = []
    for b in bl:
        path = cdir / f"{b.row:03d}_{b.col:03d}.json"
        key = block_key(work, reg, b, bl, ccfg)
        old = cache.read(path)
        if force or key is None or old is None or old["key"] != key:
            jobs.append((dem, reg, b, ccfg, path, key))
    n = max(1, min(workers or bcfg.get("workers", 1), len(jobs)))
    log.info(
        "contours: %d blocks, %d unchanged, %d to trace",
        len(bl),
        len(bl) - len(jobs),
        len(jobs),
    )
    t0 = time.time()
    if n == 1:
        for j in jobs:
            _block_job(j)
    else:
        env = {k: os.environ.get(k) for k in ("OMP_NUM_THREADS",)}
        os.environ["OMP_NUM_THREADS"] = "1"
        try:
            with ProcessPoolExecutor(max_workers=n) as pool:
                list(pool.map(_block_job, jobs))
        finally:
            for k, v in env.items():
                if v is None:
                    os.environ.pop(k, None)
                else:
                    os.environ[k] = v
    if jobs:
        log.info("contours traced in %.1f s", time.time() - t0)

    pieces = []
    for b in bl:
        pieces += [
            tuple(p)
            for p in cache.read(cdir / f"{b.row:03d}_{b.col:03d}.json")["lines"]
        ]
    joined = join_pieces(pieces)

    # Annotate major/index and per-feature min zoom (tippecanoe reads "tippecanoe": {"minzoom"}).
    to_wgs = Transformer.from_crs(reg.crs, "EPSG:4326", always_xy=True)
    mz = ccfg["min_zoom"]
    feats = []
    for depth, line in joined:
        d = round(depth)
        if d <= 0:
            continue  # MLLW line and above: the land mask/basemap shows the shore
        kind = (
            "index"
            if d % ccfg["index_ft"] == 0
            else "major"
            if d % ccfg["major_ft"] == 0
            else "minor"
        )
        xy = np.asarray(line.coords)
        lon, lat = to_wgs.transform(xy[:, 0], xy[:, 1])
        feats.append(
            {
                "type": "Feature",
                "properties": {"depth_ft": d, "kind": kind},
                "tippecanoe": {"minzoom": mz[kind]},
                "geometry": {
                    "type": "LineString",
                    "coordinates": np.round(np.column_stack([lon, lat]), 7).tolist(),
                },
            }
        )
    wgs = work / "contours.geojson"
    wgs.write_text(json.dumps({"type": "FeatureCollection", "features": feats}))
    log.info(
        "contours: %d pieces from blocks → %d lines (%d below MLLW)",
        len(pieces),
        len(joined),
        len(feats),
    )
    out_pmtiles.unlink(missing_ok=True)
    subprocess.run(
        [
            "tippecanoe",
            "-q",
            "-o",
            str(out_pmtiles),
            "-l",
            "contours",
            "-Z",
            str(reg.min_zoom),
            "-z",
            str(reg.max_zoom),
            "--no-feature-limit",
            "--no-tile-size-limit",
            "--simplification=2",
            "--force",
            str(wgs),
        ],
        check=True,
    )
    return out_pmtiles
