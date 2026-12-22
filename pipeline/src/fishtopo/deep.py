"""Deep water nobody has measured: one smooth surface for the whole region (ADR-067).

Between the ship tracks BlueTopo joins chart soundings kilometres apart by flat triangles, which the
hillshade draws as facets. They are far wider than a block, so the surface is worked out once, on a coarse
grid over the region, and each block takes its low-confidence trend from it below `deep_trend.depth_m`."""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path

import numpy as np
import rasterio
from affine import Affine
from rasterio.enums import Resampling
from scipy.ndimage import distance_transform_edt, map_coordinates

from .config import Region, grid_on


@dataclass(frozen=True)
class Surface:
    """Elevation (NAVD88, m) on a coarse grid; blocks sample it."""

    values: np.ndarray
    transform: Affine

    def clip(self, bounds, pad: int = 4) -> Surface:
        """The part under `bounds` (left, bottom, right, top): samples there stay the same."""
        inv = ~self.transform
        c0, r0 = (int(np.floor(v)) - pad for v in inv * (bounds[0], bounds[3]))
        c1, r1 = (int(np.ceil(v)) + pad for v in inv * (bounds[2], bounds[1]))
        r0, c0 = max(r0, 0), max(c0, 0)
        return Surface(
            self.values[r0 : max(r1, r0), c0 : max(c1, c0)],
            self.transform @ Affine.translation(c0, r0),
        )

    def on(self, g: Region) -> np.ndarray:
        """Cubic B-spline on grid `g`: smooth, and each value depends only on the 4 × 4 cells around it.
        NaN past the surface."""
        if not self.values.size:
            return np.full(g.shape, np.nan)
        at = ~self.transform @ g.transform
        x = (np.arange(g.width) + 0.5) * at.a + at.c - 0.5
        y = (np.arange(g.height) + 0.5) * at.e + at.f - 0.5
        return map_coordinates(
            self.values, np.meshgrid(y, x, indexing="ij"), order=3, mode="constant",
            cval=np.nan, prefilter=False,
        )  # fmt: skip


def smooth_gaps(
    measured: np.ndarray, guess: np.ndarray, sigma_px: float, fade_px: float
) -> np.ndarray:
    """`measured` with its gaps (NaN) filled from `guess` (the triangles) smoothed at `sigma_px`; the fill
    leaves the measured cells at their own depth and slope, handing over within `fade_px`. NaN where
    neither has a value."""
    from .build import fill_low_confidence, smooth_masked

    z = np.where(np.isnan(measured), guess, measured)
    trend = np.where(np.isnan(z), np.nan, smooth_masked(z, sigma_px))
    # a light blur at the end: the measured cells' own roughness would show just inside the gap
    out = fill_low_confidence(measured, trend, 0.01, None, fade_px)
    return smooth_masked(out, 1.0)


def surface(cfg: dict, reg: Region, tiles: list[Path], gmrt: list[Path]) -> Surface:
    """The region's surface from BlueTopo's coarse tiles and GMRT."""
    from .build import _bluetopo_on, _warp, sub_grid
    from .level import _tile_window

    s = cfg["sources"]["bluetopo"]
    d = s["deep_trend"]
    g = grid_on(reg, float(d["grid_m"]), 0.0)
    measured = np.full(g.shape, np.nan)
    guess = np.full(g.shape, np.nan)
    for p in gmrt:
        win = _tile_window(p, g)
        if win is not None:
            z = _warp(p, 1, sub_grid(g, win), Resampling.average)
            measured[win] = np.where(np.isnan(z), measured[win], z)
    flat = {**cfg, "min_class_fragment_m2": 0}
    for p in tiles:
        with rasterio.open(p) as f:
            if f.res[0] < d["min_cell_m"]:  # shelf
                continue
        win = _tile_window(p, g)
        if win is None:
            continue
        z, _, cls, _, _ = _bluetopo_on(flat, sub_grid(g, win), [p])
        # measured surveys count over GMRT, as in the merge
        measured[win] = np.where(cls == 2, z, measured[win])
        guess[win] = np.where((cls == 3) | (cls == 4), z, guess[win])
    out = smooth_gaps(
        measured, guess, d["sigma_m"] / g.res, d["fade_m"] / g.res
    )  # fmt: skip
    if np.isfinite(out).any():  # carried past its edge, for the spline
        near = distance_transform_edt(
            np.isnan(out), return_distances=False, return_indices=True
        )
        out = out[tuple(near)]
    return Surface(out.astype("float32"), g.transform)


def blend(trend: np.ndarray, deep: np.ndarray, depth_m: list[float]) -> np.ndarray:
    """`trend` above the first depth, `deep` below the second, in between a mix."""
    w = np.clip((-trend - depth_m[0]) / (depth_m[1] - depth_m[0]), 0.0, 1.0)
    w = w * w * (3.0 - 2.0 * w)
    return np.where(np.isnan(deep) | np.isnan(trend), trend, (1 - w) * trend + w * deep)
