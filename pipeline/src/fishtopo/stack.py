"""Read a region's merge outputs with every level stacked (ADR-031), on any grid.

Each level is stored only where it counts (`build.block_outputs`); one VRT per level and output in
work/<region>/levels/. A reader asks for an output on its own grid (a tile block in EPSG:3857, a
contour window, a strip for a comparison): each level is warped onto that grid, coarse → fine, and
a finer level replaces what's below it on the pixels it covers completely. Next to a level's edge,
GDAL's bilinear and average use the stored cells only: upsampled, that carries the edge cells flat
into the pixel; averaged, it centres the pixel on the covered part. Either way a slope turns into
a step of a few cm where a finer level ends (dots in the relief). Those pixels keep the level
below, which holds the merge's value there: a finer level is stored up to where its blend weight
reaches 0, i.e. where it equals the level below (`build.blend_fine`). The coarsest level is taken
as it is (its edges are data edges: coast, survey limits), as the merge did (`build.onto`). Class
and cell size from finer levels count wherever they have a cell (mode, min)."""

from __future__ import annotations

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
            # A level much finer than the reader's pixels is read decimated by GDAL (average; the
            # mask band's average is the share of each cell that's stored), to cells of at most a
            # quarter pixel: low zooms don't read whole regions of 1 m cells, and the warper's
            # average (cells whose centres fall in the pixel) stays centred on the pixel.
            k = max(int(px // (4 * L)), 1)
            shp = (max(round(win.height / k), 1), max(round(win.width / k), 1))
            rd = Resampling.average if key == "dem_full" else Resampling.nearest
            if key == "class":
                rd = Resampling.mode
            a = src.read(1, window=win, out_shape=shp, resampling=rd, masked=True)
            m = src.read_masks(
                1, window=win, out_shape=shp, resampling=Resampling.average
            )
            a = a.astype("float64").filled(np.nan)
            m = m.astype("float64") / 255.0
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
        reproject(np.where(np.isfinite(a), m, 0.0), cov, src_transform=st, src_crs=scrs,
                  dst_transform=transform, dst_crs=crs, resampling=rs)  # fmt: skip
        ok = np.isfinite(val)
        if key == "dem_full":
            ok &= cov >= 1 - 1e-6
        out[ok] = val[ok]
    if out is None:
        return np.full(shape, np.nan)
    if key == "class":
        out[out == 0] = np.nan
    return out


def read_grid(work: Path, key: str, g) -> np.ndarray:
    """`read` on a `config.Region`-like grid."""
    return read(work, key, g.crs, g.transform, g.shape)
