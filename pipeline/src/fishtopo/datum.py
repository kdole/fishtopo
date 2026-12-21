"""NAVD88 → MLLW (ADR-004, ADR-030).

`station_offset` (Phase 1): one value per region, interpolated by latitude between stations in
config. `water_distance` (ADR-030): MLLW − NAVD88 at CO-OPS tide stations (fetched from the CO-OPS
metadata API, cached in raw/coops/), interpolated per pixel by distance through water, so a station
across a peninsula or a headland doesn't count; written as a coarse grid per region that each
block samples. Inside the bays, where `datum.vdatum` names a VDatum package (manual download),
its grids replace the stations' field, shifted onto NAVD88 by the stations' mean difference (ADR-058)."""

from __future__ import annotations

import json
import logging
from pathlib import Path

import numpy as np
from affine import Affine

log = logging.getLogger(__name__)

COOPS = "https://api.tidesandcurrents.noaa.gov/mdapi/prod/webapi/stations"


def mllw_offset(datum_cfg: dict, lat: float) -> float:
    """MLLW − NAVD88 (m) at a latitude, linearly interpolated between tide stations (clamped)."""
    if datum_cfg["method"] != "station_offset":
        raise NotImplementedError(datum_cfg["method"])
    st = sorted(datum_cfg["stations"], key=lambda s: s["lat"])
    return float(
        np.interp(lat, [s["lat"] for s in st], [s["mllw_minus_navd88_m"] for s in st])
    )


def navd88_to_mllw(z_navd88: np.ndarray, offset) -> np.ndarray:
    """Elevation above MLLW = elevation above NAVD88 − (MLLW − NAVD88); `offset` a number or an
    array on the same grid."""
    return z_navd88 - offset


def fetch_stations(datum_cfg: dict, raw: Path) -> list[dict]:
    """Stations in config with position and MLLW − NAVD88 from the CO-OPS metadata API (cached per
    station in raw/coops/). A config entry's own `mllw_minus_navd88_m` overrides the API's."""
    import httpx

    from .sources.http import USER_AGENT

    d = raw / "coops"
    d.mkdir(parents=True, exist_ok=True)
    out = []
    for s in datum_cfg["stations"]:
        sid = str(s["id"])
        cache = d / f"{sid}.json"
        if not cache.exists():
            h = {"User-Agent": USER_AGENT}
            meta = httpx.get(f"{COOPS}/{sid}.json", headers=h, timeout=60)
            meta.raise_for_status()
            dat = httpx.get(
                f"{COOPS}/{sid}/datums.json?units=metric", headers=h, timeout=60
            )
            dat.raise_for_status()
            cache.write_text(
                json.dumps(
                    {"station": meta.json()["stations"][0], "datums": dat.json()}
                )
            )
        j = json.loads(cache.read_text())
        datums = {x["name"]: x["value"] for x in j["datums"].get("datums") or []}
        if "mllw_minus_navd88_m" in s:
            v = float(s["mllw_minus_navd88_m"])
        elif "MLLW" in datums and "NAVD88" in datums:
            v = datums["MLLW"] - datums["NAVD88"]
        else:
            raise ValueError(
                f"station {sid}: no NAVD88 datum published; give a value in config"
            )
        st = j["station"]
        out.append(
            {
                "id": sid,
                "name": s.get("name", st["name"]),
                "lat": float(st["lat"]),
                "lon": float(st["lng"]),
                "mllw_minus_navd88_m": round(v, 4),
                "epoch": j["datums"].get("epoch"),
            }
        )
    return out


def water_distance_offset(
    xy: np.ndarray,
    values: np.ndarray,
    water: np.ndarray,
    transform: Affine,
    k: int = 4,
    snap_m: float = 2000.0,
) -> np.ndarray:
    """MLLW − NAVD88 on a coarse grid: stations at `xy` (working CRS) with `values`, interpolated
    through the `water` cells by modified Shepard weights of the shortest water-path distance
    (8-connected): w_i = ((R − d_i)₊ / (R d_i))², R = distance to the (k+1)-th nearest station, so
    only the k nearest count and the field stays continuous where that set changes. Each station
    is snapped to the nearest water cell within `snap_m`. Cells no station reaches through water
    (land, lakes) take the value of the nearest cell that one does."""
    from scipy.ndimage import distance_transform_edt
    from scipy.sparse import coo_matrix
    from scipy.sparse.csgraph import dijkstra

    res = transform.a
    h, w = water.shape
    idx = -np.ones(water.shape, dtype=np.int64)
    idx[water] = np.arange(water.sum())
    rows, cols, wts = [], [], []
    for dy, dx in ((0, 1), (1, 0), (1, 1), (1, -1)):
        c0, c1 = max(0, -dx), w - max(0, dx)
        a = idx[0 : h - dy, c0:c1]
        b = idx[dy:h, c0 + dx : c1 + dx]
        m = (a >= 0) & (b >= 0)
        rows.append(a[m])
        cols.append(b[m])
        wts.append(np.full(m.sum(), res * np.hypot(dx, dy)))
    n = int(water.sum())
    g = coo_matrix(
        (np.concatenate(wts), (np.concatenate(rows), np.concatenate(cols))),
        shape=(n, n),
    ).tocsr()

    # snap stations to water cells
    _, (ny, nx) = distance_transform_edt(~water, return_indices=True)
    src, vals = [], []
    for (x, y), v in zip(xy, values):
        c, r = ~transform * (x, y)
        r, c = int(np.clip(np.floor(r), 0, h - 1)), int(np.clip(np.floor(c), 0, w - 1))
        r2, c2 = ny[r, c], nx[r, c]
        if np.hypot(r2 - r, c2 - c) * res > snap_m or not water[r2, c2]:
            log.warning(
                "tide station at (%.0f, %.0f) is not near water; left out", x, y
            )
            continue
        src.append(idx[r2, c2])
        vals.append(v)
    if not src:
        raise ValueError("no tide station near the water of this region")
    vals = np.asarray(vals, dtype="float64")
    if len(src) == 1:
        return np.full(water.shape, vals[0])
    d = dijkstra(g, directed=False, indices=src)  # (stations, water cells)
    d = np.maximum(d, res / 2)  # the station's own cell
    kk = min(k, len(src) - 1)
    order = np.sort(d, axis=0)
    big_r = order[kk]  # distance to the (k+1)-th nearest
    with np.errstate(invalid="ignore", divide="ignore"):
        # fewer than k + 1 stations reach a cell: R → ∞, i.e. plain inverse-square weights
        wgt = np.where(
            np.isfinite(big_r),
            np.where(d < big_r, ((big_r - d) / (big_r * d)) ** 2, 0.0),
            np.where(np.isfinite(d), 1.0 / d**2, 0.0),
        )
    tot = wgt.sum(axis=0)
    field = np.full(n, np.nan)
    ok = tot > 0
    field[ok] = (wgt[:, ok] * vals[:, None]).sum(axis=0) / tot[ok]
    out = np.full(water.shape, np.nan)
    out[water] = field
    reached = ~np.isnan(out)
    _, (ny, nx) = distance_transform_edt(~reached, return_indices=True)
    return out[ny, nx]


class OffsetGrid:
    """MLLW − NAVD88 on a coarse grid of the working CRS (one per region); blocks sample it.
    `inner`: a finer grid that counts instead wherever it reaches (the bays' VDatum)."""

    def __init__(self, values: np.ndarray, transform: Affine, crs: str, inner=None):
        self.values, self.transform, self.crs = values, transform, crs
        self.inner = inner

    def cells(self, bounds, pad: int = 2) -> tuple[int, int, int, int]:
        """Rows r0:r1 and columns c0:c1 under `bounds` (left, bottom, right, top) and `pad` more."""
        inv = ~self.transform
        c0, r0 = inv * (bounds[0], bounds[3])
        c1, r1 = inv * (bounds[2], bounds[1])
        h, w = self.values.shape
        return (
            max(int(np.floor(r0)) - pad, 0),
            min(int(np.ceil(r1)) + pad, h),
            max(int(np.floor(c0)) - pad, 0),
            min(int(np.ceil(c1)) + pad, w),
        )

    def clip(self, bounds) -> OffsetGrid:
        """The part a block inside `bounds` reads: gives the same values there."""
        r0, r1, c0, c1 = self.cells(bounds, 4)
        inner = None
        if self.inner is not None:
            a, b, c, d = self.inner.cells(bounds, 0)
            inner = self.inner.clip(bounds) if b > a and d > c else None
        if r1 <= r0 or c1 <= c0:
            return self
        return OffsetGrid(
            self.values[r0:r1, c0:c1],
            self.transform @ Affine.translation(c0, r0),
            self.crs,
            inner,
        )

    def on(self, reg) -> np.ndarray:
        """Bilinear on grid `reg` (edges: nearest value)."""
        out = self._on(reg)
        if self.inner is not None:
            v = self.inner._on(reg, False)
            out = np.where(np.isnan(v), out, v)
        return out

    def _on(self, reg, extend: bool = True) -> np.ndarray:
        from rasterio.enums import Resampling
        from rasterio.warp import reproject

        out = np.full(reg.shape, np.nan)
        reproject(
            self.values,
            out,
            src_transform=self.transform,
            src_crs=self.crs,
            dst_transform=reg.transform,
            dst_crs=reg.crs,
            src_nodata=np.nan,
            dst_nodata=np.nan,
            resampling=Resampling.bilinear,
        )
        if extend and np.isnan(out).any():  # past the grid's edge
            from scipy.ndimage import distance_transform_edt

            if np.isnan(out).all():
                return np.full(reg.shape, float(np.nanmean(self.values)))
            _, (ny, nx) = distance_transform_edt(np.isnan(out), return_indices=True)
            out = out[ny, nx]
        return out

    def window_id(self, reg) -> list:
        """The cells under grid `reg` (+ 2), rounded to 0.1 mm: a block's cache key (ADR-028)."""
        left, top = reg.transform.c, reg.transform.f
        bounds = (left, top - reg.height * reg.res, left + reg.width * reg.res, top)
        r0, r1, c0, c1 = self.cells(bounds)
        out = [r0, c0, self.values[r0:r1, c0:c1].round(4).tolist()]
        if self.inner is not None:
            r0, r1, c0, c1 = self.inner.cells(bounds, 0)
            if r1 > r0 and c1 > c0:
                out.append(self.inner.window_id(reg))
        return out


def read_gtx(data: bytes) -> tuple[np.ndarray, float, float, float, float]:
    """A VDatum grid: (values south → north with NaN for nodata, south latitude, west longitude in
    −180..180, latitude step, longitude step)."""
    lat0, lon0, dlat, dlon = np.frombuffer(data, ">f8", 4)
    rows, cols = np.frombuffer(data, ">i4", 2, offset=32)
    a = np.frombuffer(data, ">f4", rows * cols, offset=40).reshape(rows, cols)
    a = np.where(a < -88.0, np.nan, a.astype("float64"))
    return a, float(lat0), float((lon0 + 180) % 360 - 180), float(dlat), float(dlon)


def _main_water(v: np.ndarray) -> np.ndarray:
    """The biggest connected part of a VDatum grid, without its marsh cells' speckle (they stand up to
    0.8 m off the channel beside them): the stations' shift is known only for that part."""
    from scipy.ndimage import distance_transform_edt, label, median_filter

    ok = ~np.isnan(v)
    lab, n = label(ok, np.ones((3, 3)))
    if n == 0:
        return v
    ok = lab == 1 + np.argmax(np.bincount(lab.ravel())[1:])
    _, (iy, ix) = distance_transform_edt(~ok, return_indices=True)
    return np.where(ok, median_filter(v[iy, ix], 5), np.nan)


def vdatum_offset(
    path: Path, stations: list[dict], base: OffsetGrid, res: float, fade_m: float
) -> OffsetGrid | None:
    """`base` with the VDatum package `path` (zip) in it (ADR-058). MLLW − NAVD88 = mllw − tss plus a
    constant: `tss` is on another geoid than the stations' NAVD88, by the same ~0.8 m all over the
    bay, so the constant is the mean difference at the stations the package covers. Beyond its cells
    the nearest one's value fades into `base` over `fade_m`."""
    import zipfile

    from pyproj import Transformer
    from scipy.ndimage import distance_transform_edt

    with zipfile.ZipFile(path) as z:

        def grid(kind):
            name = next(n for n in z.namelist() if n.endswith(f"_{kind}.gtx"))
            return read_gtx(z.read(name))

        mllw, lat0, lon0, dlat, dlon = grid("mllw")
        tss, *same = grid("tss")
    if same != [lat0, lon0, dlat, dlon] or mllw.shape != tss.shape:
        raise ValueError(f"{path}: mllw and tss are on different grids")
    v = _main_water(mllw - tss)

    def at(lon, lat):
        r = np.rint((np.asarray(lat) - lat0) / dlat).astype(int)
        c = np.rint((np.asarray(lon) - lon0) / dlon).astype(int)
        ok = (r >= 0) & (r < v.shape[0]) & (c >= 0) & (c < v.shape[1])
        return np.where(
            ok, v[np.clip(r, 0, v.shape[0] - 1), np.clip(c, 0, v.shape[1] - 1)], np.nan
        )

    d = np.array(
        [x["mllw_minus_navd88_m"] - at(x["lon"], x["lat"]) for x in stations], float
    )
    d = d[~np.isnan(d)]
    if len(d) < 3:
        raise ValueError(
            f"{path}: covers only {len(d)} tide station(s): can't place it"
        )
    log.info(
        "datum: VDatum %s, %+.3f m to NAVD88 from %d stations (sd %.3f m; ADR-058)",
        path.name, d.mean(), len(d), d.std(),
    )  # fmt: skip
    rows, cols = np.nonzero(~np.isnan(v))
    fwd = Transformer.from_crs("EPSG:4326", base.crs, always_xy=True)
    xs, ys = fwd.transform(lon0 + cols * dlon, lat0 + rows * dlat)
    # inside `base`: a region that doesn't reach the bay needs none of it
    h, w = base.values.shape
    bx0, by1 = base.transform.c, base.transform.f
    bx1, by0 = bx0 + w * base.transform.a, by1 - h * base.transform.a
    x0 = np.floor(max(xs.min() - fade_m, bx0) / res) * res
    x1 = np.ceil(min(xs.max() + fade_m, bx1) / res) * res
    y0 = np.floor(max(ys.min() - fade_m, by0) / res) * res
    y1 = np.ceil(min(ys.max() + fade_m, by1) / res) * res
    if x1 <= x0 or y1 <= y0:
        return None
    tr = Affine(res, 0, x0, 0, -res, y1)
    nx, ny = round((x1 - x0) / res), round((y1 - y0) / res)
    gx, gy = np.meshgrid(
        x0 + (np.arange(nx) + 0.5) * res, y1 - (np.arange(ny) + 0.5) * res
    )
    lon, lat = Transformer.from_crs(base.crs, "EPSG:4326", always_xy=True).transform(
        gx, gy
    )
    a = at(lon, lat) + d.mean()
    if np.isnan(a).all():
        return None
    dist, (iy, ix) = distance_transform_edt(np.isnan(a), return_indices=True)
    near = np.clip(1.0 - dist * res / fade_m, 0.0, 1.0)
    from types import SimpleNamespace

    here = SimpleNamespace(shape=(ny, nx), transform=tr, crs=base.crs)
    return OffsetGrid(near * a[iy, ix] + (1.0 - near) * base._on(here), tr, base.crs)


def region_offset(
    datum_cfg: dict,
    reg,
    land_work,
    extent_lonlat,
    raw: Path,
    grid_m: float | None = None,
):
    """The region's datum offset: a number (`station_offset`) or an OffsetGrid (`water_distance`,
    over `extent_lonlat`, the area the land polygon covers), plus the stations used (for the log)."""
    if datum_cfg["method"] == "station_offset":
        lat_c = (reg.bbox[1] + reg.bbox[3]) / 2
        return mllw_offset(datum_cfg, lat_c), []
    if datum_cfg["method"] != "water_distance":
        raise NotImplementedError(datum_cfg["method"])
    from pyproj import Transformer
    from rasterio.features import rasterize

    w, s, e, n = extent_lonlat
    every = fetch_stations(datum_cfg, raw)
    st = [x for x in every if w <= x["lon"] <= e and s <= x["lat"] <= n]
    if not st:  # small region between stations: the nearest one's value, as one number
        lon_c, lat_c = (w + e) / 2, (s + n) / 2
        k = np.cos(np.radians(lat_c))
        near = min(
            every, key=lambda x: np.hypot((x["lon"] - lon_c) * k, x["lat"] - lat_c)
        )
        log.info("datum: no tide station inside the region; nearest: %s", near["name"])
        return near["mllw_minus_navd88_m"], [near]
    t = Transformer.from_crs("EPSG:4326", reg.crs, always_xy=True)
    lons = np.r_[
        np.linspace(w, e, 20), np.full(20, e), np.linspace(e, w, 20), np.full(20, w)
    ]
    lats = np.r_[
        np.full(20, s), np.linspace(s, n, 20), np.full(20, n), np.linspace(n, s, 20)
    ]
    xs, ys = t.transform(lons, lats)
    res = float(grid_m or datum_cfg["grid_m"])
    x0, y1 = np.floor(min(xs) / res) * res, np.ceil(max(ys) / res) * res
    width, height = (
        int(np.ceil((max(xs) - x0) / res)),
        int(np.ceil((y1 - min(ys)) / res)),
    )
    tr = Affine(res, 0, x0, 0, -res, y1)
    # Water: inside the land polygon's lon/lat box (the projected grid's corners stick out of it:
    # they'd make false water paths along the edges) and not land.
    from shapely import ops
    from shapely.geometry import box

    inside = ops.transform(t.transform, box(w, s, e, n).segmentize(0.01))
    water = rasterize(
        [(inside, 1), (land_work, 0)],
        out_shape=(height, width),
        transform=tr,
        fill=0,
        dtype="uint8",
    ).astype(bool)
    xy = np.array([t.transform(x["lon"], x["lat"]) for x in st])
    vals = np.array([x["mllw_minus_navd88_m"] for x in st])
    f = water_distance_offset(
        xy, vals, water, tr, k=int(datum_cfg.get("neighbours", 4))
    )
    out = OffsetGrid(f, tr, reg.crs)
    vd = datum_cfg.get("vdatum")
    if vd:
        path = raw / vd["package"]
        if path.exists():
            out.inner = vdatum_offset(path, every, out, vd["grid_m"], vd["fade_m"])
        else:
            log.warning("datum: %s not there (browser download): stations only", path)
    return out, st
