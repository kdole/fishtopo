"""Smooth interpolation into masked areas by sparse solves (ADR-022).

`harmonic` (Laplace, ∇²u = 0), `biharmonic` (∇⁴u = 0) and `spline` (tension spline,
∇⁴u − τ∇²u = 0, between the two) fill `unknown` pixels from `known` ones. Each
connected unknown area is solved on its own. Neighbours that are neither known nor unknown (nodata,
other areas) are left out of the stencil, which acts as a free (zero-flux) boundary. Areas with no
known neighbour, or touching known pixels only diagonally, stay NaN.
"""

from __future__ import annotations

import warnings

import numpy as np
from scipy import sparse
from scipy.ndimage import binary_dilation, find_objects, label
from scipy.sparse.linalg import MatrixRankWarning, spsolve

_CROSS = np.array([[0, 1, 0], [1, 1, 1], [0, 1, 0]], dtype=bool)
_OFFSETS = ((-1, 0), (1, 0), (0, -1), (0, 1))


def _laplacian(domain: np.ndarray) -> tuple[sparse.csr_matrix, np.ndarray]:
    """Graph Laplacian (Σ neighbours − degree·self) over the True pixels of `domain` (4-neighbour).
    Returns (matrix, flat indices of the domain pixels in matrix order)."""
    h, w = domain.shape
    ys, xs = np.nonzero(domain)
    n = ys.size
    index = np.full(domain.shape, -1, dtype=np.int64)
    index[ys, xs] = np.arange(n)
    rows, cols = [], []
    deg = np.zeros(n)
    for dy, dx in _OFFSETS:
        ny, nx = ys + dy, xs + dx
        inside = (ny >= 0) & (ny < h) & (nx >= 0) & (nx < w)
        j = np.full(n, -1, dtype=np.int64)
        j[inside] = index[ny[inside], nx[inside]]
        ok = j >= 0
        rows.append(np.nonzero(ok)[0])
        cols.append(j[ok])
        deg += ok
    r = np.concatenate(rows)
    c = np.concatenate(cols)
    data = np.ones(r.size)
    lap = sparse.csr_matrix((data, (r, c)), shape=(n, n)) - sparse.diags(deg)
    return lap.tocsr(), ys * w + xs


def _solve(values, known, unknown, ring_px: int, order: int, tension: float = 0.0):
    out = values.astype("float64").copy()
    out[unknown] = np.nan
    lab, n = label(unknown)
    if n == 0:
        return out
    # Only each area's bounding box is looked at: a 1 m block can have thousands of areas.
    for k, (sy, sx) in enumerate(find_objects(lab), start=1):
        y0, y1 = max(sy.start - ring_px, 0), min(sy.stop + ring_px, lab.shape[0])
        x0, x1 = max(sx.start - ring_px, 0), min(sx.stop + ring_px, lab.shape[1])
        u = lab[y0:y1, x0:x1] == k
        kn = known[y0:y1, x0:x1] & ~u
        ring = kn & binary_dilation(u, _CROSS, iterations=ring_px)
        if not ring.any():
            continue
        domain = u | ring
        lap, flat = _laplacian(domain)
        op = lap if order == 1 else lap @ lap - tension * lap
        is_unk = u.ravel()[flat]
        v = values[y0:y1, x0:x1].ravel()[flat].astype("float64")
        a = op[is_unk][:, is_unk].tocsc()
        b = -(op[is_unk][:, ~is_unk] @ v[~is_unk])
        with warnings.catch_warnings():
            warnings.simplefilter("ignore", MatrixRankWarning)
            sol = spsolve(a, b)
        if not np.all(np.isfinite(sol)):
            continue  # singular: an area touching known pixels only diagonally; leave it NaN
        idx = flat[is_unk]
        out[y0 + idx // u.shape[1], x0 + idx % u.shape[1]] = sol
    return out


def harmonic(values: np.ndarray, known: np.ndarray, unknown: np.ndarray) -> np.ndarray:
    """Fill `unknown` with the Laplace interpolation of the adjacent `known` values. Continuous with
    them at the boundary; slope may kink there."""
    return _solve(values, known, unknown, ring_px=1, order=1)


def biharmonic(
    values: np.ndarray, known: np.ndarray, unknown: np.ndarray
) -> np.ndarray:
    """Fill `unknown` with the biharmonic (thin-plate) interpolation of the `known` values within two
    pixels. Matches both value and slope at the boundary, so hillshade shows no outline."""
    return _solve(values, known, unknown, ring_px=2, order=2)


def spline(
    values: np.ndarray, known: np.ndarray, unknown: np.ndarray, tension: float
) -> np.ndarray:
    """Tension spline: biharmonic at `tension` 0 (matches value and slope at the boundary, may
    overshoot next to rough edges), tending to harmonic as `tension` grows (no overshoot, slope may
    kink). `tension` is per pixel²: about 1/L² damps overshoot beyond ~L pixels."""
    return _solve(values, known, unknown, ring_px=2, order=2, tension=tension)
