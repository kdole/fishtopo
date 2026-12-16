"""Steps fetch → normalize → datum → merge → mask, block by block (ADR-020, ADR-027): one GeoTIFF per
block and layer in data/work/<region>/blocks/<layer>/, mosaicked by a VRT per layer in data/work/<region>/."""

from __future__ import annotations

import json
import logging
import os
import subprocess
import time
from concurrent.futures import ProcessPoolExecutor, as_completed
from dataclasses import dataclass, field
from pathlib import Path

import numpy as np
import rasterio
from pyproj import Transformer
from rasterio.enums import Resampling
from rasterio.features import rasterize
from rasterio.vrt import WarpedVRT
from rasterio.windows import Window
from shapely import ops
from shapely.geometry import mapping

from . import datum, merge
from .config import Block, Region, blocks
from .sources import bluetopo, csmp, land, noaa_bag

log = logging.getLogger(__name__)


def fetch(cfg: dict, reg: Region, raw: Path, checksums: dict | None = None) -> dict:
    """Source files per source name, plus the coastline. Published SHA-256s (BlueTopo) go into
    `checksums` (path → hex) for the block cache keys."""
    got = {}
    for name in reg.sources:
        s = cfg["sources"][name]
        if name.startswith("csmp"):
            got[name] = [csmp.fetch(s, raw)]
        elif name == "bluetopo":
            got[name] = bluetopo.fetch(s, raw, reg.bbox, checksums)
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
) -> tuple[np.ndarray, np.ndarray]:
    """NOAA survey grids → one MLLW surface on the region grid (ADR-018): despike each grid at its
    native resolution, average it down to the region grid, blend the grids by config order, fill
    small holes. Also returns each pixel's native cell size (m; of the dominant grid, NaN = none)."""
    from rasterio.warp import reproject

    s = cfg["sources"]["noaa_bag"]
    layers, cells = [], [np.nan]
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
        return np.full(reg.shape, np.nan), np.full(reg.shape, np.nan)
    z, idx = merge.feather_merge(layers, s["internal_feather_m"] / reg.res)
    z = noaa_bag.fill_small_holes(z, s["max_hole_px"])
    cell = np.asarray(cells)[idx]
    cell[np.isnan(cell) & ~np.isnan(z)] = max(
        cells[1:]
    )  # filled holes: coarsest grid here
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
        if name in reg.sources and not paths:  # no file of this source under the block
            empty = np.full(reg.shape, np.nan)
            layers[(name, None, 0, 0)] = empty
            if name == "bluetopo":
                layers[("bluetopo_trend", None, 0, 0)] = empty
                layers[("bluetopo_class", None, 0, 0)] = empty
            cells[name] = np.nan
        elif name.startswith("csmp"):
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


def land_polygon(cfg: dict, reg: Region, coastline: Path):
    """Land polygon (lon/lat, working CRS) for the region."""
    poly = land.land_polygon(coastline, reg.bbox, cfg["land"]["pad_deg"])
    t = Transformer.from_crs("EPSG:4326", reg.crs, always_xy=True)
    return poly, ops.transform(t.transform, poly)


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
    "dem": ("dem_mllw", "float32", np.nan),  # water only
    "class": ("source_class", "uint8", merge.NODATA_CLASS),  # merge.SOURCE_CLASS codes
    "cell": ("cell_m", "float32", np.nan),  # native cell size, water only (ADR-025)
}


def outputs(work: Path) -> dict[str, Path]:
    out = {k: work / f"{stem}.vrt" for k, (stem, _, _) in OUTPUTS.items()}
    out["land"] = work / "land.geojson"
    return out


def merge_block(
    cfg: dict, reg: Region, fetched: dict, land_work, off: float
) -> dict[str, np.ndarray]:
    """Normalize → datum → merge → fill → mask on one block's grid (`reg`: the block with its margin).
    Returns the OUTPUTS arrays on that grid, and the water mask."""
    layers, cells = normalize(cfg, reg, fetched)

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
    tension = cfg["fill_tension_per_m2"] * reg.res**2
    z, layer_idx = merge.feather_merge(ordered, cfg["feather_m"] / reg.res, tension)
    trend = layers.get(("bluetopo_trend", None, 0, 0))
    filled = np.zeros(reg.shape, dtype=bool)
    if trend is not None:
        vd = cfg["sources"]["bluetopo"]["vertical_datum"]
        trend = datum.navd88_to_mllw(trend, off) if vd == "NAVD88" else trend
        filled = np.isnan(z) & ~np.isnan(trend)
        z = fill_low_confidence(z, trend, tension)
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

    is_land = rasterize(
        [(land_work, 1)],
        out_shape=reg.shape,
        transform=reg.transform,
        fill=0,
        dtype="uint8",
    ).astype(bool)
    water = ~is_land
    return {
        "dem_full": z,
        "dem": np.where(water, z, np.nan),
        "class": np.where(water, cls, merge.NODATA_CLASS),
        "cell": np.where(water, cell, np.nan),
        "water": water,  # for stats; not written
        "filled": filled,  # low-confidence fill (cut_gap_px); not written
    }


def cut_gap_px(filled: np.ndarray, inner: tuple[slice, slice]) -> int:
    """Core pixels in low-confidence fill areas that reach a cut edge of the block (one with a margin
    beyond it). The fill is a spline solve over each whole area (ADR-022), so where an area is cut,
    its fill near the core can differ from a whole-region build: a sign the margin is too small."""
    from scipy.ndimage import label

    lab, n = label(filled)
    if n == 0:
        return 0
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
        return 0
    cut = np.unique(np.concatenate(edges))
    cut = cut[cut > 0]
    return int(np.isin(lab[inner], cut).sum())


_ONE_THREAD = {
    k: "1"
    for k in (
        "OMP_NUM_THREADS",
        "OPENBLAS_NUM_THREADS",
        "VECLIB_MAXIMUM_THREADS",
        "MKL_NUM_THREADS",
        "GDAL_NUM_THREADS",
    )
}


@dataclass
class BlockStats:
    n_water: int = 0
    n_data: int = 0
    by_cls: np.ndarray = field(default_factory=lambda: np.zeros(6, dtype=np.int64))
    zmin: float = np.inf
    zmax: float = -np.inf
    n_cut: int = 0
    seconds: float = 0.0

    def add(self, o: BlockStats) -> None:
        self.n_water += o.n_water
        self.n_data += o.n_data
        self.by_cls += o.by_cls
        self.zmin, self.zmax = min(self.zmin, o.zmin), max(self.zmax, o.zmax)
        self.n_cut += o.n_cut

    def to_json(self) -> dict:
        return {
            "n_water": self.n_water,
            "n_data": self.n_data,
            "by_cls": self.by_cls.tolist(),
            "zmin": self.zmin if np.isfinite(self.zmin) else None,
            "zmax": self.zmax if np.isfinite(self.zmax) else None,
            "n_cut": self.n_cut,
            "seconds": self.seconds,
        }

    @classmethod
    def from_json(cls, d: dict) -> BlockStats:
        return cls(
            n_water=d["n_water"],
            n_data=d["n_data"],
            by_cls=np.asarray(d["by_cls"], dtype=np.int64),
            zmin=np.inf if d["zmin"] is None else d["zmin"],
            zmax=-np.inf if d["zmax"] is None else d["zmax"],
            n_cut=d["n_cut"],
            seconds=d["seconds"],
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


def block_inputs(fetched: dict, bounds: dict, g: Region) -> dict:
    """`fetched` cut down to the files that reach block grid `g` (coastline left out: the land
    polygon is passed on its own)."""
    left, top = g.transform.c, g.transform.f
    right, bottom = left + g.width * g.res, top - g.height * g.res
    pad = INPUT_PAD_M

    def meets(p):
        b = bounds.get(p)
        return b is None or (
            b[0] < right + pad
            and b[2] > left - pad
            and b[1] < top + pad
            and b[3] > bottom - pad
        )

    return {
        n: [p for p in ps if meets(p)] for n, ps in fetched.items() if n != "coastline"
    }


def block_key(
    cfg: dict,
    reg: Region,
    b: Block,
    inputs: dict,
    land_work,
    off: float,
    raw: Path,
    checksums: dict,
) -> dict:
    """What one block's merge reads (ADR-028); `cache.digest` of this is its key."""
    from shapely import box, to_wkb

    from . import cache

    g = b.grid
    left, top = g.transform.c, g.transform.f
    clip = land_work.intersection(
        box(left, top - g.height * g.res, left + g.width * g.res, top)
    )
    return {
        "code": cache.code_version(),
        "grid": cache.grid_id(g),
        "inner": [[s.start, s.stop] for s in b.inner],
        "config": cache.merge_config(cfg, reg),
        "datum_offset_m": off,
        "land": cache.sha256_bytes(to_wkb(clip, hex=False)),
        "inputs": {
            n: [cache.file_id(p, raw, checksums) for p in ps]
            + (
                [cache.file_id(Path(str(p) + ".aux.xml"), raw, checksums) for p in ps]
                if n == "bluetopo"
                else []
            )
            for n, ps in sorted(inputs.items())
        },
    }


def _block_files(bdir: Path, b: Block) -> list[Path]:
    return [bdir / stem / f"{block_name(b)}.tif" for stem, _, _ in OUTPUTS.values()]


def _block_job(job) -> tuple[Block, BlockStats]:
    """Merge one block, write its core GeoTIFFs, then its key; top level so a process pool can run it."""
    from . import cache

    cfg, b, fetched, land_work, off, bdir, key = job
    t0 = time.time()
    kpath = bdir / "keys" / f"{block_name(b)}.json"
    kpath.unlink(
        missing_ok=True
    )  # no valid key while the block's files are being replaced
    arrs = merge_block(cfg, b.grid, fetched, land_work, off)
    core = {key_: a[b.inner] for key_, a in arrs.items()}
    for path, (_, dtype, nodata), k in zip(
        _block_files(bdir, b), OUTPUTS.values(), OUTPUTS
    ):
        write_tif(path, b.core_grid, core[k], dtype, nodata)
    zw = core["dem"]
    wv = ~np.isnan(zw)
    st = BlockStats(
        n_water=int(core["water"].sum()),
        n_data=int(wv.sum()),
        by_cls=np.bincount(core["class"][wv], minlength=6)[:6].astype(np.int64),
        n_cut=cut_gap_px(arrs["filled"], b.inner),
    )
    if wv.any():
        st.zmin, st.zmax = float(zw[wv].min()), float(zw[wv].max())
    st.seconds = time.time() - t0
    cache.write(kpath, {"key": cache.digest(key), "inputs": key, "stats": st.to_json()})
    return b, st


def _remove_stale(bdir: Path, names: set[str]) -> None:
    """Delete block files and keys of blocks no longer in the region's block list."""
    for sub in [*(stem for stem, _, _ in OUTPUTS.values()), "keys"]:
        for p in (bdir / sub).glob("*"):
            if p.stem not in names:
                p.unlink()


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
    # One offset at the region's centre latitude for now (per pixel: PLAN 2a, ADR-004).
    lat_c = (reg.bbox[1] + reg.bbox[3]) / 2
    off = datum.mllw_offset(cfg["datum"], lat_c)
    log.info("datum: MLLW − NAVD88 = %+.3f m at lat %.3f", off, lat_c)
    poly, land_work = land_polygon(cfg, reg, fetched["coastline"])

    out = outputs(work)
    bdir = work / "blocks"
    for stem, _, _ in OUTPUTS.values():  # whole-region GeoTIFFs from before ADR-027
        (work / f"{stem}.tif").unlink(missing_ok=True)

    bc = cfg["blocks"]
    bl = blocks(reg, bc["size_m"], bc["margin_m"])
    _remove_stale(bdir, {block_name(b) for b in bl})
    bounds = source_bounds(fetched, reg.crs)

    tot = BlockStats()
    todo, why = [], {}
    for b in bl:
        inputs = block_inputs(fetched, bounds, b.grid)
        key = block_key(cfg, reg, b, inputs, land_work, off, raw, checksums)
        old = cache.read(bdir / "keys" / f"{block_name(b)}.json")
        have = all(p.exists() for p in _block_files(bdir, b))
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
        todo.append((prev, b, (cfg, b, inputs, land_work, off, bdir, key)))
    # Slowest first (by last build's time; never-built blocks first of all): the pool's finish time is
    # set by the last long block to start.
    todo.sort(key=lambda t: -t[0])
    jobs = [j for _, _, j in todo]

    n_workers = max(1, min(workers or bc.get("workers", 1), len(jobs)))
    log.info(
        "%d blocks of ≤ %g m (+ %g m margin) on a %d × %d grid: %d unchanged, %d to merge%s, %d worker(s)",
        len(bl),
        bc["size_m"],
        bc["margin_m"],
        reg.width,
        reg.height,
        len(bl) - len(jobs),
        len(jobs),
        f" ({', '.join(f'{k}: {v}' for k, v in sorted(why.items()))})" if why else "",
        n_workers if jobs else 0,
    )
    if n_workers == 1:
        results = map(_block_job, jobs)
    else:
        # Separate processes: numpy/scipy and GDAL don't share well across threads; each block is
        # independent (ADR-027). Results are small (counts); the arrays go to disk in the worker.
        # One thread per worker for BLAS / OpenMP (inherited when the workers spawn): with several
        # workers each starting a thread per core, a block took ~5× as long as it does alone.
        saved = {k: os.environ.get(k) for k in _ONE_THREAD}
        os.environ.update(_ONE_THREAD)
        pool = ProcessPoolExecutor(max_workers=n_workers)
        results = (
            f.result() for f in as_completed(pool.submit(_block_job, j) for j in jobs)
        )
    try:
        for k, (b, st) in enumerate(results, start=1):
            tot.add(st)
            log.info(
                "block %d/%d (row %d, col %d): %.1f s",
                k,
                len(jobs),
                b.row,
                b.col,
                st.seconds,
            )
    finally:
        if n_workers > 1:
            pool.shutdown(cancel_futures=True)
            for k, v in saved.items():
                if v is None:
                    os.environ.pop(k, None)
                else:
                    os.environ[k] = v

    for key, (stem, _, _) in OUTPUTS.items():
        # Paths relative to the VRT, so a copy of work/<region>/ stays self-contained.
        lst = bdir / f"{stem}.txt"
        tifs = sorted((bdir / stem).glob("*.tif"))
        lst.write_text("".join(f"{p.relative_to(work)}\n" for p in tifs))
        out[key].unlink(missing_ok=True)
        subprocess.run(
            [
                "gdalbuildvrt",
                "-q",
                "-input_file_list",
                str(lst.relative_to(work)),
                out[key].name,
            ],
            check=True,
            cwd=work,
        )
    out["land"].write_text(
        json.dumps({"type": "Feature", "properties": {}, "geometry": mapping(poly)})
    )

    log.info(
        "water px with data: %.1f%%; by class %s",
        100 * tot.n_data / max(tot.n_water, 1),
        {i: f"{tot.by_cls[i] / max(tot.n_data, 1):.1%}" for i in range(1, 6)},
    )
    log.info("depth range (water): %.1f .. %.1f m MLLW", tot.zmin, tot.zmax)
    n_cut, n_water = tot.n_cut, tot.n_water
    if n_cut:
        # With a 500 m margin these changed the result by ≤ 1.5 mm on pacifica-hmb (ADR-027).
        log.info(
            "low-confidence fills cut by a block edge: %d px (%.1f%% of water)",
            n_cut,
            100 * n_cut / max(n_water, 1),
        )
    return out
