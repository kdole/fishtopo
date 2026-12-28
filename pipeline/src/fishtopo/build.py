"""Steps fetch → normalize → datum → merge → mask, block by block (ADR-020, ADR-027): one GeoTIFF per
block and layer in data/work/<region>/blocks/<layer>/, mosaicked by a VRT per layer in data/work/<region>/."""

from __future__ import annotations

import json
import logging
import re
import subprocess
import time
from dataclasses import dataclass, field, replace
from pathlib import Path

import numpy as np
import rasterio
import shapely
from affine import Affine
from pyproj import Transformer
from rasterio.crs import CRS
from rasterio.enums import Resampling
from rasterio.features import rasterize
from rasterio.vrt import WarpedVRT
from rasterio.windows import Window
from shapely import ops
from shapely.geometry import mapping

from . import chart_rocks, datum, deep, merge, pool
from .config import (
    Block,
    Region,
    blocks,
    edge_offset,
    grid_on,
    lattice,
    levels,
    need_level,
)
from .sources import (
    bluetopo,
    csmp,
    csumb,
    gmrt,
    land,
    noaa_bag,
    noaa_topobathy,
    usace,
    usgs_sfbay,
)

log = logging.getLogger(__name__)


def fetch(cfg: dict, reg: Region, raw: Path, checksums: dict | None = None) -> dict:
    """Source files per source name, plus the coastline. Published SHA-256s (BlueTopo) go into
    `checksums` (path → hex) for the block cache keys."""
    got = {}
    for name in reg.sources:
        s = cfg["sources"][name]
        if name.startswith("csmp"):
            got[name] = csmp.fetch(s, raw)
        elif name == "bluetopo":
            # tiles under the region (its polygon, ADR-020) and a block margin past it (~1 km)
            area = (
                reg.area_lonlat()
                if reg.polygon is None
                else reg.area_lonlat().buffer(0.01)
            )
            got[name] = bluetopo.fetch(s, raw, area, checksums)
        elif name == "noaa_bag":
            got[name] = noaa_bag.fetch(s, raw, reg)
        elif name.startswith("usace"):
            got[name] = usace.fetch(s, raw, reg.area_lonlat())
        elif name == "usgs_sfbay":
            got[name] = usgs_sfbay.fetch(s, raw, reg.area_lonlat())
        elif name.startswith(("csumb", "usgs_")):  # single grids in zips
            got[name] = csumb.fetch(s, raw)
        elif name == "noaa_topobathy":
            got[name] = noaa_topobathy.fetch(s, raw, reg.area_lonlat())
        elif name == "gmrt":
            got[name] = gmrt.fetch(s, raw, reg.area_lonlat())
        else:
            raise ValueError(f"unknown source {name}")
    got["coastline"] = land.fetch(cfg["land"], raw, reg.name, reg.bbox)
    return got


def _warp(path: Path, band: int, reg: Region, resampling: Resampling) -> np.ndarray:
    with rasterio.open(path) as src:
        nod = src.nodata
        with WarpedVRT(
            src,
            crs=reg.crs,
            transform=reg.transform,
            width=reg.width,
            height=reg.height,
            resampling=resampling,
            src_nodata=nod,
            nodata=np.nan if resampling != Resampling.nearest else nod,
        ) as v:
            a = v.read(band).astype("float64")
    if nod is not None and not np.isnan(nod):
        a[a == nod] = np.nan
        a[a < -1e30] = np.nan  # ESRI float min nodata variants
    return a


def _window(src, reg: Region, pad_m: float):
    """Pixel window of `src` covering the grid `reg` plus `pad_m`, clipped to `src`; None if they don't meet."""
    left, top = reg.transform.c - pad_m, reg.transform.f + pad_m
    right = reg.transform.c + reg.width * reg.res + pad_m
    bottom = reg.transform.f - reg.height * reg.res - pad_m
    inv = ~src.transform
    c0, r0 = inv * (left, top)
    c1, r1 = inv * (right, bottom)
    c0, r0 = max(int(np.floor(c0)), 0), max(int(np.floor(r0)), 0)
    c1, r1 = min(int(np.ceil(c1)), src.width), min(int(np.ceil(r1)), src.height)
    if c1 <= c0 or r1 <= r0:
        return None
    return Window(c0, r0, c1 - c0, r1 - r0)


def noaa_bag_surface(
    cfg: dict, reg: Region, paths: list[Path]
) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """NOAA survey grids → one MLLW surface on the region grid (ADR-018): despike each grid at its
    native resolution, average it down to the region grid, blend the grids by config order, fill
    small holes. Also returns each pixel's native cell size and pixel-edge offset (m; of the
    dominant grid, NaN = none)."""
    from rasterio.warp import reproject

    s = cfg["sources"]["noaa_bag"]
    layers, cells, offs = [], [np.nan], [np.nan]
    for p in paths:  # only the grids whose bounds meet this block (`block_inputs`)
        with rasterio.open(p) as src:
            t, crs, res = src.transform, src.crs, src.res[0]
            # Read only the grid's part under this block, padded past the despike filters' reach
            # (noaa_bag.despike) and one region cell for the averaging: same values as the whole crop.
            win = _window(
                src,
                reg,
                noaa_bag.despike_reach(s["despike"]["size"]) * res + 2 * reg.res,
            )
            if win is None:
                z = np.full((1, 1), np.nan)
            else:
                z = src.read(1, window=win).astype("float64")
                t = src.window_transform(win)
        cells.append(res)
        offs.append(edge_offset(t.c, res))
        z, n = noaa_bag.despike(z, **s["despike"])
        log.debug("%s: %d spikes removed", p.stem, n)
        dst = np.full(reg.shape, np.nan)
        reproject(
            z,
            dst,
            src_transform=t,
            src_crs=crs,
            src_nodata=np.nan,
            dst_transform=reg.transform,
            dst_crs=reg.crs,
            dst_nodata=np.nan,
            # averaging keeps the 1 m detail that fits a 2 m pixel and doesn't alias the rest
            resampling=Resampling.average if res < reg.res else Resampling.bilinear,
        )
        layers.append(dst)
    if not layers:
        empty = np.full(reg.shape, np.nan)
        return empty, empty, empty
    z, idx = merge.feather_merge(layers, s["internal_feather_m"] / reg.res)
    z = noaa_bag.fill_small_holes(z, s["max_hole_px"])
    cell, off = np.asarray(cells)[idx], np.asarray(offs)[idx]
    hole = np.isnan(cell) & ~np.isnan(z)  # filled holes: coarsest grid here
    k = 1 + int(np.argmax(cells[1:]))
    cell[hole], off[hole] = cells[k], offs[k]
    return z, cell, off


def smooth_masked(z: np.ndarray, sigma_px: float) -> np.ndarray:
    """Gaussian smoothing that ignores NaN (normalized convolution); keeps the NaN footprint."""
    from scipy.ndimage import gaussian_filter

    valid = ~np.isnan(z)
    num = gaussian_filter(np.where(valid, z, 0.0), sigma_px)
    den = gaussian_filter(valid.astype("float64"), sigma_px)
    return np.where(valid, num / np.maximum(den, 1e-9), np.nan)


def absorb_fragments(cls: np.ndarray, classes, min_px: int, empty="") -> np.ndarray:
    """Reassign connected fragments (of each label in `classes`) smaller than `min_px` to the most common
    label around them. BlueTopo's pre-1990 surveys include isolated sounding pixels; left alone, smoothing
    and feathering turn each into a round bump."""
    from scipy.ndimage import binary_dilation, find_objects, label

    out = cls.copy()
    h, w = out.shape
    for k in classes:
        lab, n = label(out == k)
        if n == 0:
            continue
        sizes = np.bincount(lab.ravel())
        boxes = find_objects(lab)
        for i in np.nonzero(sizes < min_px)[0]:
            if i == 0:
                continue
            # Work in the fragment's bounding box + the 2 px ring: same result as the whole array.
            ys, xs = boxes[i - 1]
            win = np.s_[
                max(ys.start - 2, 0) : min(ys.stop + 2, h),
                max(xs.start - 2, 0) : min(xs.stop + 2, w),
            ]
            o = out[win]  # view: assignments below write into `out`
            frag = lab[win] == i
            ring = binary_dilation(frag, iterations=2) & ~frag
            vals, counts = np.unique(o[ring][o[ring] != empty], return_counts=True)
            vals_counts = [(v, n_) for v, n_ in zip(vals, counts) if v != k]
            if vals_counts:
                o[frag] = max(vals_counts, key=lambda vc: vc[1])[0]
    return out


def _bluetopo_on(
    cfg: dict, g: Region, paths: list[Path], inpaint: bool = False
) -> tuple[
    np.ndarray, np.ndarray, np.ndarray, dict[int, bluetopo.Contributor], np.ndarray
]:
    """BlueTopo's elevation (NAVD88), contributor id and class (2 modern, 3 chart, 4 old, NaN none)
    on grid `g`, with small class fragments joined to the class around them; the contributors; and
    the index in `paths` of each pixel's tile (-1: none). Where tiles overlap, the finer one counts.
    Topo-only lidar below `topo_only_below_m` (its sea surface, ADR-041) is class 3; with `inpaint`
    its elevation there is replaced by `topo_only_inpaint` of the BlueTopo around it."""
    s = cfg["sources"]["bluetopo"]
    z_all = np.full(g.shape, np.nan)
    cid = np.zeros(g.shape, dtype="int64")
    tile = np.full(g.shape, -1, dtype="int16")
    info: dict[int, bluetopo.Contributor] = {}
    for i in sorted(range(len(paths)), key=lambda i: -_lattice(paths[i])[0]):
        p = paths[i]
        z = _warp(p, 1, g, Resampling.bilinear)
        c = _warp(p, 3, g, Resampling.nearest)
        info.update(
            bluetopo.contributor_table(
                Path(str(p) + ".aux.xml"),
                s["modern_min_year"],
                s.get("modern_max_h_uncert_m"),
                s.get("topo_only", ()),
            )
        )
        m = ~np.isnan(z) & ~np.isnan(c)
        z_all[m] = z[m]
        cid[m] = c[m].astype("int64")
        tile[m] = i
    labels = [k for k in np.unique(cid) if k != 0]
    cid = absorb_fragments(
        cid, labels, int(cfg["min_class_fragment_m2"] / g.res**2), empty=0
    )
    code = {bluetopo.MODERN: 2, bluetopo.CHART: 3, bluetopo.OLD: 4}
    cls = np.full(g.shape, np.nan)
    for k in np.unique(cid):
        c = info.get(int(k))
        cls[cid == k] = code[c.cls if c else bluetopo.OLD]
    cls[np.isnan(z_all)] = np.nan
    wet = topo_only_wet(cfg, z_all, cid, info)
    if wet.any():
        cls[wet] = 3
        if inpaint:
            z_all = topo_only_inpaint(z_all, wet, float(s["topo_only_below_m"]))
    return z_all, cid, cls, info, tile


def topo_only_wet(
    cfg: dict, z: np.ndarray, cid: np.ndarray, info: dict[int, bluetopo.Contributor]
) -> np.ndarray:
    """Pixels of topo-only lidar contributors (`sources.bluetopo.topo_only`) below
    `topo_only_below_m` (NAVD88): the sea surface at the time of the flight, not the seabed (ADR-041)."""
    s = cfg["sources"]["bluetopo"]
    ids = [k for k, c in info.items() if c.topo_only]
    if not ids or "topo_only_below_m" not in s:
        return np.zeros(z.shape, dtype=bool)
    return np.isin(cid, ids) & (z < float(s["topo_only_below_m"]))


def low_confidence_extent(
    valid: np.ndarray, low: np.ndarray, wet: np.ndarray
) -> np.ndarray:
    """Pixels left to the low-confidence fill: `low` and the 2 px of modern data next to it, which
    the bilinear resampling of BlueTopo's grid part-mixes with it (their slope would carry the error
    into the fill). Not next to topo-only lidar's sea surface (`wet`, ADR-041): that is the same
    survey, and its rocks and cliff foot would be flattened to the fill's land cap."""
    from scipy.ndimage import binary_dilation

    return valid & (binary_dilation(low & ~wet, iterations=2) | low)


def topo_only_inpaint(z: np.ndarray, wet: np.ndarray, cap: float) -> np.ndarray:
    """`wet` pixels replaced by the harmonic interpolation of the BlueTopo around them, land seen as
    at most `cap` (cliffs would lift the surf zone): a base for the low-confidence trend between the
    coast and the surveys offshore (ADR-041). Areas with no data around them stay NaN."""
    from . import fill

    known = ~np.isnan(z) & ~wet
    vals = np.where(known, np.minimum(z, cap), np.nan)
    out = fill.harmonic(vals, known, wet)
    return np.where(wet, out, z)


def low_confidence_sigma_m(s: dict, h_uncert_m: float) -> float:
    """Smoothing (σ, m) of a low-confidence survey from its horizontal uncertainty (ADR-040):
    `low_confidence_sigma_per_uncert` × uncertainty, within `low_confidence_sigma_m` …
    `low_confidence_sigma_max_m`, rounded to the metre (few distinct values: one smoothing each)."""
    lo, hi = float(s["low_confidence_sigma_m"]), float(s["low_confidence_sigma_max_m"])
    k = float(s.get("low_confidence_sigma_per_uncert", 0.0))
    v = k * h_uncert_m if np.isfinite(h_uncert_m) else lo
    return float(round(min(max(v, lo), hi)))


def low_confidence_trend(
    z: np.ndarray,
    low: np.ndarray,
    sigma_px: np.ndarray,
    blend_px: float,
    survey: np.ndarray | None = None,
    seam_px: float = 0.0,
) -> np.ndarray:
    """Smoothed surface of the `low` pixels, each smoothed at its own σ (`sigma_px`, px; ADR-040):
    one normalized Gaussian of all low pixels per distinct σ, blended by where each σ applies
    (weights smoothed over `blend_px`), so a boundary between surveys of different σ gets no step.
    `survey` (labels) and `seam_px`: within `seam_px` of a boundary between two low-confidence
    surveys the result fades to the widest smoothing, so what levelling leaves of a step there
    becomes a gentle slope. NaN outside `low`."""
    from scipy.ndimage import distance_transform_edt, gaussian_filter

    zl = np.where(low, z, np.nan)
    vals = np.unique(sigma_px[low])
    if len(vals) == 0:
        return np.full(z.shape, np.nan)
    fields = {float(v): smooth_masked(zl, float(v)) for v in vals}
    if len(vals) == 1:
        out = fields[float(vals[0])]
    else:
        num = np.zeros(z.shape)
        den = np.zeros(z.shape)
        for v in vals:
            w = gaussian_filter((low & (sigma_px == v)).astype("float64"), blend_px)
            num += np.where(low, w * np.nan_to_num(fields[float(v)]), 0.0)
            den += np.where(low, w, 0.0)
        out = np.where(low, num / np.maximum(den, 1e-300), np.nan)
    if survey is not None and seam_px > 0:
        seam = np.zeros(z.shape, dtype=bool)
        for sl_a, sl_b in (
            (np.s_[:, 1:], np.s_[:, :-1]),
            (np.s_[1:, :], np.s_[:-1, :]),
        ):
            e = (survey[sl_a] != survey[sl_b]) & low[sl_a] & low[sl_b]
            seam[sl_a] |= e
            seam[sl_b] |= e
        if seam.any():
            w = np.clip(1.0 - distance_transform_edt(~seam) / seam_px, 0.0, 1.0)
            w = w * w * (3.0 - 2.0 * w)  # smoothstep: no kink where the fade starts
            out = np.where(low, (1 - w) * out + w * fields[float(vals.max())], np.nan)
    return out


def _padded(g: Region, pad_m: float) -> Region:
    n = int(np.ceil(pad_m / g.res))
    t = g.transform
    return replace(
        g,
        transform=Affine(t.a, 0, t.c - n * g.res, 0, t.e, t.f + n * g.res),
        width=g.width + 2 * n,
        height=g.height + 2 * n,
    )


def trend_pad_m(cfg: dict) -> float:
    """How far past a block grid the low-confidence trend reads BlueTopo, so every pixel of the grid
    has its whole smoothing kernel (4σ) and seam fade, and the result matches a whole-region build
    (ADR-040)."""
    s = cfg["sources"]["bluetopo"]
    # the widest kernel, plus the seam fade's reach (a seam that far out still weights the grid's edge)
    return (
        4.0 * float(s["low_confidence_sigma_max_m"])
        + float(s.get("low_confidence_seam_m", 0.0))
        + 32.0
    )


def _covers(a: Region, b: Region) -> bool:
    """Whether grid `a` reaches at least as far as `b` on every side."""
    tol = 1e-6
    return (
        a.transform.c <= b.transform.c + tol
        and a.transform.f >= b.transform.f - tol
        and a.transform.c + a.width * a.res >= b.transform.c + b.width * b.res - tol
        and a.transform.f - a.height * a.res <= b.transform.f - b.height * b.res + tol
    )


def _low_confidence_surface(
    cfg: dict,
    tg: Region,
    paths: list[Path],
    survey_offsets: dict[str, float],
    deep_z: deep.Surface | None = None,
) -> np.ndarray:
    """BlueTopo's low-confidence areas on `tg` (its own lattice), levelled and smoothed (ADR-040,
    ADR-052), in deep water from `deep_z` (ADR-067); NaN elsewhere."""
    s = cfg["sources"]["bluetopo"]
    tres = tg.res
    zt, cidt, clst, info, _ = _bluetopo_on(cfg, tg, paths, inpaint=True)
    low_t = ~np.isnan(zt) & (clst != 2)
    shift = np.zeros(tg.shape)
    sig = np.full(tg.shape, np.nan)
    sv = np.zeros(tg.shape, dtype="int64")
    names: dict[str, int] = {}
    for k in np.unique(cidt[low_t]):
        c = info.get(int(k))
        here = low_t & (cidt == k)
        if c is not None:
            shift[here] = survey_offsets.get(c.survey, 0.0)
            sv[here] = names.setdefault(c.survey, len(names) + 1)
        sig[here] = (
            low_confidence_sigma_m(s, c.h_uncert_m if c else float("nan")) / tres
        )
    trend_t = low_confidence_trend(
        zt + shift,
        low_t,
        sig,
        0.5 * float(s["low_confidence_sigma_max_m"]) / tres,
        sv,
        float(s.get("low_confidence_seam_m", 0.0)) / tres,
    )
    if "low_confidence_shallow_m" in s and low_t.any():
        # Shoals: in shallow water the narrowest smoothing, fading to the above with depth (ADR-052).
        d0, d1 = s["low_confidence_shallow_m"]
        lo_px = float(s["low_confidence_sigma_m"]) / tres
        near = smooth_masked(np.where(low_t, zt + shift, np.nan), lo_px)
        if "low_confidence_shoal_m" in s:
            # Shoal-biased: a peak the smoothing lowers by more than this keeps most of its height.
            s_px, (h0, h1) = (
                float(s["low_confidence_shoal_sigma_m"]) / tres,
                s["low_confidence_shoal_m"],
            )
            sharp = smooth_masked(np.where(low_t, zt + shift, np.nan), s_px)
            t = np.clip((sharp - near - h0) / (h1 - h0), 0.0, 1.0)
            near = near + t * t * (3.0 - 2.0 * t) * (sharp - near)
        # the shallower of the two: the wide smoothing can sink a shoal below d1
        w = np.clip((-np.fmax(trend_t, near) - d0) / (d1 - d0), 0.0, 1.0)
        w = w * w * (3.0 - 2.0 * w)
        trend_t = np.where(low_t, w * trend_t + (1 - w) * near, np.nan)
    if deep_z is not None and low_t.any():
        trend_t = deep.blend(trend_t, deep_z.on(tg), s["deep_trend"]["depth_m"])
    return trend_t


def bluetopo_surface(
    cfg: dict,
    reg: Region,
    paths: list[Path],
    survey_offsets: dict[str, float] | None = None,
    trends: dict | None = None,
    deep_z: deep.Surface | None = None,
) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
    """BlueTopo split by confidence (ADR-010, ADR-022, ADR-040):
    - modern surveys as a merge layer, lightly blurred along seams between contributing surveys;
    - chart-derived and pre-1990 areas (TIN facets, sparse lead-line soundings, sometimes metres off)
      only as a trend: each survey shifted by its levelling offset (`level.survey_offsets`) and
      smoothed in proportion to its horizontal uncertainty; `fill_low_confidence` ties it to the
      data around it after the merge. The trend is computed on BlueTopo's own finest lattice over
      the grid plus `trend_pad_m`, then resampled onto `reg`.
    Returns (modern elevation NAVD88, low-confidence trend NAVD88, class per pixel: 2 modern,
    3 chart, 4 old, NaN none; index in `paths` of the pixel's tile, -1 none)."""
    s = cfg["sources"]["bluetopo"]
    survey_offsets = survey_offsets or {}
    z_all, cid, cls, info0, tile = _bluetopo_on(cfg, reg, paths)
    valid = ~np.isnan(z_all)

    from scipy.ndimage import distance_transform_edt

    low = valid & (cls != 2)
    low_ext = low_confidence_extent(valid, low, topo_only_wet(cfg, z_all, cid, info0))

    # Trend on BlueTopo's finest lattice around the grid (exact per block: the kernel fits the pad).
    # A block's levels need the same one, so it's kept (`trends`): the coarsest, first, covers the rest.
    tres, toff = min(_lattice(p) for p in paths)
    tg = grid_on(_padded(reg, trend_pad_m(cfg)), tres, toff)
    kept = None if trends is None else trends.get((tres, toff))
    if kept is None or not _covers(kept[0], tg):
        kept = (tg, _low_confidence_surface(cfg, tg, paths, survey_offsets, deep_z))
        if trends is not None:
            trends[(tres, toff)] = kept
    tg, trend_t = kept
    trend_t = merge.extend(trend_t, int(np.ceil(3 * reg.res / tres)) + 2)
    trend = _resample(trend_t, tg, reg, Resampling.bilinear)
    trend = np.where(low_ext, merge.extend(trend, 3), np.nan)
    # Seams between modern contributing surveys → local blur, from modern pixels only (blurring with
    # low-confidence values would carry their errors into the modern edge, ADR-022).
    modern = valid & ~low_ext
    z_mod = np.where(modern, z_all, np.nan)
    seam = np.zeros(reg.shape, dtype=bool)
    seam[:, 1:] |= (cid[:, 1:] != cid[:, :-1]) & modern[:, 1:] & modern[:, :-1]
    seam[1:, :] |= (cid[1:, :] != cid[:-1, :]) & modern[1:, :] & modern[:-1, :]
    if seam.any():
        seam_px = s["seam_blend_m"] / reg.res
        ws = np.clip(1 - distance_transform_edt(~seam) / seam_px, 0, 1)
        zs = smooth_masked(z_mod, seam_px / 2)
        z_mod = np.where(modern, (1 - ws) * z_mod + ws * zs, np.nan)
    return z_mod, trend, cls, tile


# Width (px) of the spline band next to the data in a low-confidence fill (ADR-034): it matches the
# merged surface's value and slope at the edge and hands over to the smooth, tapered correction.
FILL_BAND_PX = 6


def fill_low_confidence(
    z: np.ndarray,
    trend: np.ndarray,
    tension: float = 0.0,
    cap: float | None = None,
    fade_px: float = 50.0,
    land_fade_px: float | None = None,
    prior: np.ndarray | None = None,
    min_sea_px: float = 0,
) -> np.ndarray:
    """Fill the gaps left where only low-confidence data exists (ADR-022, ADR-034): the smoothed trend
    plus a correction c = (merged surface − trend), known around each gap, that fades to 0 within
    `fade_px` of the data. Far from the edge, c is the known differences extended by a normalized
    Gaussian (σ = fade_px / 5, truncated at 4σ) times a smoothstep taper (1 at the edge, 0 at
    fade_px); in a `FILL_BAND_PX` band next to the data a tension-spline solve joins the exact edge
    values and slopes to it. So every pixel depends only on data within ~1.8 × fade_px (plus the
    band), never on the whole gap: blocks give the same fill as a whole-region build, and big gaps
    need no big solve. Beyond fade_px the fill is the trend itself. Known values above `cap` (land:
    cliffs, dunes) enter as `cap`: their slope would otherwise carry on into the water (ADR-031).
    `land_fade_px`: ground that dries (known values ≥ 0, MLLW) pulls the fill only within this distance, sharing the
    space between it and a survey by distance; else a jetty raises a shoal around it (ADR-052).
    `min_sea_px`: patches of known seabed smaller than this count as such ground too: a few lidar
    pixels at a jetty's foot raised the harbour for 200 m around (ADR-058).
    `prior`: a coarser level's finished result; it replaces the trend as the base, so the fill is
    that result plus what the finer data differs from it, and meets it without a step (ADR-052)."""
    from scipy.ndimage import distance_transform_edt, gaussian_filter, label

    from . import fill

    gap = np.isnan(z) & ~np.isnan(trend)
    if not gap.any():
        return z
    t_ext = merge.extend(trend, 3)
    near = ~np.isnan(t_ext)
    base = trend
    if prior is not None:
        base = np.where(np.isnan(prior), trend, prior)
        t_ext = np.where(near, np.where(np.isnan(prior), t_ext, prior), np.nan)
        if cap is not None:  # land in both: no difference
            t_ext = np.where(np.isnan(z), t_ext, np.minimum(t_ext, cap))
    known = ~np.isnan(z) & near
    out = z.copy()
    if not known.any():
        out[gap] = base[gap]
        return out
    zk = z if cap is None else np.minimum(z, cap)
    c = np.where(known, zk - t_ext, 0.0)

    # far field: extended known differences × taper (exactly local)
    def extended(src, sigma):
        num = gaussian_filter(np.where(src, c, 0.0), sigma, mode="constant", truncate=4)
        den = gaussian_filter(src.astype("float64"), sigma, mode="constant", truncate=4)
        return np.where(den > 1e-9, num / np.maximum(den, 1e-12), 0.0)

    def taper(d, reach):
        t = np.clip(d / reach, 0.0, 1.0)
        return 1.0 - t * t * (3.0 - 2.0 * t)

    d = distance_transform_edt(~known)
    land = np.zeros(z.shape, dtype=bool)
    if cap is not None and land_fade_px is not None:
        land = known & (z >= min(cap, 0.0))
        if min_sea_px > 1:
            lab, n = label(known & ~land, np.ones((3, 3)))
            if n:
                small = np.bincount(lab.ravel()) < min_sea_px
                small[0] = False
                land |= small[lab]
    sea = known & ~land
    far = np.zeros(z.shape)
    d_sea = np.full(z.shape, np.inf)
    if sea.any():
        d_sea = distance_transform_edt(~sea)
        far = extended(sea, max(fade_px / 5.0, 1.0)) * taper(d_sea, fade_px)
    if land.any():
        d_land = distance_transform_edt(~land)
        w = taper(d_land, land_fade_px)
        if sea.any():
            w = w * d_sea / np.maximum(d_sea + d_land, 1e-9)
        far = (1 - w) * far + w * extended(land, max(land_fade_px / 3.0, 1.0))

    # band next to the data: spline from the exact edge (2 px ring of known c) to the far field
    # (2 px ring just past the band)
    band = gap & (d <= FILL_BAND_PX)
    outer = gap & (d > FILL_BAND_PX)
    vals = np.where(known, c, far)
    cb = fill.spline(vals, known | outer, band, tension)
    corr = np.where(band & np.isfinite(cb), cb, far)
    out[gap] = base[gap] + corr[gap]
    return out


def erode_edges(z: np.ndarray, px: int) -> np.ndarray:
    """Drop `px` pixels along every data edge (edge-of-survey pixels are often noisy)."""
    from scipy.ndimage import binary_erosion

    if px <= 0:
        return z
    keep = binary_erosion(~np.isnan(z), iterations=px)
    return np.where(keep, z, np.nan)


def tidy_bluetopo(
    prio: list[dict], ordered: list[np.ndarray], layers: dict, res: float
) -> None:
    """Drop the BlueTopo survey pixels that would spoil the merge beside another source (ADR-090), in
    `ordered`. By that source's `priority` entry:
    - `clean_edge_px`: where it has data, those this near BlueTopo's low-confidence water, chart fill or
      a topo-only lidar's sea surface (ADR-041): resampling mixed the two, and the feather would carry
      the false slope on into this source's data;
    - `drop_scraps`: {max_m2, within_m}: pieces up to this size, this near its data. A few old soundings
      metres off would stand as pits in the fill beside a new survey."""
    from scipy.ndimage import binary_dilation, distance_transform_edt, label

    at = {p["source"]: i for i, p in enumerate(prio)}
    if "bluetopo" not in at:
        return
    for p, z in zip(prio, list(ordered)):
        has = ~np.isnan(z)
        bt = ordered[at["bluetopo"]]
        if not has.any() or np.isnan(bt).all():
            continue
        drop = np.zeros(z.shape, dtype=bool)
        if px := p.get("clean_edge_px"):
            low = np.nan_to_num(layers[("bluetopo_class", None, 0, 0)], nan=0) > 2
            drop |= has & binary_dilation(low, iterations=px)
        if scraps := p.get("drop_scraps"):
            lab, _ = label(~np.isnan(bt), np.ones((3, 3)))
            small = np.bincount(lab.ravel()) * res**2 <= scraps["max_m2"]
            small[0] = False
            scrap = small[lab] & (
                distance_transform_edt(~has) * res <= scraps["within_m"]
            )
            if scrap.any():  # to the fill, as the old soundings around them
                t, c = ("bluetopo_trend", None, 0, 0), ("bluetopo_class", None, 0, 0)
                across = int(np.ceil(np.sqrt(scraps["max_m2"]) / res))
                layers[t] = np.where(scrap, merge.extend(layers[t], across), layers[t])
                layers[c] = np.where(scrap, 4, layers[c])
                drop |= scrap
        if drop.any():
            ordered[at["bluetopo"]] = np.where(drop, np.nan, bt)


def _lattice(path: Path) -> tuple[float, float]:
    with rasterio.open(path) as d:
        res = abs(d.transform.a)
        return res, edge_offset(d.transform.c, res)


def _stack_files(
    paths: list[Path], reg: Region
) -> tuple[np.ndarray, float | np.ndarray, float | np.ndarray]:
    """One source's files (finest first; CSMP San Gregorio's native and coarse parts, ADR-037) on
    the grid, each pixel from the first file with data there; and the cell size and edge offset per
    pixel (a number when there's one file)."""
    z = _warp(paths[0], 1, reg, Resampling.bilinear)
    if len(paths) == 1:
        return (z, *_lattice(paths[0]))
    res, off = _lattice(paths[0])
    cell = np.where(np.isnan(z), np.nan, res)
    offs = np.where(np.isnan(z), np.nan, off)
    for p in paths[1:]:
        zi = _warp(p, 1, reg, Resampling.bilinear)
        new = np.isnan(z) & ~np.isnan(zi)
        res, off = _lattice(p)
        z[new], cell[new], offs[new] = zi[new], res, off
    return z, cell, offs


def normalize(
    cfg: dict,
    reg: Region,
    fetched: dict,
    offsets: dict | None = None,
    survey_offsets: dict[str, float] | None = None,
    trends: dict | None = None,
    deep_z: deep.Surface | None = None,
) -> tuple[dict[tuple, np.ndarray], dict[str, float | np.ndarray]]:
    """One elevation array on the region grid per priority layer (source, class), in the source's own
    vertical datum (`sources.<name>.vertical_datum`); `run` shifts them to MLLW. Also each source's
    native cell size in m (a number, or per pixel for sources with several); its pixel-edge
    offsets go into `offsets` the same way."""
    layers: dict[tuple, np.ndarray] = {}
    cells: dict[str, float | np.ndarray] = {}
    offsets = {} if offsets is None else offsets
    empty = np.full(reg.shape, np.nan)  # one for all: at 1 m an array is 128 MB
    for name, paths in fetched.items():
        if name in reg.sources and not paths:  # no file of this source under the block
            layers[(name, None, 0, 0)] = empty
            if name == "bluetopo":
                layers[("bluetopo_trend", None, 0, 0)] = empty
                layers[("bluetopo_class", None, 0, 0)] = empty
            cells[name] = offsets[name] = empty
        elif name.startswith(
            ("csmp", "csumb", "usace", "usgs", "gmrt", "noaa_topobathy")
        ):
            layers[(name, None, 0, 0)], cells[name], offsets[name] = _stack_files(
                paths, reg
            )
        elif name == "bluetopo":
            z, trend, cls, tile = bluetopo_surface(
                cfg, reg, paths, survey_offsets, trends, deep_z
            )
            layers[(name, None, 0, 0)] = z
            layers[("bluetopo_trend", None, 0, 0)] = trend
            layers[("bluetopo_class", None, 0, 0)] = cls
            # per pixel: a block can have both 4 m and 16 m tiles
            lat = np.array([*(_lattice(p) for p in paths), (np.nan, np.nan)])
            cells[name], offsets[name] = lat[tile, 0], lat[tile, 1]
        elif name == "noaa_bag":
            layers[(name, None, 0, 0)], cells[name], offsets[name] = noaa_bag_surface(
                cfg, reg, paths
            )
    return layers, cells


def land_polygon(cfg: dict, reg: Region, coastline: Path):
    """Land polygon (lon/lat, working CRS) for the region."""
    poly = land.land_polygon(coastline, reg.bbox, cfg["land"]["pad_deg"])
    t = Transformer.from_crs("EPSG:4326", reg.crs, always_xy=True)
    return poly, ops.transform(t.transform, poly)


def region_blocks(cfg: dict, reg: Region, land_lonlat) -> tuple[list[Block], int]:
    """The region's blocks that build (ADR-020): those whose core, padded by `blocks.skip_pad_m`,
    holds sea inside the region (its polygon, or its bbox) and outside the land polygon. The others
    (outside the polygon, or all land) aren't merged, stored or contoured; readers get NaN there, so
    the pad keeps every block within reach of a low-zoom tile pixel or hillshade kernel of the sea.
    Also returns how many were skipped."""
    bc = cfg["blocks"]
    bl = blocks(reg, bc["size_m"], bc["margin_m"])
    t = Transformer.from_crs("EPSG:4326", reg.crs, always_xy=True)
    land_work = ops.transform(t.transform, land_lonlat)
    area = reg.area_work()
    pad = float(bc.get("skip_pad_m", bc["margin_m"]))
    keep = []
    shapely.prepare([area, land_work])
    for b in bl:
        g = b.core_grid
        x0, y1 = g.transform.c, g.transform.f
        cell = (
            x0 - pad, y1 - g.height * g.res - pad, x0 + g.width * g.res + pad, y1 + pad
        )  # fmt: skip
        part = clip(area, cell)
        if part.is_empty:
            continue
        sea = part.difference(clip(land_work, cell))
        if sea.area > reg.res**2:
            keep.append(b)
    return keep, len(bl) - len(keep)


# Outputs are stored this many cells of the region's coarsest level past its polygon (ADR-020).
# Each level is cut on its own cells; right at the cut, `stack.read` falls back to the level below
# (as at any finer level's edge), so cutting at the polygon itself changed values inside it by up
# to 1.4 m in a 1–2 px strip. Tiles and contours are cut at the polygon exactly.
AREA_PAD_CELLS = 4


def stored_area(reg: Region, lv: list[tuple[float, float]]):
    """The part of the working CRS whose outputs a polygon region stores (None: a bbox region,
    stored to its grid's edge)."""
    if reg.polygon is None:
        return None
    return reg.area_work().buffer(
        AREA_PAD_CELLS * max(L for L, _ in lv), join_style="mitre"
    )


def write_tif(path: Path, reg: Region, arr: np.ndarray, dtype="float32", nodata=np.nan):
    path.parent.mkdir(parents=True, exist_ok=True)
    with rasterio.open(
        path,
        "w",
        driver="GTiff",
        width=reg.width,
        height=reg.height,
        count=1,
        dtype=dtype,
        crs=reg.crs,
        transform=reg.transform,
        nodata=nodata,
        compress="deflate",
        tiled=True,
        predictor=3 if dtype.startswith("float") else 2,
    ) as d:
        d.write(arr.astype(dtype), 1)


# Merge outputs: key → (file stem, dtype, nodata). Each is a VRT over one GeoTIFF per block.
OUTPUTS = {
    "dem_full": (
        "dem_mllw_full",
        "float32",
        np.nan,
    ),  # incl. land (hillshade context, DEM tiles)
    "class": ("source_class", "uint8", merge.NODATA_CLASS),  # merge.SOURCE_CLASS codes
    "cell": ("cell_m", "float32", np.nan),  # native cell size, water only (ADR-025)
}


def outputs(work: Path) -> dict[str, Path]:
    """Per-level VRTs are read through `stack.read` (ADR-031); this is the land polygon. There is no
    water-only elevation: readers mask with land.geojson."""
    return {"land": work / "land.geojson"}


def beyond_reach(
    mask: np.ndarray, near: np.ndarray, res: float, reach_m: float
) -> np.ndarray:
    """Pixels of `mask` farther than `reach_m` from every `near` pixel (all of them if none)."""
    from scipy.ndimage import distance_transform_edt

    if not near.any():
        return mask
    return mask & (distance_transform_edt(~near) * res > reach_m)


def merge_block(
    cfg: dict,
    reg: Region,
    fetched: dict,
    off,
    prior: np.ndarray | None = None,
    survey_offsets: dict[str, float] | None = None,
    rocks: list | None = None,
    trends: dict | None = None,
    deep_z: deep.Surface | None = None,
) -> dict[str, np.ndarray]:
    """Normalize → datum → merge → fill on one block's merge grid (`reg`: the block with its margin,
    on one of the region's levels, ADR-031). Returns elevation, class and cell size on that grid, not
    yet masked to water (`block_outputs` does that), the low-confidence fill, and `need`: the level
    each pixel's dominant data needs (`config.need_level`; inf = no data).
    `prior`: the coarser levels' result on this grid. Given, the low-confidence fill is solved only
    within reach of the blend (`fine_blend_m`) of data that needs this level; farther fill pixels
    take `prior` and serve as the solve's outer boundary (they'd get weight 0 in `blend_fine`).
    `prior` counts for the fill only on levels finer than the low-confidence data: on the data's own
    level the fill starts from the data, as a coarser level has lost its shoals (ADR-056).
    `survey_offsets`: BlueTopo low-confidence surveys' levelling offsets (ADR-040).
    `rocks`: charted rocks, raised out of the low-confidence fill (ADR-054).
    `trends`: a dict shared by the block's levels (`bluetopo_surface`).
    `deep_z`: the region's smooth surface for unmeasured deep water (ADR-067)."""
    offsets: dict = {}
    layers, cells = normalize(
        cfg, reg, fetched, offsets, survey_offsets, trends, deep_z
    )
    if isinstance(off, datum.OffsetGrid):  # per pixel (ADR-030)
        off = off.on(reg)

    # Priority entries for this region's sources only (layer indices from feather_merge follow this list).
    prio = [p for p in cfg["priority"] if p["source"] in reg.sources]
    ordered = []
    for p in prio:
        z = layers.pop((p["source"], None, 0, 0))
        if not fetched.get(p["source"], True):  # no file of it here
            ordered.append(z)
            continue
        if p.get("erode_edge_m"):
            z = erode_edges(z, round(p["erode_edge_m"] / reg.res))
        vd = cfg["sources"][p["source"]]["vertical_datum"]
        if vd == "NAVD88":
            z = datum.navd88_to_mllw(z, off)
        elif vd != "MLLW":
            raise ValueError(f"{p['source']}: unsupported vertical datum {vd}")
        ordered.append(z)
    tidy_bluetopo(prio, ordered, layers, reg.res)
    tension = cfg["fill_tension_per_m2"] * reg.res**2
    z, layer_idx = merge.feather_merge(
        ordered, cfg["feather_m"] / reg.res, tension, cfg.get("fill_land_cap_m")
    )
    del ordered
    lv = levels(cfg, reg.name)
    need = np.full(reg.shape, np.inf)
    for i, p in enumerate(prio, start=1):
        here = layer_idx == i
        res_, off_ = np.asarray(cells[p["source"]]), np.asarray(offsets[p["source"]])
        n = need_level(res_, off_, lv)
        need[here] = n[here] if np.ndim(n) else n
    trend = layers.get(("bluetopo_trend", None, 0, 0))
    filled = np.zeros(reg.shape, dtype=bool)
    if trend is not None:
        vd = cfg["sources"]["bluetopo"]["vertical_datum"]
        trend = datum.navd88_to_mllw(trend, off) if vd == "NAVD88" else trend
        filled = np.isnan(z) & ~np.isnan(trend)
        zf = z
        if (
            prior is not None
            and filled.any()
            and np.min(need_level(cells["bluetopo"], offsets["bluetopo"], lv))
            <= reg.res + 1e-6
        ):
            prior = None
        if prior is not None and filled.any():
            reach = float(cfg.get("fine_blend_m", 0.0)) + 3 * reg.res
            far = beyond_reach(
                filled & ~np.isnan(prior), need <= reg.res + 1e-6, reg.res, reach
            )
            zf = z.copy()
            zf[far] = prior[far]
        z = fill_low_confidence(
            zf,
            trend,
            tension,
            cfg.get("fill_land_cap_m"),
            cfg["fill_fade_m"] / reg.res,
            cfg["fill_land_fade_m"] / reg.res if "fill_land_fade_m" in cfg else None,
            prior,
            cfg.get("fill_min_survey_m2", 0) / reg.res**2,
        )
        if rocks:
            z = chart_rocks.raise_fill(
                z, filled, rocks, reg.transform, cfg["chart_rocks"]
            )
    # Class raster (merge.SOURCE_CLASS): 1 CSMP, CSUMB, USGS and NOAA merged grids, 2/3/4 BlueTopo modern/chart/old, 5 NOAA BAG, 6 USACE lidar, 7 USGS SF Bay, 8 GMRT, 0 none.
    bt_cls = np.nan_to_num(layers[("bluetopo_class", None, 0, 0)], nan=0).astype(
        "uint8"
    )
    cls = np.zeros(reg.shape, dtype="uint8")
    for i, p in enumerate(prio, start=1):
        here = layer_idx == i
        if p["source"] == "bluetopo":
            cls[here] = bt_cls[here]
        else:
            cls[here] = merge.source_class(p["source"])
    if trend is not None:
        cls[filled] = bt_cls[filled]
    # Native cell size per pixel (ADR-025), never finer than the region grid: where the relief gets a z18 overlay.
    cell = np.full(reg.shape, np.nan)
    for i, p in enumerate(prio, start=1):
        here = layer_idx == i
        c = cells[p["source"]]
        cell[here] = c[here] if isinstance(c, np.ndarray) else c
    if trend is not None:
        cell[filled] = cells["bluetopo"][filled]
        need[filled] = need_level(cells["bluetopo"], offsets["bluetopo"], lv)[filled]
    cell = np.maximum(cell, reg.res)
    return {"dem_full": z, "class": cls, "cell": cell, "filled": filled, "need": need}


def cut_fills(filled: np.ndarray, inner: tuple[slice, slice]) -> np.ndarray:
    """Pixels in low-confidence fill areas that reach a cut edge of the block grid (one with a margin
    beyond it; `inner` = the core within the grid). The fill is a spline solve over each whole area
    (ADR-022), so where an area is cut, its fill near the core can differ from a whole-region build:
    a sign the margin is too small."""
    from scipy.ndimage import label

    lab, n = label(filled)
    if n == 0:
        return np.zeros(filled.shape, bool)
    h, w = filled.shape
    edges = []
    if inner[0].start > 0:
        edges.append(lab[0])
    if inner[0].stop < h:
        edges.append(lab[-1])
    if inner[1].start > 0:
        edges.append(lab[:, 0])
    if inner[1].stop < w:
        edges.append(lab[:, -1])
    if not edges:
        return np.zeros(filled.shape, bool)
    cut = np.unique(np.concatenate(edges))
    return np.isin(lab, cut[cut > 0])


def _valid(d, win) -> bool:
    a = d.read(1, window=win).astype("float64")
    ok = np.isfinite(a) & (a > -1e30)
    if d.nodata is not None and not np.isnan(d.nodata):
        ok &= a != d.nodata
    return bool(ok.any())


def _utm(crs) -> str | None:
    """The UTM zone in a CRS's name (BlueTopo's compound CRS has no EPSG code)."""
    m = re.search(r"UTM zone (\d+[NS])", crs.to_wkt())
    return m and m[1]


def finest_need(cfg: dict, reg: Region, b: Block, inputs: dict) -> float:
    """Finest level (ADR-031) that some source file's data within `fine_blend_m` of block `b`'s core
    needs (`config.need_level` of the file's cells). The reach past the core means the blocks on
    both sides of an edge blend the same way."""
    lv = levels(cfg, reg.name)
    best = lv[-1][0]
    pad = float(cfg.get("fine_blend_m", 0.0)) + 2 * lv[-1][0]
    for paths in inputs.values():
        for p in paths:
            with rasterio.open(p) as d:
                if _utm(d.crs) != _utm(CRS.from_user_input(reg.crs)):
                    # another UTM zone (BlueTopo west of 126° W): read through a warp
                    if (
                        need_level(abs(d.transform.a), 0.0, lv) < best
                        and np.isfinite(
                            _warp(p, 1, _padded(b.core_grid, pad), Resampling.nearest)
                        ).any()
                    ):
                        best = need_level(abs(d.transform.a), 0.0, lv)
                    continue
                res = abs(d.transform.a)
                n = need_level(res, edge_offset(d.transform.c, res), lv)
                if n >= best:
                    continue
                win = _window(d, b.core_grid, pad)
                if win is not None and _valid(d, win):
                    best = n
    return best


def merge_grids(cfg: dict, reg: Region, b: Block, inputs: dict) -> list[Region]:
    """The grids block `b` merges on, coarse → fine (ADR-029, ADR-031): every level from the region's
    coarsest down to the finest its data needs (`finest_need`); the region's own level is the
    block's grid (core + margin), the others cover it."""
    lv = levels(cfg, reg.name)
    if len(lv) == 1:
        return [b.grid]
    finest = finest_need(cfg, reg, b, inputs)
    return [
        b.grid if (L, o) == lattice(reg) else grid_on(b.grid, L, o)
        for L, o in reversed(lv)
        if L >= finest - 1e-6
    ]


def _resample(
    a: np.ndarray, src: Region, dst: Region, resampling: Resampling
) -> np.ndarray:
    from rasterio.warp import reproject

    floating = a.dtype.kind == "f"
    out = np.full(dst.shape, np.nan if floating else 0, dtype=a.dtype)
    reproject(
        a,
        out,
        src_transform=src.transform,
        src_crs=src.crs,
        dst_transform=dst.transform,
        dst_crs=dst.crs,
        src_nodata=np.nan if floating else None,
        dst_nodata=np.nan if floating else None,
        resampling=resampling,
    )
    return out


def onto(
    arrs: dict[str, np.ndarray], src: Region, dst: Region
) -> dict[str, np.ndarray]:
    """`merge_block` arrays from grid `src` onto grid `dst`: elevation bilinear (2 m cells onto the
    1 m grid with edges at x.5 m: the 1 m centres sit on and between the 2 m centres, so this is the
    same bilinear surface the tiles would have warped from), the rest nearest."""
    if src == dst:
        return arrs
    out = {}
    for k, a in arrs.items():
        if a.dtype == bool:
            out[k] = _resample(a.astype("uint8"), src, dst, Resampling.nearest).astype(
                bool
            )
        else:
            rs = Resampling.bilinear if k == "dem_full" else Resampling.nearest
            out[k] = _resample(a, src, dst, rs)
    return out


def blend_fine(
    fine: dict[str, np.ndarray],
    coarse: dict[str, np.ndarray],
    res: float,
    blend_m: float,
    level: float | None = None,
) -> tuple[dict[str, np.ndarray], np.ndarray]:
    """One level's merge over the coarser result brought onto its grid (ADR-029, ADR-031): the fine
    result unchanged where its data needs this level or a finer one (`need` ≤ `level`, default
    `res`), fading into the coarse result over `blend_m` outside those pixels (smoothstep).
    Elsewhere the coarse result, so block edges and low-confidence fills (whose spline solve depends
    on the grid) match the neighbours. Returns the blend and the fine result's weight."""
    from scipy.ndimage import distance_transform_edt

    level = res if level is None else level
    m = fine["need"] <= level + 1e-6
    if not m.any():
        return {**coarse}, np.zeros(m.shape)
    d = distance_transform_edt(~m) * res
    w = np.clip(1 - d / max(blend_m, 1e-9), 0, 1)
    w = w * w * (3 - 2 * w)
    zf, zc = fine["dem_full"], coarse["dem_full"]
    z = np.where(np.isnan(zc), zf, np.where(np.isnan(zf), zc, w * zf + (1 - w) * zc))
    use_f = w >= 0.5
    out = {"dem_full": z}
    for k in ("class", "cell", "filled", "cut", "need", "level"):
        if k in fine and k in coarse:
            out[k] = np.where(use_f, fine[k], coarse[k])
    return out, w


def level_core(b: Block, g: Region, reg: Region) -> tuple[slice, slice]:
    """Pixels of merge grid `g` that belong to block `b` (ADR-031): those whose centres lie in its
    core, so the blocks' level grids partition the level like the cores partition the region (no
    centre falls on a core edge: the edges are at x.5 m, the centres of every level at whole
    metres). Along the region's outer edge, cells that only partly cover the region count too, so
    each level reaches the edge."""
    if g == b.grid:
        return b.inner
    c = b.core_grid
    L = g.res
    fx0 = (c.transform.c - g.transform.c) / L
    fx1 = fx0 + c.width * c.res / L
    fy0 = (g.transform.f - c.transform.f) / L
    fy1 = fy0 + c.height * c.res / L

    def lo(v, edge):
        return int(np.floor(v + 1e-9)) if edge else int(np.ceil(v - 0.5))

    def hi(v, edge):
        return int(np.ceil(v - 1e-9)) if edge else int(np.ceil(v - 0.5))

    return (
        slice(
            max(lo(fy0, b.core[0].start == 0), 0),
            min(hi(fy1, b.core[0].stop == reg.height), g.height),
        ),
        slice(
            max(lo(fx0, b.core[1].start == 0), 0),
            min(hi(fx1, b.core[1].stop == reg.width), g.width),
        ),
    )


def sub_grid(g: Region, win: tuple[slice, slice]) -> Region:
    return replace(
        g,
        transform=g.transform @ Affine.translation(win[1].start, win[0].start),
        width=win[1].stop - win[1].start,
        height=win[0].stop - win[0].start,
    )


def water_mask(land_work, g: Region) -> np.ndarray:
    return ~rasterize(
        [(land_work, 1)],
        out_shape=g.shape,
        transform=g.transform,
        fill=0,
        dtype="uint8",
    ).astype(bool)


def block_outputs(
    cfg: dict,
    reg: Region,
    b: Block,
    grids: list[Region],
    merge_at,
    land_work,
    area_work=None,
):
    """Per-level `merge_at(grid, prior)` results (`merge_block`, coarse → fine; `prior` is the result
    so far on that grid, None for the coarsest) → each level's OUTPUTS arrays on its part of
    block `b` (ADR-031): the coarsest merge as it is; each finer one blended over the result so far
    (`blend_fine`), kept only where it counts (weight > 0, NaN elsewhere), so readers stack the
    levels. Class and cell size are masked to the level's water; elevation keeps the land. With a
    region polygon (`area_work`, working CRS, grown by `stored_area`; ADR-020) all three are NaN /
    no data outside it.
    Also `final`: the finest level's result on its whole part of the block (water mask, cut fills,
    level used per pixel), for the stats."""
    blend_m = float(cfg.get("fine_blend_m", 0.0))
    out = []
    acc = prev = None
    for g in grids:
        up = None if acc is None else onto(acc, prev, g)
        a = merge_at(g, None if up is None else up["dem_full"])
        a = {**a, "cut": cut_fills(a["filled"], _inner(g, b))}
        a["level"] = np.full(g.shape, g.res)
        if up is None:
            acc, keep = a, np.ones(g.shape, bool)
        else:
            acc, w = blend_fine(a, up, g.res, blend_m)
            keep = w > 0
        prev = g
        win = level_core(b, g, reg)
        cg = sub_grid(g, win)
        water = water_mask(land_work, cg)
        k = keep[win]
        if area_work is not None:
            inside = ~water_mask(area_work, cg)
            k = k & inside
            water = water & inside
        z = acc["dem_full"][win]
        out.append(
            (
                cg,
                {
                    "dem_full": np.where(k, z, np.nan),
                    "class": np.where(
                        k & water, acc["class"][win], merge.NODATA_CLASS
                    ).astype("uint8"),
                    "cell": np.where(k & water, acc["cell"][win], np.nan),
                },
            )
        )
    final = {
        "grid": cg,
        "dem": np.where(water, z, np.nan),
        "class": acc["class"][win],
        "water": water,
        "cut": acc["cut"][win],
        "level": acc["level"][win],
    }
    return out, final


def _inner(mgrid: Region, b: Block) -> tuple[slice, slice]:
    """Block `b`'s core within merge grid `mgrid` (pixels that overlap it), for `cut_fills`: only
    which sides have a margin beyond the core matters there."""
    if mgrid == b.grid:
        return b.inner
    inv = ~mgrid.transform
    c0, r0 = inv * (b.core_grid.transform.c, b.core_grid.transform.f)
    g = b.core_grid
    c1, r1 = inv * (g.transform.c + g.width * g.res, g.transform.f - g.height * g.res)
    return (
        slice(max(int(np.floor(r0)), 0), min(int(np.ceil(r1)), mgrid.height)),
        slice(max(int(np.floor(c0)), 0), min(int(np.ceil(c1)), mgrid.width)),
    )


@dataclass
class BlockStats:
    """Areas in m² (blocks' finest levels differ, ADR-031)."""

    water_m2: float = 0.0
    data_m2: float = 0.0
    by_cls: np.ndarray = field(default_factory=lambda: np.zeros(merge.N_CLASSES))
    zmin: float = np.inf
    zmax: float = -np.inf
    cut_m2: float = 0.0
    seconds: float = 0.0
    levels: list = field(default_factory=list)  # merge grids' cell sizes, coarse → fine
    by_level: dict = field(
        default_factory=dict
    )  # level (m, as str) → water m² it's used on

    def add(self, o: BlockStats) -> None:
        self.water_m2 += o.water_m2
        self.data_m2 += o.data_m2
        self.by_cls = self.by_cls + o.by_cls
        self.zmin, self.zmax = min(self.zmin, o.zmin), max(self.zmax, o.zmax)
        self.cut_m2 += o.cut_m2
        for k, v in o.by_level.items():
            self.by_level[k] = self.by_level.get(k, 0.0) + v

    def to_json(self) -> dict:
        return {
            "water_m2": self.water_m2,
            "data_m2": self.data_m2,
            "by_cls": self.by_cls.tolist(),
            "zmin": self.zmin if np.isfinite(self.zmin) else None,
            "zmax": self.zmax if np.isfinite(self.zmax) else None,
            "cut_m2": self.cut_m2,
            "seconds": self.seconds,
            "levels": self.levels,
            "by_level": self.by_level,
        }

    @classmethod
    def from_json(cls, d: dict) -> BlockStats:
        return cls(
            water_m2=d["water_m2"],
            data_m2=d["data_m2"],
            by_cls=np.asarray(d["by_cls"], dtype="float64"),
            zmin=np.inf if d["zmin"] is None else d["zmin"],
            zmax=-np.inf if d["zmax"] is None else d["zmax"],
            cut_m2=d["cut_m2"],
            seconds=d["seconds"],
            levels=d["levels"],
            by_level=d["by_level"],
        )


def block_name(b: Block) -> str:
    return f"{b.row:03d}_{b.col:03d}"


# Source files whose bounds come within this distance of a block's grid are its inputs. Wider than
# any reach past the grid edge: NOAA's padded despike window (~30 m), one 4 m BlueTopo pixel for the
# bilinear warp.
INPUT_PAD_M = 200.0


def source_bounds(fetched: dict, crs: str) -> dict[Path, tuple | None]:
    """Each source file's bounds in the working CRS (None: unknown, treated as covering everything)."""
    from rasterio.warp import transform_bounds

    out = {}
    for name, paths in fetched.items():
        if name == "coastline":
            continue
        for p in paths:
            try:
                with rasterio.open(p) as d:
                    out[p] = transform_bounds(d.crs, crs, *d.bounds)
            except Exception:  # noqa: BLE001 - odd CRS: keep the file in every block
                out[p] = None
    return out


def block_inputs(
    fetched: dict, bounds: dict, g: Region, pads: dict[str, float] | None = None
) -> dict:
    """`fetched` cut down to the files that reach block grid `g` (coastline left out: the land
    polygon is passed on its own). `pads`: a wider reach for some sources (m; default INPUT_PAD_M):
    BlueTopo's low-confidence trend reads past the grid (ADR-040)."""
    left, top = g.transform.c, g.transform.f
    right, bottom = left + g.width * g.res, top - g.height * g.res
    pads = pads or {}

    def meets(p, pad):
        b = bounds.get(p)
        return b is None or (
            b[0] < right + pad
            and b[2] > left - pad
            and b[1] < top + pad
            and b[3] > bottom - pad
        )

    return {
        n: [p for p in ps if meets(p, pads.get(n, INPUT_PAD_M))]
        for n, ps in fetched.items()
        if n != "coastline"
    }


def block_key(
    cfg: dict,
    reg: Region,
    b: Block,
    inputs: dict,
    land_work,
    off,
    raw: Path,
    checksums: dict,
    grids: list[Region] | None = None,
    area_work=None,
    survey_offsets: dict[str, float] | None = None,
    rocks: list | None = None,
    deep_z: deep.Surface | None = None,
) -> dict:
    """What one block's merge reads (ADR-028); `cache.digest` of this is its key. `grids`: the grids
    it merges on (ADR-029; default its own grid)."""
    from shapely import box, to_wkb

    from . import cache

    g = b.grid
    left, top = g.transform.c, g.transform.f
    gbox = box(left, top - g.height * g.res, left + g.width * g.res, top)
    clip = land_work.intersection(gbox)
    return {
        "code": cache.code_version(),
        "grid": cache.grid_id(g),
        "inner": [[s.start, s.stop] for s in b.inner],
        "merge_grids": [cache.grid_id(x) for x in (grids or [g])],
        "config": cache.merge_config(cfg, reg, {n for n, ps in inputs.items() if ps}),
        "datum_offset_m": off.window_id(g)
        if isinstance(off, datum.OffsetGrid)
        else off,
        "land": cache.sha256_bytes(to_wkb(clip, hex=False)),
        # BlueTopo low-confidence levelling (ADR-040): of the surveys under the block
        "survey_offsets": survey_offsets or {},
        "chart_rocks": chart_rocks.key(rocks or []),
        "deep_trend": None
        if deep_z is None
        else cache.sha256_bytes(deep_z.values.round(2).tobytes()),
        # region polygon inside the block (outputs are cut to it, ADR-020); None: a bbox region
        "area": None
        if area_work is None
        else cache.sha256_bytes(to_wkb(area_work.intersection(gbox), hex=False)),
        "inputs": {
            n: [cache.file_id(p, raw, checksums) for p in ps]
            + (
                [cache.file_id(Path(str(p) + ".aux.xml"), raw, checksums) for p in ps]
                if n == "bluetopo"
                else []
            )
            for n, ps in sorted(inputs.items())
            if ps
        },
    }


def level_dir(bdir: Path, res: float) -> Path:
    return bdir / f"{res:g}m"


def _block_files(bdir: Path, b: Block, grids: list[Region]) -> list[Path]:
    """The block's files: one per merge grid's level and output (ADR-031)."""
    return [
        level_dir(bdir, g.res) / stem / f"{block_name(b)}.tif"
        for g in grids
        for stem, _, _ in OUTPUTS.values()
    ]


def _block_job(job) -> tuple[Block, BlockStats]:
    """Merge one block, write its GeoTIFFs per level, then its key; top level so a process pool can
    run it."""
    from . import cache

    (cfg, reg, b, grids, fetched, land_work, area_work, off, sv_off, rocks, deep_b,
     bdir, key) = job  # fmt: skip
    t0 = time.time()
    kpath = bdir / "keys" / f"{block_name(b)}.json"
    kpath.unlink(
        missing_ok=True
    )  # no valid key while the block's files are being replaced
    for d in bdir.glob("*m"):  # levels it no longer merges at would stay in the mosaics
        for stem, _, _ in OUTPUTS.values():
            (d / stem / f"{block_name(b)}.tif").unlink(missing_ok=True)
    trends: dict = {}
    per_level, fin = block_outputs(
        cfg,
        reg,
        b,
        grids,
        lambda g, prior: merge_block(
            cfg, g, fetched, off, prior, sv_off, rocks, trends, deep_b
        ),
        land_work,
        area_work,
    )
    for g, arrs in per_level:
        for k, (stem, dtype, nodata) in OUTPUTS.items():
            path = level_dir(bdir, g.res) / stem / f"{block_name(b)}.tif"
            write_tif(path, g, arrs[k], dtype, nodata)
    px = fin["grid"].res ** 2
    zw = fin["dem"]
    wv = ~np.isnan(zw)
    lv = fin["level"][fin["water"]]
    st = BlockStats(
        water_m2=float(fin["water"].sum()) * px,
        data_m2=float(wv.sum()) * px,
        by_cls=np.bincount(fin["class"][wv], minlength=merge.N_CLASSES).astype(
            "float64"
        )
        * px,
        cut_m2=float(fin["cut"].sum()) * px,
        levels=[g.res for g in grids],
        by_level={f"{L:g}": float((lv == L).sum()) * px for L in np.unique(lv)},
    )
    if wv.any():
        st.zmin, st.zmax = float(zw[wv].min()), float(zw[wv].max())
    st.seconds = time.time() - t0
    cache.write(kpath, {"key": cache.digest(key), "inputs": key, "stats": st.to_json()})
    return b, st


def _remove_stale(bdir: Path, names: set[str], lv: list[tuple[float, float]]) -> None:
    """Delete block files and keys of blocks no longer in the region's block list, levels no longer
    in the ladder, and the single-level layout from before ADR-031."""
    import shutil

    for stem, _, _ in OUTPUTS.values():
        shutil.rmtree(bdir / stem, ignore_errors=True)
        (bdir / f"{stem}.txt").unlink(missing_ok=True)
    shutil.rmtree(bdir / "dem_mllw", ignore_errors=True)
    (bdir / "dem_mllw.txt").unlink(missing_ok=True)
    keep = {level_dir(bdir, L).name for L, _ in lv}
    for d in bdir.glob("*m"):
        if d.is_dir() and d.name not in keep:
            shutil.rmtree(d)
    for p in [*bdir.glob("*m/*/*.tif"), *(bdir / "keys").glob("*")]:
        if p.stem not in names:
            p.unlink()


def mosaic(work: Path, lv: list[tuple[float, float]]) -> None:
    """One VRT per level and output over its block files: levels/<stem>_<res>m.vrt (ADR-031).
    `stack.read` stacks them for readers. Paths are relative, so a copy of work/<region>/ stays
    self-contained."""
    bdir, ldir = work / "blocks", work / "levels"
    ldir.mkdir(exist_ok=True)
    for p in ldir.glob("*"):
        p.unlink()
    for stem, _, _ in OUTPUTS.values():
        (work / f"{stem}.vrt").unlink(
            missing_ok=True
        )  # stacked VRTs of an earlier ADR-031 try
        for p in work.glob(f"{stem}_[0-9]*m.vrt"):
            p.unlink()
        for L, _ in lv:
            tifs = sorted((level_dir(bdir, L) / stem).glob("*.tif"))
            if tifs:
                lst = ldir / f"{stem}_{L:g}m.txt"
                lst.write_text("".join(f"../{p.relative_to(work)}\n" for p in tifs))
                subprocess.run(
                    [
                        "gdalbuildvrt",
                        "-q",
                        "-input_file_list",
                        lst.name,
                        f"{stem}_{L:g}m.vrt",
                    ],
                    check=True,
                    cwd=ldir,
                )


# A block's clip of the coast and the region outline reaches this far past its widest grid.
CLIP_M = 100.0


def clip(geom, bounds):
    """`geom` (prepared) inside a box; quick where the box is all in or all out, as most blocks are."""
    cell = shapely.box(*bounds)
    if not shapely.intersects(geom, cell):
        return shapely.Polygon()
    return cell if shapely.contains_properly(geom, cell) else geom.intersection(cell)


def levelling(
    cfg: dict, reg: Region, raw: Path, work: Path, paths: list[Path], checksums: dict
) -> dict[str, float]:
    """`level.survey_offsets`, solved over all the area the region will grow to (`final_polygon`,
    ADR-057), so growing it doesn't move the offsets of blocks already built. Kept in
    work/survey_offsets.json until a tile, the settings or the solver change."""
    from . import cache, level

    s = cfg["sources"]["bluetopo"]
    if reg.final:
        paths = bluetopo.fetch(s, raw, reg.final_lonlat(), checksums)
    key = cache.digest(
        {
            "tiles": sorted(cache.file_id(p, raw, checksums)["path"] for p in paths),
            "sums": sorted(checksums.get(p, "") for p in paths),
            "config": s,
            "code": cache.code_version(("level.py", "sources/bluetopo.py")),
        }
    )
    kept, path = work / "survey_offsets.key", work / "survey_offsets.json"
    if path.exists() and kept.exists() and kept.read_text() == key:
        return json.loads(path.read_text())
    out = level.survey_offsets(cfg, reg, paths)
    path.write_text(json.dumps(out, indent=1, sort_keys=True))
    kept.write_text(key)
    return out


def run(
    cfg: dict,
    reg: Region,
    raw: Path,
    work: Path,
    workers: int | None = None,
    force: bool = False,
) -> dict[str, Path]:
    """`workers` overrides config `blocks.workers` (1 = in this process). Blocks whose cache key
    (ADR-028) matches the one stored with their files are kept; `force` merges every block."""
    from . import cache

    checksums: dict[Path, str] = {}
    fetched = fetch(cfg, reg, raw, checksums)
    poly, land_work = land_polygon(cfg, reg, fetched["coastline"])
    pad = cfg["land"]["pad_deg"]
    w_, s_, e_, n_ = reg.bbox
    off, stations = datum.region_offset(
        cfg["datum"],
        reg,
        land_work,
        (w_ - pad, s_ - pad, e_ + pad, n_ + pad),
        raw,
        cfg["regions"][reg.name].get("datum_grid_m"),
    )
    if isinstance(off, datum.OffsetGrid):
        write_tif(
            work / "mllw_offset.tif",
            replace(
                reg,
                transform=off.transform,
                res=off.transform.a,
                width=off.values.shape[1],
                height=off.values.shape[0],
            ),
            off.values,
        )
        log.info(
            "datum: MLLW − NAVD88 %+.3f .. %+.3f m from %d station(s) through water (%s; ADR-030)",
            float(off.values.min()),
            float(off.values.max()),
            len(stations),
            ", ".join(f"{x['name']} {x['mllw_minus_navd88_m']:+.3f}" for x in stations),
        )
    else:
        log.info("datum: MLLW − NAVD88 = %+.3f m (one value)", off)

    out = outputs(work)
    bdir = work / "blocks"
    for stem in [*(s for s, _, _ in OUTPUTS.values()), "dem_mllw"]:
        (work / f"{stem}.tif").unlink(
            missing_ok=True
        )  # whole-region GeoTIFFs from before ADR-027
    (work / "dem_mllw.vrt").unlink(
        missing_ok=True
    )  # water-only VRT from before ADR-031
    lv = levels(cfg, reg.name)

    bc = cfg["blocks"]
    bl, n_skip = region_blocks(cfg, reg, poly)
    area_work = stored_area(reg, lv)
    _remove_stale(bdir, {block_name(b) for b in bl}, lv)
    bounds = source_bounds(fetched, reg.crs)
    pads = (
        {"bluetopo": max(INPUT_PAD_M, trend_pad_m(cfg))}
        if "bluetopo" in reg.sources
        else {}
    )
    sv_off: dict[str, float] = {}
    if fetched.get("bluetopo") and cfg["sources"]["bluetopo"].get("levelling"):
        sv_off = levelling(cfg, reg, raw, work, fetched["bluetopo"], checksums)
    deep_z = None
    if fetched.get("bluetopo") and cfg["sources"]["bluetopo"].get("deep_trend"):
        deep_z = deep.surface(cfg, reg, fetched["bluetopo"], fetched.get("gmrt", []))
        log.info("smooth surface for unmeasured deep water: done (ADR-067)")
    surveys = {p: bluetopo.surveys(p) for p in fetched.get("bluetopo", ())}
    shapely.prepare([land_work, *([area_work] if area_work is not None else [])])

    rocks = chart_rocks.load(cfg, raw, reg.area_lonlat(), poly, reg.crs)

    tot = BlockStats()
    todo, why, by_res = [], {}, {}
    for b in bl:
        inputs = block_inputs(fetched, bounds, b.grid, pads)
        grids = merge_grids(cfg, reg, b, inputs)
        label = " + ".join(f"{g.res:g} m" for g in grids)
        by_res[label] = by_res.get(label, 0) + 1
        if grids[0] != b.grid:  # the coarse grid sticks out a little: its inputs, too
            inputs = block_inputs(fetched, bounds, grids[0], pads)
        gt = grids[0].transform
        near = chart_rocks.reaching(
            rocks,
            (
                gt.c,
                gt.f - grids[0].height * grids[0].res,
                gt.c + grids[0].width * grids[0].res,
                gt.f,
            ),
            cfg.get("chart_rocks"),
        )
        # Only what the block reads (ADR-057): the coast and region outline around it, the datum
        # cells under it, the offsets of the surveys in its tiles.
        around = (gt.c - CLIP_M, gt.f - grids[0].height * grids[0].res - CLIP_M,
                  gt.c + grids[0].width * grids[0].res + CLIP_M, gt.f + CLIP_M)  # fmt: skip
        land_b = clip(land_work, around)
        area_b = None if area_work is None else clip(area_work, around)
        off_b = off.clip(around) if isinstance(off, datum.OffsetGrid) else off
        here = set().union(*(surveys[p] for p in inputs.get("bluetopo", ())))
        sv_b = {k: v for k, v in sv_off.items() if k in here}
        deep_b = None
        if deep_z is not None:
            m = trend_pad_m(cfg)
            deep_b = deep_z.clip(
                (around[0] - m, around[1] - m, around[2] + m, around[3] + m)
            )
        key = block_key(
            cfg,
            reg,
            b,
            inputs,
            land_b,
            off,
            raw,
            checksums,
            grids,
            area_b,
            sv_b,
            near,
            deep_b,
        )
        old = cache.read(bdir / "keys" / f"{block_name(b)}.json")
        have = all(p.exists() for p in _block_files(bdir, b, grids))
        if not force and have and old and old["key"] == cache.digest(key):
            tot.add(BlockStats.from_json(old["stats"]))
            continue
        for c in (
            ["(forced)"]
            if force
            else cache.changed(old and old["inputs"], key) or ["(files missing)"]
        ):
            why[c] = why.get(c, 0) + 1
        prev = old["stats"]["seconds"] if old else np.inf
        job = (
            cfg,
            reg,
            b,
            grids,
            inputs,
            land_b,
            area_b,
            off_b,
            sv_b,
            near,
            deep_b,
            bdir,
            key,
        )
        todo.append((prev, b, job))
    # Slowest first (by last build's time; never-built blocks first of all): the pool's finish time is
    # set by the last long block to start.
    todo.sort(key=lambda t: -t[0])
    jobs = [j for _, _, j in todo]

    n_workers = max(1, min(workers or bc.get("workers", 1), len(jobs)))
    if len(lv) > 1:
        log.info(
            "merge grids: %s (ADR-031)",
            ", ".join(f"{n} block(s) on {r}" for r, n in sorted(by_res.items())),
        )
    log.info(
        "%d blocks of ≤ %g m (+ %g m margin) on a %d × %d grid (%d more outside the region or on land, "
        "skipped): %d unchanged, %d to merge%s, %d worker(s)",
        len(bl),
        bc["size_m"],
        bc["margin_m"],
        reg.width,
        reg.height,
        n_skip,
        len(bl) - len(jobs),
        len(jobs),
        f" ({', '.join(f'{k}: {v}' for k, v in sorted(why.items()))})" if why else "",
        n_workers if jobs else 0,
    )
    # Separate processes: numpy/scipy and GDAL don't share well across threads; each block is
    # independent (ADR-027). Results are small (counts); the arrays go to disk in the worker.
    for k, (b, st) in enumerate(pool.run(_block_job, jobs, n_workers), start=1):
        tot.add(st)
        log.info(
            "block %d/%d (row %d, col %d%s): %.1f s",
            k,
            len(jobs),
            b.row,
            b.col,
            ", " + " + ".join(f"{r:g}" for r in st.levels) + " m",
            st.seconds,
        )

    mosaic(work, lv)
    out["land"].write_text(
        json.dumps({"type": "Feature", "properties": {}, "geometry": mapping(poly)})
    )

    log.info(
        "water with data: %.1f%%; by class %s",
        100 * tot.data_m2 / max(tot.water_m2, 1),
        {
            i: f"{tot.by_cls[i] / max(tot.data_m2, 1):.1%}"
            for i in range(1, merge.N_CLASSES)
        },
    )
    log.info("depth range (water): %.1f .. %.1f m MLLW", tot.zmin, tot.zmax)
    if len(lv) > 1:
        log.info(
            "water by merge level (ADR-031): %s",
            ", ".join(
                f"{k} m {v / max(tot.water_m2, 1):.1%}"
                for k, v in sorted(tot.by_level.items(), key=lambda kv: float(kv[0]))
            ),
        )
    if tot.cut_m2:
        # With a 500 m margin these changed the result by ≤ 1.5 mm on pacifica-hmb (ADR-027).
        log.info(
            "low-confidence fills cut by a block edge: %.0f m² (%.1f%% of water)",
            tot.cut_m2,
            100 * tot.cut_m2 / max(tot.water_m2, 1),
        )
    return out
