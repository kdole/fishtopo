"""Levelling BlueTopo's low-confidence surveys against each other and against modern surveys (ADR-040).

BlueTopo is one surface built from many surveys, and old surveys can sit metres off the ones around
them (B00018, 1985: ~3.5 m deeper than the 2019 multibeam and the 1929–34 lead lines beside it). The
merge used to join low-confidence surveys with only a short blur, so such a step drew a false cliff.
Here each low-confidence survey gets one vertical offset, solved once per region by least squares from
the steps along its boundaries, with modern surveys held at 0. The merge adds it before smoothing.
"""

from __future__ import annotations

import logging
from pathlib import Path

import numpy as np
import rasterio
from rasterio.enums import Resampling
from rasterio.warp import transform_bounds

from .config import Region, grid_on
from .sources import bluetopo

log = logging.getLogger(__name__)


def boundary_steps(z: np.ndarray, lab: np.ndarray) -> dict[tuple[int, int], np.ndarray]:
    """Steps between neighbouring labels (integers, 0 = no survey), corrected for slope: for each run
    A A | B B across a boundary (along rows and columns), (z_B − z_A) at the boundary minus the mean
    of the two sides' own gradients there. Keyed (A, B) with A < B, as z_B − z_A."""
    out: dict[tuple[int, int], list[np.ndarray]] = {}
    for zz, ll in ((z, lab), (z.T, lab.T)):
        for k, v in _row_steps(zz, ll).items():
            out.setdefault(k, []).append(v)
    return {k: np.concatenate(v) for k, v in out.items()}


def _row_steps(zz: np.ndarray, ll: np.ndarray) -> dict[tuple[int, int], np.ndarray]:
    """`boundary_steps` along the rows only."""
    out: dict[tuple[int, int], list[np.ndarray]] = {}
    a0, a1, b0, b1 = ll[:, :-3], ll[:, 1:-2], ll[:, 2:-1], ll[:, 3:]
    z0, z1, z2, z3 = zz[:, :-3], zz[:, 1:-2], zz[:, 2:-1], zz[:, 3:]
    m = (
        (a0 == a1)
        & (b0 == b1)
        & (a1 != b0)
        & (a1 != 0)
        & (b0 != 0)
        & np.isfinite(z0)
        & np.isfinite(z1)
        & np.isfinite(z2)
        & np.isfinite(z3)
    )
    step = (z2 - z1) - 0.5 * ((z1 - z0) + (z3 - z2))
    A, B, d = a1[m].astype("int64"), b0[m].astype("int64"), step[m]
    flip = A > B
    A, B, d = np.where(flip, B, A), np.where(flip, A, B), np.where(flip, -d, d)
    for a, b in set(zip(A.tolist(), B.tolist())):
        out.setdefault((a, b), []).append(d[(A == a) & (B == b)])
    return {k: np.concatenate(v) for k, v in out.items()}


def steps_in_parts(
    z: np.ndarray, lab: np.ndarray, size: int = 2048
) -> dict[tuple[int, int], np.ndarray]:
    """`boundary_steps` in parts of `size`² cells (each run of 4 cells counted once): the same steps in
    another order, in little memory however wide the region."""
    out: dict[tuple[int, int], list[np.ndarray]] = {}
    h, w = lab.shape
    for r in range(0, h, size):
        for c in range(0, w, size):
            # runs along a row start in this part's columns, runs down a column in its rows
            for zz, ll in (
                (z[r : r + size, c : c + size + 3], lab[r : r + size, c : c + size + 3]),
                (z[r : r + size + 3, c : c + size].T, lab[r : r + size + 3, c : c + size].T),
            ):  # fmt: skip
                if ll.shape[1] > 3 and ll.any():
                    for k, v in _row_steps(zz.astype("float64"), ll).items():
                        out.setdefault(k, []).append(v)
    return {k: np.concatenate(v) for k, v in out.items()}


def _tile_window(path: Path, g: Region) -> tuple[slice, slice] | None:
    """The cells of grid `g` a tile can reach (+ 2), or None."""
    with rasterio.open(path) as d:
        x0, y0, x1, y1 = transform_bounds(d.crs, g.crs, *d.bounds, densify_pts=101)
    left, top = g.transform.c, g.transform.f
    r0 = max(int(np.floor((top - y1) / g.res)) - 2, 0)
    r1 = min(int(np.ceil((top - y0) / g.res)) + 2, g.height)
    c0 = max(int(np.floor((x0 - left) / g.res)) - 2, 0)
    c1 = min(int(np.ceil((x1 - left) / g.res)) + 2, g.width)
    return None if r1 <= r0 or c1 <= c0 else (slice(r0, r1), slice(c0, c1))


# Steps' spread is never taken as less than this (m), so a perfectly even boundary can't dominate.
IQR_FLOOR_M = 0.1


def solve_offsets(
    steps: dict[tuple[str, str], np.ndarray],
    unknown: set[str],
    min_px: int,
    ridge: float,
    max_m: float,
) -> dict[str, float]:
    """One offset per survey in `unknown` (added to its elevations) so that steps across boundaries
    vanish in the weighted least-squares sense; surveys not in `unknown` stay at 0. Each boundary
    contributes its median step, weighted by √(its length in pixels) / its interquartile range: a
    boundary whose step varies a lot along it (deep, steep ground; TIN edges) says little about a
    constant offset, and on this coast such boundaries pulled whole lead-line surveys by a metre.
    Boundaries shorter than
    `min_px` are ignored. `ridge` pulls each offset weakly towards 0 (a survey linked to nothing keeps
    0). Offsets beyond ±`max_m` are clipped and logged."""
    names = sorted(unknown)
    idx = {s: i for i, s in enumerate(names)}
    rows, rhs, w = [], [], []
    for (a, b), d in steps.items():
        if len(d) < min_px or (a not in idx and b not in idx):
            continue
        r = np.zeros(len(names))
        if a in idx:
            r[idx[a]] -= 1.0
        if b in idx:
            r[idx[b]] += 1.0
        rows.append(r)
        rhs.append(-float(np.median(d)))  # (z_B + o_B) − (z_A + o_A) = 0
        iqr = float(np.subtract(*np.percentile(d, [75, 25])))
        w.append(np.sqrt(len(d)) / max(iqr, IQR_FLOOR_M))
    if not names:
        return {}
    if rows:
        A = np.vstack(
            [np.array(rows) * np.array(w)[:, None], ridge * np.eye(len(names))]
        )
        y = np.r_[np.array(rhs) * np.array(w), np.zeros(len(names))]
        o = np.linalg.lstsq(A, y, rcond=None)[0]
    else:
        o = np.zeros(len(names))
    out = {}
    for s in names:
        v = float(o[idx[s]])
        if abs(v) > max_m:
            log.warning("levelling: %s offset %+.2f m clipped to ±%g m", s, v, max_m)
            v = float(np.clip(v, -max_m, max_m))
        out[s] = round(v, 3)
    return out


def survey_offsets(cfg: dict, reg: Region, paths: list[Path]) -> dict[str, float]:
    """Offsets (m) of the region's low-confidence BlueTopo surveys (ADR-040), from the tiles warped
    onto a coarse grid over the region (`sources.bluetopo.levelling.grid_m`). Surveys with a modern
    contributor, or smaller than `min_area_km2`, stay at 0."""
    from .build import _warp, sub_grid, topo_only_wet

    s = cfg["sources"]["bluetopo"]
    lc = s["levelling"]
    g = grid_on(reg, float(lc["grid_m"]), 0.0)
    z_all = np.full(g.shape, np.nan, dtype="float32")
    lab = np.zeros(g.shape, dtype="int32")  # survey code, 0 = none
    info: dict[int, bluetopo.Contributor] = {}
    code: dict[str, int] = {}
    for p in paths:
        win = _tile_window(p, g)
        if win is None:
            continue
        gt = sub_grid(g, win)
        z = _warp(p, 1, gt, Resampling.bilinear)
        c = _warp(p, 3, gt, Resampling.nearest)
        t = bluetopo.contributor_table(
            Path(str(p) + ".aux.xml"),
            s["modern_min_year"],
            s.get("modern_max_h_uncert_m"),
            s.get("topo_only", ()),
        )
        info.update(t)
        m = ~np.isnan(z) & ~np.isnan(c)
        # topo-only lidar's sea surface is no survey to level against (ADR-041)
        m &= ~topo_only_wet(cfg, z, np.nan_to_num(c, nan=0).astype("int64"), t)
        ids = c[m].astype("int64")
        lut = np.zeros(max([*t, int(ids.max(initial=0))]) + 1, dtype="int64")
        for k, v in t.items():
            lut[k] = code.setdefault(v.survey, len(code) + 1)
        z_all[win][m] = z[m]  # views: these write into the whole
        lab[win][m] = lut[ids]
    name = {v: k for k, v in code.items()}
    modern = {c.survey for c in info.values() if c.cls == bluetopo.MODERN}
    low = {c.survey for c in info.values() if c.cls != bluetopo.MODERN} - modern
    counts = np.bincount(lab.ravel(), minlength=len(code) + 1)
    area = {name[i]: counts[i] * g.res**2 / 1e6 for i in name}
    unknown = {x for x in low if area.get(x, 0.0) >= lc["min_area_km2"]}
    steps = {
        (name[a], name[b]) if name[a] < name[b] else (name[b], name[a]): (
            d if name[a] < name[b] else -d
        )
        for (a, b), d in steps_in_parts(z_all, lab).items()
    }
    off = solve_offsets(
        steps,
        unknown,
        int(lc["min_boundary_px"]),
        float(lc["ridge"]),
        float(lc["max_offset_m"]),
    )
    used = [
        (a, b, float(np.median(d)), len(d))
        for (a, b), d in steps.items()
        if len(d) >= lc["min_boundary_px"] and (a in unknown or b in unknown)
    ]

    def mean_step(o):  # boundary-length-weighted mean |median step|
        n = sum(k for *_, k in used)
        return sum(
            abs(m + o.get(b, 0.0) - o.get(a, 0.0)) * k for a, b, m, k in used
        ) / max(n, 1)

    big = sorted(off.items(), key=lambda kv: -abs(kv[1]) * area.get(kv[0], 0) ** 0.5)
    log.info(
        "levelling (ADR-040): %d low-confidence surveys, mean step along their boundaries %.2f → %.2f m; %s",
        len(off),
        mean_step({}),
        mean_step(off),
        ", ".join(f"{k} {v:+.2f} m ({area.get(k, 0):.0f} km²)" for k, v in big[:6]),
    )
    return off
