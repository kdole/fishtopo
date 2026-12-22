"""The boat's heave left in a sonar survey: rows of bars across its lines (ADR-067)."""

from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor

import numpy as np
from scipy.ndimage import affine_transform, gaussian_filter, gaussian_filter1d

TILE, MARGIN = 1500, 250  # px; the filters reach less far than the margin


def remove_heave(
    z: np.ndarray,
    min_m: float,
    per_depth: float,
    lines: str = "E-W",
    lean: tuple[int, int] = (-24, 24),
    max_m: float = np.inf,
) -> np.ndarray:
    """A survey (2 m cells) run in E-W or N-S `lines` without the boat's heave, which is the same all
    across a swath: rows of bars across the lines, 15-40 m apart, staggered from line to line. `lean`:
    the bars' range of angles from square to that direction, degrees, positive toward the south-east.
    Taken out only where the seabed beside them is smooth: rough by less than `min_m`, or
    `per_depth` x the depth (heave errors and the noise grow with it), at most `max_m`."""
    if lines == "N-S":
        return remove_heave(z.T, min_m, per_depth, lean=lean, max_m=max_m).T
    if lines != "E-W":
        raise ValueError(f"lines: {lines!r}, not E-W or N-S")
    out = z.astype("float32")

    def tile(at):
        r, c = at
        y, x = max(r - MARGIN, 0), max(c - MARGIN, 0)
        part = z[y : r + TILE + MARGIN, x : c + TILE + MARGIN]
        if np.isfinite(z[r : r + TILE, c : c + TILE]).any():
            got = _tile(part, min_m, per_depth, lean, max_m)[r - y :, c - x :][
                :TILE, :TILE
            ]
            out[r : r + TILE, c : c + TILE] = got

    with ThreadPoolExecutor(6) as pool:
        list(pool.map(tile, [(r, c) for r in range(0, z.shape[0], TILE) for c in range(0, z.shape[1], TILE)]))  # fmt: skip
    return out


def _tile(z, min_m, per_depth, lean, max_m):
    """Two passes: long bars, then what's left near the lines' edges."""
    ok = np.isfinite(z)
    w = ok.astype("float32")
    depth = gaussian_filter(np.where(ok, np.abs(z), 0).astype("float32"), 20)
    rough = np.maximum(
        min_m, per_depth * depth / np.maximum(gaussian_filter(w, 20), 1e-3)
    )
    rough = np.minimum(rough, max_m)
    z = _without_bars(z, range(lean[0], lean[1] + 1, 4), 8, 14, rough)
    return _without_bars(z, range(lean[0] - 6, lean[1] + 7, 5), 5, 6, rough)


def _without_bars(z, degrees, across: float, along: float, rough) -> np.ndarray:
    """`z` less its bars: what stands out from the E-W average (σ `across`, px), averaged along the
    bars (σ `along`) at the angle from north where that keeps most."""
    ok = np.isfinite(z)
    w = ok.astype("float32")

    def level(q):
        return gaussian_filter1d(q * w, across, axis=1) / np.maximum(gaussian_filter1d(w, across, axis=1), 1e-3)  # fmt: skip

    h = np.where(ok, z, 0).astype("float32")
    for _ in range(2):  # twice: slopes that bend leave nothing
        h = np.where(ok, h - level(h), 0)
    use = (np.abs(h) < 2.4 * rough) * w  # not rocks
    n, m = z.shape
    most, bars = np.full(z.shape, -1, "float32"), np.zeros(z.shape, "float32")
    for a in degrees:
        t = np.tan(np.radians(a))
        pad = int(abs(t) * n / 2) + 2

        def upright(
            q, t=t, pad=pad
        ):  # sheared so that bars at this angle stand along the columns
            return affine_transform(q, [[1, 0], [t, 1]], [0, -t * n / 2 - pad], (n, m + 2 * pad), order=1)  # fmt: skip

        b = gaussian_filter1d(upright(h * use), along, axis=0)
        b /= np.maximum(gaussian_filter1d(upright(use), along, axis=0), 0.15)
        b = affine_transform(b, [[1, 0], [-t, 1]], [0, t * n / 2 + pad], (n, m), order=1)  # fmt: skip
        e = gaussian_filter(b * b, (along, across))
        better = e > most
        most[better], bars[better] = e[better], b[better]
    left = np.sqrt(gaussian_filter((h - bars) ** 2 * w, 6) / np.maximum(gaussian_filter(w, 6), 1e-3))  # fmt: skip
    return np.where(ok, z - np.clip(2 * (1 - left / rough), 0, 1) * bars, np.nan)
