"""Charted rocks and islets as heights where there is no good survey (ADR-054).

BlueTopo's low-confidence areas are interpolated from sparse chart soundings, so a rock that breaks the
surface can lie under "60 ft". NOAA's ENCs give those rocks' positions (`UWTROC`), some with a depth, and
islets (`LNDARE`). Each one raises the low-confidence fill to its height with a short flank; surveyed
pixels are never changed."""

from __future__ import annotations

import logging
from dataclasses import dataclass
from pathlib import Path

import numpy as np
import shapely
from affine import Affine
from pyproj import Transformer
from shapely import ops
from shapely.geometry import Point, shape
from shapely.geometry.base import BaseGeometry

from . import navaids
from .sources import noaa_enc

log = logging.getLogger(__name__)

COVERS, AWASH = 4, 5  # S-57 WATLEV


@dataclass(frozen=True)
class Rock:
    geom: BaseGeometry  # in the region's CRS: a point, or an islet's outline
    top_m: float  # MLLW, positive up


def height(cls: str, props: dict, c: dict) -> float | None:
    """The object's top: its charted depth or drying height, else a nominal one for rocks that uncover
    or are awash and for islets. None: always under water at an unknown depth."""
    if cls == "LNDARE":
        return float(c["islet_m"])
    e = navaids._elev(props)
    if e is not None:
        return e
    if navaids._code(props.get("WATLEV")) in (COVERS, AWASH):
        return float(c["uncovers_m"])
    return None


def pick(feats, land_lonlat, crs: str, c: dict) -> list[Rock]:
    """`feats`: (band, class, properties, lon/lat geometry), the best band only (`navaids.keep_best`)."""
    fwd = Transformer.from_crs("EPSG:4326", crs, always_xy=True).transform
    land = ops.transform(fwd, land_lonlat)
    shapely.prepare(land)
    wrong = [Point(*fwd(lon, lat)) for lon, lat in c.get("exclude", [])]
    out = []
    for band, cls, p, g in feats:
        top = height(cls, p, c)
        if top is None or band < c["min_band"]:
            continue
        q = ops.transform(fwd, g)
        if q.geom_type not in ("Point", "Polygon") or q.area > c["islet_max_m2"]:
            continue
        if land.intersects(q) or any(q.distance(w) < 30.0 for w in wrong):
            continue
        out.append(Rock(q, top))
    return sorted(out, key=lambda r: (r.geom.centroid.x, r.geom.centroid.y, r.top_m))


def load(cfg: dict, raw: Path, area: BaseGeometry, land_lonlat, crs: str) -> list[Rock]:
    """The region's charted rocks (empty without a `chart_rocks` section)."""
    c = cfg.get("chart_rocks")
    if not c:
        return []
    feats, covr = [], []
    for cell, zp in noaa_enc.fetch(cfg["navaids"], raw, area):
        got = noaa_enc.read_cell(zp, cell.name, ("UWTROC", "LNDARE", "M_COVR"))
        for cls, fs in got.items():
            for f in fs:
                g, p = shape(f["geometry"]), f["properties"]
                if cls != "M_COVR":
                    feats.append((cell.band, cls, p, g))
                elif p.get("CATCOV") == 1:
                    covr.append((cell.band, g))
    best = navaids.keep_best(feats, navaids.own_coverage(covr))
    rocks = pick([f for f in best if area.intersects(f[3])], land_lonlat, crs, c)
    log.info(
        "chart rocks: %d rocks, %d islets with a height (ADR-054)",
        sum(r.geom.geom_type == "Point" and r.top_m != c["islet_m"] for r in rocks),
        sum(r.top_m == c["islet_m"] for r in rocks),
    )
    return rocks


def reaching(rocks: list[Rock], bounds, c: dict | None) -> list[Rock]:
    """Those whose flanks can reach `bounds` (left, bottom, right, top)."""
    if not rocks:
        return []
    b = shapely.box(*bounds).buffer(float(c["flank_m"][1]) + 10.0)
    return [r for r in rocks if b.intersects(r.geom)]


def key(rocks: list[Rock]) -> list:
    """For the block's cache key: the rocks themselves, so a chart update only re-merges their blocks."""
    return [[r.geom.wkt, r.top_m] for r in rocks]


def raise_fill(
    z: np.ndarray, filled: np.ndarray, rocks: list[Rock], transform: Affine, c: dict
) -> np.ndarray:
    """`z` with each rock standing in the low-confidence fill (`filled`): its top at the charted height,
    down to the fill over `flank_per_m` × its height above it, within `flank_m` (min, max). Only ever
    raises. The rise fades out towards surveyed pixels (`survey_fade_m`), which stay as they are; a rock
    on a surveyed pixel is left out (the survey saw what is there)."""
    from scipy.ndimage import distance_transform_edt

    if not rocks or not filled.any():
        return z
    res = transform.a
    ny, nx = z.shape
    lo, hi = c["flank_m"]
    fade = np.clip(distance_transform_edt(filled) * res / c["survey_fade_m"], 0.0, 1.0)
    out = z.copy()
    for r in rocks:
        x, y = r.geom.representative_point().coords[0]
        col, row = ~transform * (x, y)
        i, j = int(np.floor(row)), int(np.floor(col))
        if 0 <= i < ny and 0 <= j < nx and not filled[i, j]:
            continue
        x0, y0, x1, y1 = r.geom.bounds
        c0, r0 = ~transform * (x0 - hi - res, y1 + hi + res)
        c1, r1 = ~transform * (x1 + hi + res, y0 - hi - res)
        sl = np.s_[
            max(int(r0), 0) : max(int(r1) + 1, 0), max(int(c0), 0) : max(int(c1) + 1, 0)
        ]
        w = z[sl]
        if not w.size:
            continue
        jj = np.arange(sl[1].start, sl[1].start + w.shape[1]) + 0.5
        ii = np.arange(sl[0].start, sl[0].start + w.shape[0]) + 0.5
        X, Y = np.meshgrid(transform.c + jj * res, transform.f - ii * res)
        # From the pixel's nearest corner, so the pixel holding the rock gets its full height.
        d = np.maximum(shapely.distance(r.geom, shapely.points(X, Y)) - 0.71 * res, 0.0)
        reach = np.clip(c["flank_per_m"] * (r.top_m - w), lo, hi)
        t = np.clip(d / reach, 0.0, 1.0)
        up = (r.top_m - w) * (1.0 - t * t * (3.0 - 2.0 * t)) * fade[sl]
        ok = filled[sl] & np.isfinite(w) & (up > 0)
        out[sl] = np.where(ok, np.maximum(out[sl], w + up), out[sl])
    return out
