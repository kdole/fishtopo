"""Depth contours in feet, per processing block (ADR-028): smoothed DEM → gdal_contour on each block's
core plus a margin → lines clipped to the core → pieces joined across block edges → GeoJSON
(EPSG:4326) → tippecanoe → PMTiles. Each block is traced on its finest merge level (ADR-031); where
blocks of different levels meet, the pieces' ends are paired up across the edge first."""

from __future__ import annotations

import json
import logging
import subprocess
import time
from itertools import pairwise
from pathlib import Path

import numpy as np
import rasterio
from affine import Affine
from rasterio.windows import Window
from scipy.ndimage import gaussian_filter

from . import pool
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


def shown(depth_ft: float, deep: list) -> bool:
    """Whether a contour is kept: past each `[from_ft, every_ft]` of `deep`, only multiples of `every_ft`.
    10 ft lines on a deep slope are closer together than its survey's cells (ADR-063)."""
    d = round(depth_ft)
    return all(d <= start or d % every == 0 for start, every in deep)


def margin_px(sigma_m: float, res: float) -> int:
    """Margin around a block core for its contours: the smoothing's reach plus 2 px, so every grid
    cell gdal_contour traces inside the core has exactly the whole-region smoothed values."""
    return smooth_px(sigma_m / res) + 2


def _window(reg: Region, b: Block, m: int, grid: Region | None = None) -> Window:
    """Pixels of `grid` (default the region grid) covering block `b`'s core plus `m` of its pixels,
    clipped to the grid."""
    g = grid or reg
    if g == reg:
        r0, r1 = max(b.core[0].start - m, 0), min(b.core[0].stop + m, reg.height)
        c0, c1 = max(b.core[1].start - m, 0), min(b.core[1].stop + m, reg.width)
        return Window(c0, r0, c1 - c0, r1 - r0)
    c = b.core_grid
    x0 = (c.transform.c - g.transform.c) / g.res
    x1 = x0 + c.width * c.res / g.res
    y0 = (g.transform.f - c.transform.f) / g.res
    y1 = y0 + c.height * c.res / g.res
    r0, r1 = max(int(np.floor(y0)) - m, 0), min(int(np.ceil(y1)) + m, g.height)
    c0, c1 = max(int(np.floor(x0)) - m, 0), min(int(np.ceil(x1)) + m, g.width)
    return Window(c0, r0, c1 - c0, r1 - r0)


def block_lines(
    dem: Path,
    reg: Region,
    b: Block,
    sigma_m: float,
    interval_ft: float,
    tmp: Path,
    land_work=None,
    grid: Region | None = None,
    deep: list = (),
) -> list[tuple[float, list]]:
    """Contour lines of one block's core, in the working CRS: (depth_ft, coordinates) per piece.
    `dem`: a raster on `grid` (default the region grid), or ("stack", work dir): the merge levels
    stacked onto `grid` (`stack.read`, ADR-031).
    `land_work` (working CRS) is masked out first: `dem` holds land too (ADR-031)."""
    from shapely import box, get_parts
    from shapely.geometry import shape

    res = (grid or reg).res
    win = _window(reg, b, margin_px(sigma_m, res), grid)
    if isinstance(dem, tuple):
        from . import stack

        g = grid or reg
        t = g.transform * Affine.translation(win.col_off, win.row_off)
        crs = g.crs
        z = stack.read(dem[1], "dem_full", crs, t, (win.height, win.width))
    else:
        with rasterio.open(dem) as d:
            z = d.read(1, window=win, masked=True).filled(np.nan).astype("float64")
            t = d.window_transform(win)
            crs = d.crs
    if land_work is not None:
        from rasterio.features import rasterize

        land = rasterize(
            [(land_work, 1)], out_shape=z.shape, transform=t, fill=0, dtype="uint8"
        ).astype(bool)
        z[land] = np.nan
    ft = smoothed_feet(z, sigma_m / res)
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
        if not shown(f["properties"]["depth_ft"], deep):
            continue
        clipped = shape(f["geometry"]).intersection(core)
        for part in get_parts(clipped):
            if part.geom_type == "LineString" and not part.is_empty:
                out.append((f["properties"]["depth_ft"], list(part.coords)))
            elif part.geom_type == "MultiLineString":
                out += [
                    (f["properties"]["depth_ft"], list(p.coords)) for p in part.geoms
                ]
    return out


def pair_edge_ends(
    pieces: list[tuple[float, list]], edges: list[tuple]
) -> list[tuple[float, list]]:
    """Pieces traced on different grids (ADR-031) end a little apart where they were clipped at the
    same block edge. `edges`: the internal block edges between such blocks, ("x", x, y0, y1, tol_m) for
    a vertical one and ("y", y, x0, x1, tol_m) for a horizontal one. Each piece end on such an edge with no
    end of the same depth exactly opposite is moved, with the nearest such end of the same depth
    within `tol_m` along the edge, to their midpoint, so `join_pieces` joins them."""
    ends = []  # (depth, edge index, along, piece index, 0 | -1)
    for i, (d, coords) in enumerate(pieces):
        for k in (0, -1):
            x, y = coords[k][0], coords[k][1]
            for e, (ax, v, lo, hi, _) in enumerate(edges):
                along = y if ax == "x" else x
                if (
                    abs((x if ax == "x" else y) - v) < 1e-6
                    and lo - 1e-6 <= along <= hi + 1e-6
                ):
                    ends.append((d, e, along, i, k))
    out = [(d, np.array(coords, dtype="float64")) for d, coords in pieces]
    by = {}
    for t in ends:
        by.setdefault((t[0], t[1]), []).append(t)
    for (_, e), lst in by.items():
        lst.sort(key=lambda t: t[2])
        used = set()
        # ends exactly opposite (same grid on both sides) are already joined
        for a_, b_ in pairwise(lst):
            if abs(a_[2] - b_[2]) < 1e-3:
                used |= {id(a_), id(b_)}
        free = [t for t in lst if id(t) not in used]
        pairs = sorted(
            (abs(p[2] - q[2]), j, j + 1) for j, (p, q) in enumerate(pairwise(free))
        )
        taken = set()
        for dist, j, k in pairs:
            if dist > edges[e][4] or j in taken or k in taken:
                continue
            p, q = free[j], free[k]
            if p[3] == q[3]:
                continue  # both ends of one piece
            mid = (p[2] + q[2]) / 2
            ax, v = edges[e][:2]
            for t in (p, q):
                out[t[3]][1][t[4]] = [v, mid] if ax == "x" else [mid, v]
            taken |= {j, k}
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

    dem, grid, land_work, reg, b, ccfg, path, key = job
    t0 = time.time()
    lines = block_lines(
        dem,
        reg,
        b,
        ccfg["smooth_sigma_m"],
        ccfg["interval_ft"],
        path.with_name(path.stem + ".tmp"),
        land_work,
        grid,
        ccfg.get("deep", []),
    )
    cache.write(path, {"key": key, "lines": lines}, indent=None)
    return b, len(lines), time.time() - t0


def block_key(
    work: Path,
    reg: Region,
    b: Block,
    bl: list[Block],
    ccfg: dict,
    res: float | None = None,
    land_work=None,
) -> str | None:
    """Cache key of a block's contours: the merge keys of every block under its window (ADR-028),
    the level it's traced on (ADR-031), the land mask inside the window (the outputs' coast changes
    without the merge, ADR-039), the contour settings and this module's code. None if a merge key is
    missing (always rebuild)."""
    from . import cache

    res = res or reg.res
    m = int(np.ceil(margin_px(ccfg["smooth_sigma_m"], res) * res / reg.res))
    win = _window(reg, b, m)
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
            "res": res,
            "land": _land_digest(land_work, reg, win),
            "contours": {
                k: ccfg[k]
                for k in ("smooth_sigma_m", "interval_ft", "deep")
                if k in ccfg
            },
            "code": cache.code_version(("contours.py", "config.py", "stack.py")),
        }
    )


def _land_digest(land_work, reg: Region, win) -> str | None:
    """Hash of the land polygon's part inside a region-grid window (None: no land mask)."""
    if land_work is None:
        return None
    from shapely import box, to_wkb

    from . import cache

    t = reg.transform
    x0, y0 = t * (win.col_off, win.row_off + win.height)
    x1, y1 = t * (win.col_off + win.width, win.row_off)
    clip = land_work.intersection(box(x0, y0, x1, y1))
    return cache.sha256_bytes(to_wkb(clip, hex=False))


def trace_levels(
    work: Path, reg: Region, bl: list[Block]
) -> dict[tuple[int, int], float]:
    """Each block's finest merge level (ADR-031), from its merge key's stats (region grid if
    unknown)."""
    from . import cache

    out = {}
    for b in bl:
        k = cache.read(work / "blocks" / "keys" / f"{b.row:03d}_{b.col:03d}.json")
        lv = (k or {}).get("stats", {}).get("levels") or [reg.res]
        out[(b.row, b.col)] = min(lv)
    return out


def level_edges(reg: Region, bl: list[Block], res: dict) -> list[tuple]:
    """Internal block edges between blocks traced on different levels, for `pair_edge_ends`; ends may
    lie up to 4 cells of the coarser one apart."""
    at = {(b.row, b.col): b for b in bl}
    out = []
    for b in bl:
        g = b.core_grid
        left, top = g.transform.c, g.transform.f
        right, bottom = left + g.width * g.res, top - g.height * g.res
        o = at.get((b.row, b.col + 1))
        if o and res[(b.row, b.col)] != res[(o.row, o.col)]:
            tol = 4 * max(res[(b.row, b.col)], res[(o.row, o.col)])
            out.append(("x", right, bottom, top, tol))
        o = at.get((b.row + 1, b.col))
        if o and res[(b.row, b.col)] != res[(o.row, o.col)]:
            tol = 4 * max(res[(b.row, b.col)], res[(o.row, o.col)])
            out.append(("y", bottom, left, right, tol))
    return out


def clip_lines(lines: list[tuple], area) -> list[tuple]:
    """(depth, line) pieces cut to `area` (a region polygon, ADR-020: the merge outputs reach a few
    cells past it)."""
    from shapely import prepare
    from shapely.geometry import LineString

    prepare(area)
    out = []
    for depth, line in lines:
        if area.contains(line):
            out.append((depth, line))
            continue
        part = line.intersection(area)
        for g in getattr(part, "geoms", [part]):
            if isinstance(g, LineString) and not g.is_empty and len(g.coords) >= 2:
                out.append((depth, g))
    return out


def build(
    work_or_dem,
    land_lonlat,
    work: Path,
    out_pmtiles: Path,
    ccfg: dict,
    reg: Region,
    bcfg: dict,
    workers: int | None = None,
    force: bool = False,
    grids: dict[float, Region] | None = None,
    bl: list[Block] | None = None,
) -> Path:
    """`work_or_dem`: the work dir, whose merge levels are stacked per block onto the block's finest
    level (`grids`: those levels' grids, ADR-031); or a raster on the region grid. `bl`: the blocks
    to trace (default all; the build passes `build.region_blocks`, ADR-020)."""
    from pyproj import Transformer
    from shapely import ops

    from . import cache

    src = ("stack", work_or_dem) if work_or_dem.is_dir() else work_or_dem
    grids = grids or {reg.res: reg}
    to_work = Transformer.from_crs("EPSG:4326", reg.crs, always_xy=True)
    land_work = ops.transform(to_work.transform, land_lonlat)
    if bl is None:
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

    res = trace_levels(work, reg, bl)
    res = {k: (v if v in grids else reg.res) for k, v in res.items()}
    jobs = []
    for b in bl:
        r = res[(b.row, b.col)]
        path = cdir / f"{b.row:03d}_{b.col:03d}.json"
        key = block_key(work, reg, b, bl, ccfg, r, land_work)
        old = cache.read(path)
        if force or key is None or old is None or old["key"] != key:
            g = None if r == reg.res else grids[r]
            jobs.append((src, g, land_work, reg, b, ccfg, path, key))
    log.info(
        "contours: %d blocks, %d unchanged, %d to trace",
        len(bl),
        len(bl) - len(jobs),
        len(jobs),
    )
    t0 = time.time()
    for _ in pool.run(_block_job, jobs, workers or bcfg.get("workers", 1)):
        pass
    if jobs:
        log.info("contours traced in %.1f s", time.time() - t0)

    pieces = []
    for b in bl:
        pieces += [
            (d, np.array(c, dtype="float64"))  # lists take 10× the memory
            for d, c in cache.read(cdir / f"{b.row:03d}_{b.col:03d}.json")["lines"]
        ]
    edges = level_edges(reg, bl, res)
    if edges:
        # pieces from blocks traced on different levels end a little apart at their shared edge
        pieces = pair_edge_ends(pieces, edges)
    n_pieces = len(pieces)
    joined = join_pieces(pieces)
    del pieces
    if reg.polygon:
        joined = clip_lines(joined, reg.area_work())

    # Annotate major/index and per-feature min zoom (tippecanoe reads "tippecanoe": {"minzoom"}).
    to_wgs = Transformer.from_crs(reg.crs, "EPSG:4326", always_xy=True)
    mz = ccfg["min_zoom"]
    wgs = work / "contours.geojsonl"  # one feature a line, so nothing holds them all
    (work / "contours.geojson").unlink(missing_ok=True)  # its name before
    n = 0
    with wgs.open("w") as f:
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
            feat = {
                "type": "Feature",
                "properties": {"depth_ft": d, "kind": kind},
                "tippecanoe": {"minzoom": mz[kind]},
                "geometry": {
                    "type": "LineString",
                    "coordinates": np.round(np.column_stack([lon, lat]), 7).tolist(),
                },
            }
            f.write(json.dumps(feat, separators=(",", ":")) + "\n")
            n += 1
    log.info(
        "contours: %d pieces from blocks → %d lines (%d below MLLW)",
        n_pieces,
        len(joined),
        n,
    )
    del joined
    out_pmtiles.unlink(missing_ok=True)
    subprocess.run(
        [
            "tippecanoe",
            "-q",
            "-P",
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
