"""NOAA hydrographic-survey BAGs from NCEI (data-sources.md §NOAA surveys H12113, H12110; ADR-018).

BAGs are HDF5 and can only be fetched whole, so each one is downloaded, cropped to the region grid
(plus a margin) as a GeoTIFF, and deleted. Elevations are already metres above MLLW, positive up."""

from __future__ import annotations

import logging
from pathlib import Path

import numpy as np
import rasterio
from rasterio.windows import Window, from_bounds

from ..config import Region
from .http import download

log = logging.getLogger(__name__)


def _region_bounds(reg: Region, pad_m: float) -> tuple[float, float, float, float]:
    left, top = reg.transform.c, reg.transform.f
    return (
        left - pad_m,
        top - reg.height * reg.res - pad_m,
        left + reg.width * reg.res + pad_m,
        top + pad_m,
    )


def _covers(path: Path, bounds) -> bool:
    """True if an existing crop already holds `bounds` (or all the source has inside them)."""
    with rasterio.open(path) as ds:
        want = [float(v) for v in ds.tags().get("fishtopo_crop_bounds", "").split()]
    return len(want) == 4 and all(
        abs(a - b) < 1e-6 for a, b in zip(want, bounds, strict=True)
    )


def _crop(bag: Path, dest: Path, bounds, crs: str) -> bool:
    """Write band 1 (elevation) inside `bounds` to `dest`; False if the BAG doesn't reach them."""
    with rasterio.open(bag) as ds:
        w = from_bounds(*bounds, ds.transform)
        c0, r0 = max(int(np.floor(w.col_off)), 0), max(int(np.floor(w.row_off)), 0)
        c1 = min(int(np.ceil(w.col_off + w.width)), ds.width)
        r1 = min(int(np.ceil(w.row_off + w.height)), ds.height)
        outside = c1 <= c0 or r1 <= r0
        if outside:  # BAG doesn't reach the region: write a 1-px empty crop
            c0, r0, c1, r1 = 0, 0, 1, 1
        win = Window(c0, r0, c1 - c0, r1 - r0)
        z = ds.read(1, window=win).astype("float32")
        nod = ds.nodata
        t = ds.window_transform(win)
    if nod is not None:
        z[z == nod] = np.nan
    if outside:
        z[:] = np.nan
    z[np.abs(z) > 1e5] = np.nan
    has_data = bool(np.isfinite(z).any())
    with (
        rasterio.open(
            dest,
            "w",
            driver="GTiff",
            width=z.shape[1],
            height=z.shape[0],
            count=1,
            dtype="float32",
            crs=crs,  # BAG WKT names vary ("UTM Zone 10, Northern Hemisphere"); all NAD83 / UTM 10N
            transform=t,
            nodata=np.nan,
            compress="deflate",
            predictor=3,
            tiled=True,
        ) as out
    ):
        out.write(z, 1)
        out.update_tags(fishtopo_crop_bounds=" ".join(f"{v:.3f}" for v in bounds))
    return has_data


def fetch(src_cfg: dict, raw_dir: Path, reg: Region) -> list[Path]:
    """Cropped GeoTIFFs for the region, in the order given in config (high → low priority).
    Grids that don't reach the region are skipped."""
    d = raw_dir / "noaa_bag"
    d.mkdir(parents=True, exist_ok=True)
    bounds = tuple(round(v, 3) for v in _region_bounds(reg, src_cfg["crop_pad_m"]))
    out = []
    for name in src_cfg["grids"]:
        survey = name.split("_")[0]
        crop = d / f"{name}.{reg.name}.tif"
        if not (crop.exists() and _covers(crop, bounds)):
            url = f"{src_cfg['base_url']}/{survey}/BAG/{name}.bag"
            bag = download(url, d / "full" / f"{name}.bag")
            _crop(bag, crop, bounds, src_cfg["crs"])
            bag.unlink()  # whole BAGs are large; the crop is all we use
        with rasterio.open(crop) as ds:
            if np.isfinite(ds.read(1)).any():
                out.append(crop)
            else:
                log.info("%s: no data in region %s", name, reg.name)
    return out


def despike_reach(size: int) -> int:
    """Pixels from a pixel that `despike` looks at (median of |residual| maximum-filtered, plus the
    edge erosion): a window cut with this much padding gives the same result inside."""
    return 3 * size


def despike(z: np.ndarray, min_m: float, k: float, size: int) -> tuple[np.ndarray, int]:
    """Remove isolated spikes ("fliers"): pixels deviating from the local median by more than
    max(min_m, k × robust spread), where the spread is the largest local one within a window: the
    threshold scales with roughness, so reefs and the sand beside them keep their relief while
    single-pixel outliers in smooth sand go. Pixels within two windows of a data edge
    are left alone (their median would be biased). Returns (z with spikes as NaN, count removed)."""
    from scipy.ndimage import binary_erosion, maximum_filter, median_filter

    valid_all = np.isfinite(z)
    if not valid_all.any():
        return z, 0
    # Filter only the data's bounding box plus a margin wider than the filters reach (3 windows):
    # same result, much faster for crops that are mostly empty.
    rows, cols = (
        np.nonzero(valid_all.any(axis=1))[0],
        np.nonzero(valid_all.any(axis=0))[0],
    )
    m = despike_reach(size)
    win = np.s_[
        max(rows[0] - m, 0) : rows[-1] + m + 1, max(cols[0] - m, 0) : cols[-1] + m + 1
    ]
    zw, valid = z[win], valid_all[win]
    f = np.where(valid, zw, np.nanmedian(zw))
    r = f - median_filter(f, size)
    spread = maximum_filter(1.4826 * median_filter(np.abs(r), size), size)
    interior = binary_erosion(valid, np.ones((2 * size - 1, 2 * size - 1), bool))
    spike = np.zeros(z.shape, bool)
    spike[win] = interior & (np.abs(r) > np.maximum(min_m, k * spread))
    return np.where(spike, np.nan, z), int(spike.sum())


def fill_small_holes(z: np.ndarray, max_px: int) -> np.ndarray:
    """Fill NaN holes of at most `max_px` pixels that are enclosed by data, from the data around them
    (normalized Gaussian). Left open, the merge would feather a lower-priority layer into each hole."""
    from scipy.ndimage import gaussian_filter, label

    nan = np.isnan(z)
    lab, n = label(nan)
    if n == 0:
        return z
    sizes = np.bincount(lab.ravel())
    edge = np.unique(np.concatenate([lab[0], lab[-1], lab[:, 0], lab[:, -1]]))
    small = sizes <= max_px
    small[0] = False
    small[edge] = False
    fill = small[lab]
    if not fill.any():
        return z
    valid = ~nan
    num = gaussian_filter(np.where(valid, z, 0.0), 1.5)
    den = gaussian_filter(valid.astype("float64"), 1.5)
    out = z.copy()
    ok = fill & (den > 1e-6)
    out[ok] = num[ok] / den[ok]
    return out
