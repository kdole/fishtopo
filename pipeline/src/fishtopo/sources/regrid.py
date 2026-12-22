"""Undo a grid's trip through another map projection by nearest neighbour (ADR-068)."""

from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor

import numpy as np
from pyproj import Transformer
from scipy.ndimage import convolve, gaussian_filter

TILE, MARGIN = 1024, 16  # px
CROSS = np.array([[0, 1, 0], [1, 0, 1], [0, 1, 0]], "float32") / 4


def original_cells(
    x, y, corner, res, via: Transformer, via_m: float, via_at, cells_at, doubt: float
):
    """The original grid's (col, row) whose value the published pixel centred at (x, y) holds, and
    whether that is sure. The original cells were sampled at the centres of a `via_m` lattice in another
    projection (`via`: from the published one), that lattice at the pixels' centres. `via_at`: the
    lattice's corner, in its cells; `cells_at`: the original grid's corner less the published one's, in
    cells (east, south). Unsure: within `doubt` (cells) of the next cell in either step."""
    u, v = (np.asarray(q) / via_m for q in via.transform(x, y))
    sure = np.ones(np.shape(x), bool)

    def cell(q):
        nonlocal sure
        n = np.floor(q)
        sure &= np.minimum(q - n, n + 1 - q) > doubt
        return n

    i, j = cell(u - via_at[0]) + 0.5 + via_at[0], cell(v - via_at[1]) + 0.5 + via_at[1]
    gx, gy = via.transform(i * via_m, j * via_m, direction="INVERSE")
    col = cell((gx - corner[0]) / res - cells_at[0])
    row = cell((corner[1] - gy) / res - cells_at[1])
    return col.astype("int64"), row.astype("int64"), sure


def fill_holes(z: np.ndarray, holes: np.ndarray, rounds: int = 60) -> np.ndarray:
    """`z` with its `holes` (one or two cells wide) filled so that slopes run straight through them."""
    ok = np.isfinite(z)
    w = ok.astype("float32")
    known = np.where(ok, z, 0).astype("float32")
    near = gaussian_filter(known, 2) / np.maximum(gaussian_filter(w, 2), 1e-6)
    todo = holes & ~ok
    usable = (ok | todo).astype("float32")
    n = np.maximum(convolve(usable, CROSS, mode="constant"), 0.25)
    out = np.where(todo, near, known)
    for _ in range(rounds):
        out = np.where(todo, convolve(out, CROSS, mode="constant") / n, known)
    return np.where(usable > 0, out, np.nan)


def restore(
    z: np.ndarray,
    corner: tuple[float, float],
    res: float,
    via: str,
    via_m: float,
    via_at: tuple[float, float],
    cells_at: tuple[float, float],
    doubt: float = 0.01,
) -> np.ndarray:
    """The original grid (same shape; its corner is `cells_at` cells from `corner`) from `z`, which was
    resampled by nearest neighbour to a `via_m` lattice in another projection and back (`via`: PROJ pipeline
    to it from the published grid's; the rest as in `original_cells`): a row or column stored twice next to
    one that is lost, which draws staggered bars on every slope. Each value goes back to its own cell;
    only the lost cells are interpolated."""
    tf = Transformer.from_pipeline(via)
    H, W = z.shape
    out = np.full(z.shape, np.nan, "float32")

    def tile(at):
        r0, c0 = at
        r, c = max(r0 - MARGIN, 0), max(c0 - MARGIN, 0)
        q = z[r : r0 + TILE + MARGIN, c : c0 + TILE + MARGIN]
        ok = np.isfinite(q)
        if not ok.any():
            return
        yy, xx = np.mgrid[r : r + q.shape[0], c : c + q.shape[1]]
        col, row, sure = original_cells(
            corner[0] + res * (xx + 0.5), corner[1] - res * (yy + 0.5),
            corner, res, tf, via_m, via_at, cells_at, doubt,
        )  # fmt: skip
        col, row = col - c, row - r
        k = ok & sure & (col >= 0) & (col < q.shape[1]) & (row >= 0) & (row < q.shape[0])  # fmt: skip
        got = np.full(q.shape, np.nan, "float32")
        got[row[k], col[k]] = q[k]
        # lost cells are filled only where the published grid has data
        got = fill_holes(got, ok)
        a, b = r0 - r, c0 - c
        out[r0 : r0 + TILE, c0 : c0 + TILE] = got[a : a + TILE, b : b + TILE]

    with ThreadPoolExecutor(6) as pool:
        list(pool.map(tile, [(r, c) for r in range(0, H, TILE) for c in range(0, W, TILE)]))  # fmt: skip
    return out
