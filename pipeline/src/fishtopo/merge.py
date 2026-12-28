"""Priority merge with feathered seams (ADR-010)."""

from __future__ import annotations

import numpy as np
from scipy.ndimage import binary_dilation, distance_transform_edt, gaussian_filter

from . import fill

_CROSS = np.array([[0, 1, 0], [1, 1, 1], [0, 1, 0]], dtype=bool)

NODATA_CLASS = 0
# source_class.tif codes. BlueTopo writes its own 2/3/4 (modern/chart/old, ADR-010).
SOURCE_CLASS = {
    "csmp": 1,
    "csumb": 1,
    "noaa_bag": 5,
    "usace": 6,
    "usgs_sfbay": 7,
    "usgs_": 1,  # single surveys, like CSMP's (after usgs_sfbay: the first prefix that fits counts)
    "noaa_topobathy": 1,
    "gmrt": 8,
}
N_CLASSES = 1 + max(SOURCE_CLASS.values())


def source_class(source: str) -> int:
    for prefix, code in SOURCE_CLASS.items():
        if source.startswith(prefix):
            return code
    raise ValueError(f"no class code for source {source}")


def extend(z: np.ndarray, max_px: float) -> np.ndarray:
    """Extrapolate data up to `max_px` into NaN areas with a smooth surface (Gaussian-weighted average of
    nearby data, i.e. normalized convolution). Nearest-value fill would leave Voronoi ridges that the
    hillshade turns into fake cracks. Existing data is unchanged; far pixels stay NaN."""
    valid = ~np.isnan(z)
    if valid.all() or not valid.any():
        return z
    sigma = max(max_px / 2.0, 1.0)
    num = gaussian_filter(np.where(valid, z, 0.0), sigma, mode="nearest")
    den = gaussian_filter(valid.astype("float64"), sigma, mode="nearest")
    dist = distance_transform_edt(~valid)
    fill = (~valid) & (dist <= max_px) & (den > 1e-6)
    out = z.copy()
    out[fill] = num[fill] / den[fill]
    return out


def feather_merge(
    layers: list[np.ndarray],
    feather_px: float,
    tension: float | None = None,
    cap: float | None = None,
) -> tuple[np.ndarray, np.ndarray]:
    """Merge layers ordered high → low priority (NaN = no data).

    A higher-priority layer is used unchanged everywhere it has data, right up to its edge (ADR-021):
    its edges are often where the best near-shore detail is. The transition happens outside it, in
    the lower-priority data within `feather_px` of its edge: the lower surface is shifted by a
    correction C that equals the actual difference (higher − lower) at the edge pixels, falls to 0
    at `feather_px`, and is a smooth interpolation in between (ADR-022): harmonic if `tension` is
    None, else a tension spline that also matches the difference's slope at both ends, so the
    surface has no crease either. Matching the difference pixel by pixel at the edge keeps the
    surface continuous there, so the hillshade shows no line, on slopes and where the two surveys
    differ in detail. Where the lower layer has no data under the higher one's edge, it is first
    extended there by the same spline, which continues its slope (a smoothed extension would be
    biased on slopes and leave a step). Nothing is feathered into nodata.
    `cap`: heights above it count as `cap` in the difference (ADR-053): two surveys' cliffs a few
    metres apart differ by tens of metres, which would be spread into the water beside them.
    Returns (elevation, class); class is the 1-based index into `layers` of the dominant layer, 0 = none.
    """
    out = np.full(layers[0].shape, np.nan, dtype="float64")
    cls = np.zeros(layers[0].shape, dtype="uint8")
    for i in range(len(layers) - 1, -1, -1):  # lowest priority first
        z = layers[i]
        valid = ~np.isnan(z)
        if not valid.any():
            continue
        if feather_px > 0 and not np.isnan(out).all():
            dist = distance_transform_edt(~valid)
            band = ~valid & ~np.isnan(out) & (dist <= feather_px)
            near = binary_dilation(band, _CROSS, iterations=1 if tension is None else 2)
            below = out
            under = valid & np.isnan(out) & near
            if under.any():
                below = fill.spline(out, ~np.isnan(out), under, tension or 0.0)
            edge = valid & ~np.isnan(below) & near
            far = ~valid & ~np.isnan(out) & (dist > feather_px) & near
            c = np.full(out.shape, np.nan)
            hi = np.inf if cap is None else cap
            c[edge] = np.minimum(z[edge], hi) - np.minimum(below[edge], hi)
            c[far] = 0.0
            if tension is None:
                c = fill.harmonic(c, edge | far, band)
            else:
                c = fill.spline(c, edge | far, band, tension)
            ok = band & ~np.isnan(c)
            out[ok] += c[ok]
            cls[ok & (dist <= feather_px / 2)] = i + 1
        out[valid] = z[valid]
        cls[valid] = i + 1
    return out, cls
