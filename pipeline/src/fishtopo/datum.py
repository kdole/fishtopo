"""NAVD88 → MLLW (ADR-004, ADR-030).

`station_offset` (Phase 1): one value per region, interpolated by latitude between stations in
config. `water_distance` (ADR-030): MLLW − NAVD88 at CO-OPS tide stations (fetched from the CO-OPS
metadata API, cached in raw/coops/), interpolated per pixel by distance through water, so a station
across a peninsula or a headland doesn't count; written as a coarse grid per region that each
block samples. Interim until VDatum grids replace it inside the bays (manual download)."""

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
    """MLLW − NAVD88 on a coarse grid of the working CRS (one per region); blocks sample it."""

    def __init__(self, values: np.ndarray, transform: Affine, crs: str):
        self.values, self.transform, self.crs = values, transform, crs

    def on(self, reg) -> np.ndarray:
        """Bilinear on grid `reg` (edges: nearest value)."""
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
        if np.isnan(out).any():  # past the grid's edge
            from scipy.ndimage import distance_transform_edt

            if np.isnan(out).all():
                return np.full(reg.shape, float(np.nanmean(self.values)))
            _, (ny, nx) = distance_transform_edt(np.isnan(out), return_indices=True)
            out = out[ny, nx]
        return out

    def window_id(self, reg) -> list:
        """The cells under grid `reg` (+ 2), rounded to 0.1 mm: a block's cache key (ADR-028)."""
        inv = ~self.transform
        left, top = reg.transform.c, reg.transform.f
        c0, r0 = inv * (left, top)
        c1, r1 = inv * (left + reg.width * reg.res, top - reg.height * reg.res)
        h, w = self.values.shape
        r0, c0 = max(int(np.floor(r0)) - 2, 0), max(int(np.floor(c0)) - 2, 0)
        r1, c1 = min(int(np.ceil(r1)) + 2, h), min(int(np.ceil(c1)) + 2, w)
        win = np.round(self.values[r0:r1, c0:c1], 4)
        return [r0, c0, win.round(4).tolist()]


def region_offset(datum_cfg: dict, reg, land_work, extent_lonlat, raw: Path):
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
    res = float(datum_cfg["grid_m"])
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
    return OffsetGrid(f, tr, reg.crs), st
