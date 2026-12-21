"""Read a region's merge outputs with every level stacked (ADR-031), on any grid.

Each level is stored only where it counts (`build.block_outputs`); one VRT per level and output in
work/<region>/levels/. A reader asks for an output on its own grid (a tile block in EPSG:3857, a
contour window, a strip for a comparison): each level is warped onto that grid, coarse → fine, and
a finer level replaces what's below it on the pixels it covers completely. Next to a level's edge,
GDAL's bilinear and average use the stored cells only: upsampled, that carries the edge cells flat
into the pixel; averaged, it centres the pixel on the covered part. Either way a slope turns into
a step of a few cm where a finer level ends (dots in the relief). Those pixels keep the level
below (if it has a value: where it hasn't, this is a data edge, and the stored cells are all there
is), which holds the merge's value there: a finer level is stored up to where its blend weight
reaches 0, i.e. where it equals the level below (`build.blend_fine`). The coarsest level is taken
as it is (its edges are data edges: coast, survey limits), as the merge did (`build.onto`). Class
and cell size from finer levels count wherever they have a cell (mode, min)."""

from __future__ import annotations

import xml.etree.ElementTree as ET
from functools import lru_cache
from pathlib import Path

import numpy as np
import rasterio
from affine import Affine
from rasterio.enums import Resampling
from rasterio.errors import WindowError
from rasterio.warp import reproject, transform_bounds
from rasterio.windows import Window, from_bounds

# Output key → (file stem, resampling up, resampling down). Class and cell size: nearest up; down,
# the commonest class and the smallest cell (a tile asks whether any of its cells is fine).
OUTPUTS = {
    "dem_full": ("dem_mllw_full", Resampling.bilinear, Resampling.average),
    "class": ("source_class", Resampling.nearest, Resampling.mode),
    "cell": ("cell_m", Resampling.nearest, Resampling.min),
}


def level_paths(work: Path, key: str) -> dict[float, Path]:
    """{cell size: VRT} of the levels stored for output `key`."""
    stem = OUTPUTS[key][0]
    out = {}
    for p in (work / "levels").glob(f"{stem}_*m.vrt"):
        tail = p.stem[len(stem) + 1 : -1]
        try:
            out[float(tail)] = p
        except ValueError:
            continue
    return out


def exists(work: Path, key: str = "dem_full") -> bool:
    return bool(level_paths(work, key))


@lru_cache(maxsize=32)
def _file_rects(vrt: Path, mtime_ns: int) -> np.ndarray:
    """(left, top, right, bottom) in the VRT's pixels of each file in it."""
    rects = [
        [float(r.get(k)) for k in ("xOff", "yOff", "xSize", "ySize")]
        for r in ET.parse(vrt).getroot().iter("DstRect")
    ]
    r = np.array(rects).reshape(-1, 4)
    return np.column_stack([r[:, :2], r[:, :2] + r[:, 2:]])


CHUNK_PX = 2048  # `_decimated` holds about this many cells squared at a time


def _decimated(
    src, vrt: Path, win: Window, k: int
) -> tuple[np.ndarray, np.ndarray, Affine]:
    """The elevation under `win` averaged over k × k cells: the average of the stored cells (NaN:
    none), the share of cells that are stored, and the grid. The groups of cells start at multiples
    of k in the level, so they don't depend on the window: neighbouring tile blocks agree. Read in
    chunks, and only where the level has files."""
    r0, c0 = int(win.row_off) // k, int(win.col_off) // k
    r1 = -(-int(win.row_off + win.height) // k)
    c1 = -(-int(win.col_off + win.width) // k)
    total = np.zeros((r1 - r0, c1 - c0))
    count = np.zeros((r1 - r0, c1 - c0))
    rects = _file_rects(vrt, vrt.stat().st_mtime_ns)
    n = max(CHUNK_PX // k, 1)
    for i in range(r0, r1, n):
        for j in range(c0, c1, n):
            y0, x0 = i * k, j * k
            i1, j1 = min(i + n, r1), min(j + n, c1)
            y1, x1 = min(i1 * k, src.height), min(j1 * k, src.width)
            hit = (rects[:, 0] < x1) & (rects[:, 2] > x0)
            if not (hit & (rects[:, 1] < y1) & (rects[:, 3] > y0)).any():
                continue
            z = np.full(((i1 - i) * k, (j1 - j) * k), np.nan)
            z[: y1 - y0, : x1 - x0] = src.read(
                1, window=Window(x0, y0, x1 - x0, y1 - y0)
            )
            ok = np.isfinite(z)
            shp = (i1 - i, k, j1 - j, k)
            at = np.s_[i - r0 : i1 - r0, j - c0 : j1 - c0]
            total[at] = np.where(ok, z, 0.0).reshape(shp).sum(axis=(1, 3))
            count[at] = ok.reshape(shp).sum(axis=(1, 3))
    mean = np.where(count > 0, total / np.maximum(count, 1), np.nan)
    st = src.transform * Affine.translation(c0 * k, r0 * k) * Affine.scale(k)
    return mean, count / k**2, st


def read(
    work: Path, key: str, crs, transform: Affine, shape: tuple[int, int]
) -> np.ndarray:
    """Output `key` on the grid (`crs`, `transform`, `shape`), every level stacked: float64, NaN
    where there's no data (class 0 → NaN)."""
    _, up, down = OUTPUTS[key]
    paths = level_paths(work, key)
    out = None
    for L in sorted(paths, reverse=True):  # coarse → fine
        with rasterio.open(paths[L]) as src:
            left, top = transform.c, transform.f
            right = left + shape[1] * transform.a
            bottom = top + shape[0] * transform.e
            b = transform_bounds(crs, src.crs, left, bottom, right, top)
            px = (b[2] - b[0]) / shape[1]  # the reader's pixel in the level's metres
            pad = 2 * L
            win = from_bounds(
                b[0] - pad, b[1] - pad, b[2] + pad, b[3] + pad, src.transform
            )
            try:
                win = (
                    win.round_offsets()
                    .round_lengths()
                    .intersection(Window(0, 0, src.width, src.height))
                )
            except WindowError:  # the level has no file here
                continue
            # A level much finer than the reader's pixels is averaged first, to cells of at most a
            # quarter pixel: the warper's average (cells whose centres fall in the pixel) stays
            # centred on the pixel, and low zooms don't hold whole regions of 1 m cells.
            k = max(int(px // (4 * L)), 1)
            if k > 1 and key == "dem_full":
                a, m, st = _decimated(src, paths[L], win, k)
            else:
                shp = (max(round(win.height / k), 1), max(round(win.width / k), 1))
                rd = Resampling.mode if key == "class" else Resampling.nearest
                a = src.read(1, window=win, out_shape=shp, resampling=rd, masked=True)
                m = src.read_masks(
                    1, window=win, out_shape=shp, resampling=Resampling.average
                )
                a = a.astype("float64").filled(np.nan)
                nod = src.nodata
                if nod is not None and not np.isnan(nod):
                    a[a == nod] = np.nan
                st = src.window_transform(win) * Affine.scale(
                    win.width / shp[1], win.height / shp[0]
                )
            scrs = src.crs
        rs = up if L >= px * (1 - 1e-6) else down
        val = np.full(shape, np.nan)
        reproject(a, val, src_transform=st, src_crs=scrs, dst_transform=transform,
                  dst_crs=crs, src_nodata=np.nan, dst_nodata=np.nan, resampling=rs)  # fmt: skip
        if out is None:
            out = val
            continue
        cov = np.zeros(shape)
        if m.dtype == np.uint8:
            m = m / 255.0
        m[~np.isfinite(a)] = 0.0
        del a  # a block of 1 m cells is most of a worker's memory
        reproject(m, cov, src_transform=st, src_crs=scrs,
                  dst_transform=transform, dst_crs=crs, resampling=rs)  # fmt: skip
        ok = np.isfinite(val)
        if key == "dem_full":
            ok &= (cov >= 1 - 1e-6) | np.isnan(out)
        out[ok] = val[ok]
    if out is None:
        return np.full(shape, np.nan)
    if key == "class":
        out[out == 0] = np.nan
    return out


def read_grid(work: Path, key: str, g) -> np.ndarray:
    """`read` on a `config.Region`-like grid."""
    return read(work, key, g.crs, g.transform, g.shape)
