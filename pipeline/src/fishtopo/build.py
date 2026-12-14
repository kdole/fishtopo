"""Steps fetch → normalize → datum → merge → mask, writing GeoTIFFs to data/work/<region>/."""

from __future__ import annotations

import logging
from pathlib import Path

import numpy as np
import rasterio
from pyproj import Transformer
from rasterio.enums import Resampling
from rasterio.features import rasterize
from rasterio.vrt import WarpedVRT
from shapely import ops

from . import datum, merge
from .config import Region
from .sources import bluetopo, csmp, land, noaa_bag

log = logging.getLogger(__name__)


def fetch(cfg: dict, reg: Region, raw: Path) -> dict:
    got = {}
    for name in reg.sources:
        s = cfg["sources"][name]
        if name.startswith("csmp"):
            got[name] = [csmp.fetch(s, raw)]
        elif name == "bluetopo":
            got[name] = bluetopo.fetch(s, raw, reg.bbox)
        elif name == "noaa_bag":
            got[name] = noaa_bag.fetch(s, raw, reg)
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


def noaa_bag_surface(
    cfg: dict, reg: Region, paths: list[Path]
) -> tuple[np.ndarray, np.ndarray]:
    """NOAA survey grids → one MLLW surface on the region grid (ADR-018): despike each grid at its
    native resolution, average it down to the region grid, blend the grids by config order, fill
    small holes. Also returns each pixel's native cell size (m; of the dominant grid, NaN = none)."""
    from rasterio.warp import reproject

    s = cfg["sources"]["noaa_bag"]
    layers, cells = [], [np.nan]
    for p in paths:
        with rasterio.open(p) as src:
            z = src.read(1).astype("float64")
            t, crs, res = src.transform, src.crs, src.res[0]
        cells.append(res)
        z, n = noaa_bag.despike(z, **s["despike"])
        log.info("%s: %d spikes removed", p.stem, n)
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
        return np.full(reg.shape, np.nan), np.full(reg.shape, np.nan)
    z, idx = merge.feather_merge(layers, s["internal_feather_m"] / reg.res)
    z = noaa_bag.fill_small_holes(z, s["max_hole_px"])
    cell = np.asarray(cells)[idx]
    cell[np.isnan(cell) & ~np.isnan(z)] = max(cells[1:])  # filled holes: coarsest grid
    return z, cell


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


def bluetopo_surface(
    cfg: dict, reg: Region, paths: list[Path]
) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """BlueTopo split by confidence (ADR-010, ADR-022):
    - modern surveys as a merge layer, lightly blurred along seams between contributing surveys;
    - chart-derived and pre-1990 areas (TIN facets, sparse lead-line soundings, sometimes metres off)
      only as a heavily smoothed trend; `fill_low_confidence` ties it to the data around it after
      the merge.
    Returns (modern elevation NAVD88, low-confidence trend NAVD88, class per pixel: 2 modern,
    3 chart, 4 old, NaN none)."""
    s = cfg["sources"]["bluetopo"]
    z_all = np.full(reg.shape, np.nan)
    cid = np.zeros(reg.shape, dtype="int64")
    info: dict[int, tuple[str, int]] = {}
    for p in paths:
        z = _warp(p, 1, reg, Resampling.bilinear)
        c = _warp(p, 3, reg, Resampling.nearest)
        info.update(
            bluetopo.contributors(Path(str(p) + ".aux.xml"), s["modern_min_year"])
        )
        m = ~np.isnan(z) & ~np.isnan(c)
        z_all[m] = z[m]
        cid[m] = c[m].astype("int64")
    labels = [k for k in np.unique(cid) if k != 0]
    cid = absorb_fragments(
        cid, labels, int(cfg["min_class_fragment_m2"] / reg.res**2), empty=0
    )
    code = {bluetopo.MODERN: 2, bluetopo.CHART: 3, bluetopo.OLD: 4}
    cls = np.full(reg.shape, np.nan)
    for k in np.unique(cid):
        cls[cid == k] = code[info.get(int(k), (bluetopo.OLD, 0))[0]]
    valid = ~np.isnan(z_all)
    cls[~valid] = np.nan

    from scipy.ndimage import binary_dilation, distance_transform_edt

    low = valid & (cls != 2)
    # Modern pixels next to low-confidence ones are part-mixed with them by the bilinear resampling of
    # BlueTopo's 4 m grid; leave them to the fill as well (their slope would carry the error into it).
    low_ext = valid & binary_dilation(low, iterations=2)
    trend = smooth_masked(
        np.where(low, z_all, np.nan), s["low_confidence_sigma_m"] / reg.res
    )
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
    return z_mod, trend, cls


def fill_low_confidence(
    z: np.ndarray, trend: np.ndarray, tension: float = 0.0
) -> np.ndarray:
    """Fill the gaps left where only low-confidence data exists (ADR-022): the smoothed trend plus a
    tension-spline correction that matches the merged surface around each gap in value and slope
    (the tension limits overshoot next to rough rock). Small or enclosed gaps follow the surveys
    around them; large open ones keep the trend's broad shape. Gaps with no data around them get
    the trend as is."""
    from . import fill

    gap = np.isnan(z) & ~np.isnan(trend)
    if not gap.any():
        return z
    t_ext = merge.extend(trend, 3)
    known = ~np.isnan(z) & ~np.isnan(t_ext)
    c = np.where(known, z - t_ext, np.nan)
    c = fill.spline(c, known, gap, tension)
    out = z.copy()
    out[gap] = trend[gap] + np.nan_to_num(c[gap], nan=0.0)
    return out


def erode_edges(z: np.ndarray, px: int) -> np.ndarray:
    """Drop `px` pixels along every data edge (edge-of-survey pixels are often noisy)."""
    from scipy.ndimage import binary_erosion

    if px <= 0:
        return z
    keep = binary_erosion(~np.isnan(z), iterations=px)
    return np.where(keep, z, np.nan)


def _res(path: Path) -> float:
    with rasterio.open(path) as d:
        return float(d.res[0])


def normalize(
    cfg: dict, reg: Region, fetched: dict
) -> tuple[dict[tuple, np.ndarray], dict[str, float | np.ndarray]]:
    """One elevation array on the region grid per priority layer (source, class), in the source's own
    vertical datum (`sources.<name>.vertical_datum`); `run` shifts them to MLLW. Also each source's
    native cell size in m (a number, or per pixel for NOAA's mixed 1 m / 2 m grids)."""
    layers: dict[tuple, np.ndarray] = {}
    cells: dict[str, float | np.ndarray] = {}
    for name, paths in fetched.items():
        if name.startswith("csmp"):
            layers[(name, None, 0, 0)] = _warp(paths[0], 1, reg, Resampling.bilinear)
            cells[name] = _res(paths[0])
        elif name == "bluetopo":
            z, trend, cls = bluetopo_surface(cfg, reg, paths)
            layers[(name, None, 0, 0)] = z
            layers[("bluetopo_trend", None, 0, 0)] = trend
            layers[("bluetopo_class", None, 0, 0)] = cls
            cells[name] = _res(paths[0])
        elif name == "noaa_bag":
            layers[(name, None, 0, 0)], cells[name] = noaa_bag_surface(cfg, reg, paths)
    return layers, cells


def land_mask(cfg: dict, reg: Region, coastline: Path):
    """(land polygon in lon/lat, boolean land array on the region grid)."""
    poly = land.land_polygon(coastline, reg.bbox, cfg["land"]["pad_deg"])
    t = Transformer.from_crs("EPSG:4326", reg.crs, always_xy=True)
    poly_work = ops.transform(t.transform, poly)
    arr = rasterize(
        [(poly_work, 1)],
        out_shape=reg.shape,
        transform=reg.transform,
        fill=0,
        dtype="uint8",
    )
    return poly, arr.astype(bool)


def write_tif(path: Path, reg: Region, arr: np.ndarray, dtype="float32", nodata=np.nan):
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


def run(cfg: dict, reg: Region, raw: Path, work: Path) -> dict[str, Path]:
    fetched = fetch(cfg, reg, raw)
    layers, cells = normalize(cfg, reg, fetched)

    lat_c = (reg.bbox[1] + reg.bbox[3]) / 2
    off = datum.mllw_offset(cfg["datum"], lat_c)
    log.info("datum: MLLW − NAVD88 = %+.3f m at lat %.3f", off, lat_c)

    # Priority entries for this region's sources only (layer indices from feather_merge follow this list).
    prio = [p for p in cfg["priority"] if p["source"] in reg.sources]
    ordered = []
    for p in prio:
        z = layers[(p["source"], None, 0, 0)]
        if p.get("erode_edge_m"):
            z = erode_edges(z, round(p["erode_edge_m"] / reg.res))
        vd = cfg["sources"][p["source"]]["vertical_datum"]
        if vd == "NAVD88":
            z = datum.navd88_to_mllw(z, off)
        elif vd != "MLLW":
            raise ValueError(f"{p['source']}: unsupported vertical datum {vd}")
        ordered.append(z)
    log.info("merging %d layers", len(ordered))
    tension = cfg["fill_tension_per_m2"] * reg.res**2
    z, layer_idx = merge.feather_merge(ordered, cfg["feather_m"] / reg.res, tension)
    trend = layers.get(("bluetopo_trend", None, 0, 0))
    if trend is not None:
        vd = cfg["sources"]["bluetopo"]["vertical_datum"]
        trend = datum.navd88_to_mllw(trend, off) if vd == "NAVD88" else trend
        filled = np.isnan(z) & ~np.isnan(trend)
        z = fill_low_confidence(z, trend, tension)
        log.info("low-confidence fill: %d px", filled.sum())
    # Class raster (merge.SOURCE_CLASS): 1 CSMP, 2/3/4 BlueTopo modern/chart/old, 5 NOAA BAG, 0 none.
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
        cell[filled] = cells["bluetopo"]
    cell = np.maximum(cell, reg.res)

    poly, is_land = land_mask(cfg, reg, fetched["coastline"])
    water = ~is_land
    z_water = np.where(water, z, np.nan)

    out = {
        "dem_full": work
        / "dem_mllw_full.tif",  # incl. land elevations (for hillshade context, DEM tiles)
        "dem": work / "dem_mllw.tif",  # water only
        "class": work / "source_class.tif",
        "cell": work / "cell_m.tif",  # native cell size, water only
        "land": work / "land.geojson",
    }
    write_tif(out["dem_full"], reg, z)
    write_tif(out["dem"], reg, z_water)
    write_tif(
        out["class"],
        reg,
        np.where(water, cls, merge.NODATA_CLASS),
        dtype="uint8",
        nodata=0,
    )
    write_tif(out["cell"], reg, np.where(water, cell, np.nan))
    import json

    from shapely.geometry import mapping

    out["land"].write_text(
        json.dumps({"type": "Feature", "properties": {}, "geometry": mapping(poly)})
    )

    wv = water & ~np.isnan(z)
    stats = {i: (cls[wv] == i).mean() for i in range(1, 6)}
    log.info(
        "water px with data: %.1f%%; by class %s",
        100 * wv.sum() / water.sum(),
        {k: f"{v:.1%}" for k, v in stats.items()},
    )
    log.info(
        "depth range (water): %.1f .. %.1f m MLLW",
        np.nanmin(z_water),
        np.nanmax(z_water),
    )
    return out
