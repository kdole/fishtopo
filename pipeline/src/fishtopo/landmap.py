"""The land map (ADR-050): shaded topo from 3DEP lidar and OSM, and NAIP aerial photos. Opt-in steps `land-topo`, `land-photo`.

Covers the region's land (`land.geojson`, ADR-039) within `inland_km` of its sea, and isn't cut at the coast: the app
clips it.
- `land-topo.pmtiles`: relief, cream → tan with height, from 2 m lidar.
- `land-contours.pmtiles`: height contours in feet. `land-places.geojson`: landmarks and launch features.
- `land-photo.pmtiles`: photos; `land-photo-fine.pmtiles`: the sharpest zooms, only near the region's sea.
"""

from __future__ import annotations

import json
import logging
import math
import re
import subprocess
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from pathlib import Path

import httpx
import numpy as np
import rasterio
from affine import Affine
from pyproj import Transformer
from rasterio.enums import Resampling
from rasterio.features import geometry_mask
from rasterio.vrt import WarpedVRT
from rasterio.warp import transform_bounds
from rasterio.windows import Window, from_bounds
from scipy.ndimage import gaussian_filter
from shapely import clip_by_rect, make_valid
from shapely.geometry import Point, box, shape
from shapely.ops import transform, unary_union
from shapely.prepared import prep

from . import render, tiles
from .cache import digest
from .sources.http import USER_AGENT

log = logging.getLogger("fishtopo.landmap")

CRS = "EPSG:26910"
FT = 0.3048
TINT_M = np.array([0, 60, 200, 400, 600], float)
TINT = np.array(
    [
        [238, 236, 222],
        [232, 228, 205],
        [222, 211, 180],
        [208, 192, 160],
        [214, 203, 182],
    ],
    float,
)
VSI_ENV = {
    "GDAL_DISABLE_READDIR_ON_OPEN": "EMPTY_DIR",
    "GDAL_HTTP_MAX_RETRY": "6",
    "GDAL_HTTP_RETRY_DELAY": "3",
}


def tile_box(z: int, x: int, y: int):
    """Tile z/x/y in lon/lat."""
    n = 2**z

    def lat(v):
        return math.degrees(math.atan(math.sinh(math.pi * (1 - 2 * v / n))))

    return box(x / n * 360 - 180, lat(y + 1), (x + 1) / n * 360 - 180, lat(y))


def touching(area):
    """`want` for tiles.write_pyramid: tiles that meet `area`."""
    p = prep(area)
    return lambda z, x, y: p.intersects(tile_box(z, x, y))


def project(url: str) -> str:
    return url.split("/Projects/")[1].split("/")[0]


def drawing_order(urls: list[str], projects: list[str]) -> list[str]:
    """Lidar files so that a VRT, which draws later files on top, shows the first-listed project."""

    def rank(u):
        return projects.index(project(u)) if project(u) in projects else len(projects)

    return sorted(urls, key=lambda u: (-rank(u), u))


def _bucket(url: str, prefix: str, folders: bool = False) -> list[str]:
    """Keys (or `folders`) under `prefix` in a public S3 bucket."""
    q, out = {"list-type": "2", "prefix": prefix}, []
    if folders:
        q["delimiter"] = "/"
    while True:
        r = httpx.get(url, params=q, timeout=60)
        r.raise_for_status()
        x = r.text
        out += re.findall(r"<Prefix>([^<]+/)</Prefix>", x)[1:] if folders else re.findall(r"<Key>([^<]+)</Key>", x)  # fmt: skip
        more = re.search(r"<NextContinuationToken>([^<]+)<", x)
        if not more:
            return out
        q["continuation-token"] = more[1]


def tile_corner(name: str) -> tuple[int, int] | None:
    """West and north edge (UTM 10N, m) of a 3DEP 1 m tile (10 km squares) from its name; None in another zone.
    Older names give no zone."""
    m = re.search(r"_(?:(\d\d)_)?x(\d+)y(\d+)_", name)
    if not m or m[1] not in (None, "10"):
        return None
    return int(m[2]) * 10_000, int(m[3]) * 10_000


def lidar_urls(lcfg: dict, raw: Path, area) -> list[str]:
    """3DEP 1 m tiles meeting the land, in drawing order. From the bucket's own list, cached: USGS's search
    service (TNM Access) finds the same tiles but times out for hours."""
    url, root = lcfg["lidar_bucket"], lcfg["lidar_prefix"]
    f = raw / "3dep_tiles.json"
    if not f.exists():
        with ThreadPoolExecutor(8) as ex:
            got = ex.map(lambda p: _bucket(url, p + "TIFF/"), _bucket(url, root, True))
            keys = sorted(k for ks in got for k in ks if k.endswith(".tif"))
        f.write_text(json.dumps(keys, indent=0))
    to_utm = Transformer.from_crs("EPSG:4326", CRS, always_xy=True).transform
    near = prep(transform(to_utm, area))
    urls = []
    for k in json.loads(f.read_text()):
        c = tile_corner(k.rsplit("/", 1)[1])
        if c and near.intersects(box(c[0], c[1] - 10_000, c[0] + 10_000, c[1])):
            urls.append(url + k)
    return drawing_order(urls, lcfg["dem_projects"])


def _write_dem(dst: Path, a: np.ndarray, tr) -> None:
    prof = {
        "driver": "GTiff",
        "height": a.shape[0],
        "width": a.shape[1],
        "count": 1,
        "dtype": "float32",
        "crs": CRS,
        "transform": tr,
        "nodata": np.nan,
        "tiled": True,
        "compress": "deflate",
        "predictor": 3,
    }
    tmp = dst.with_suffix(".part")
    with rasterio.open(tmp, "w", **prof) as d:
        d.write(np.round(a, 2), 1)
    tmp.rename(dst)


def fetch_dem(lcfg: dict, raw: Path, region: str, area) -> dict[str, Path]:
    """Only what is needed of each cloud-optimised tile: its 2 m overview (z16 needs no more)."""
    urls = lidar_urls(lcfg, raw, area)
    coarse = raw / "dem2m"
    coarse.mkdir(parents=True, exist_ok=True)

    def overview(url):
        dst = coarse / url.split("/")[-1]
        if not dst.exists():
            with (
                rasterio.Env(**VSI_ENV),
                rasterio.open("/vsicurl/" + url, overview_level=0) as s,
            ):
                if "zone 10" not in s.crs.to_wkt():  # a name without its zone
                    return None
                a = s.read(1, masked=True).filled(np.nan).astype("float32")
                _write_dem(dst, a, s.transform)
            log.info("lidar %s", dst.name)
        return dst

    with ThreadPoolExecutor(6) as ex:
        files = [f for f in ex.map(overview, urls) if f]
    out = {
        "2m": raw / f"dem2m_{region}.vrt",
        "16m": raw / f"dem16m_{region}.tif",
    }

    def mosaic(files):
        _run("gdalbuildvrt", "-q", "-overwrite", "-tr", 2, 2, out["2m"], *files)
        _run("gdalwarp", "-q", "-overwrite", "-multi", "-tr", 16, 16, "-r", "average",
             "-co", "COMPRESS=DEFLATE", out["2m"], out["16m"])  # fmt: skip

    mosaic(files)
    to_utm = Transformer.from_crs("EPSG:4326", CRS, always_xy=True).transform
    squares = holed(out["16m"], make_valid(transform(to_utm, area)))
    if squares:
        log.info("lidar: %d squares with holes, filled from 10 m heights", len(squares))
        with ThreadPoolExecutor(4) as ex:
            under = list(ex.map(lambda c: seamless(lcfg["seamless"], raw, c), squares))
        mosaic([*under, *files])  # the last one drawn wins
    return out


def holed(dem16: Path, area_utm, size: int = 10_000) -> list[tuple[int, int]]:
    """North-west corners of the `size` m squares with land the lidar misses (tiles USGS never delivered)."""
    with rasterio.open(dem16) as s:
        z, t = s.read(1), s.transform
    hole = np.isnan(z) & ~geometry_mask([area_utm], z.shape, t)
    rows, cols = np.nonzero(hole)
    x, y = t.c + (cols + 0.5) * t.a, t.f + (rows + 0.5) * t.e
    at = np.stack([np.floor(x / size), np.ceil(y / size)], 1).astype(int) * size
    return [(int(a), int(b)) for a, b in np.unique(at, axis=0)]


def seamless(url: str, raw: Path, corner: tuple[int, int], size: int = 10_000) -> Path:
    """USGS's 10 m heights, which have no holes, at 2 m on one square."""
    x, y = corner
    dst = raw / "dem10m" / f"x{x}y{y}.tif"
    if dst.exists():
        return dst
    dst.parent.mkdir(exist_ok=True)
    tr, n = Affine(2, 0, x, 0, -2, y), size // 2
    w, s_, e, n_ = transform_bounds(CRS, "EPSG:4326", x, y - size, x + size, y)
    out = np.full((n, n), np.nan, "float32")
    for lat in range(
        math.floor(s_) + 1, math.ceil(n_) + 1
    ):  # files are named by their north-west corner
        for lon in range(math.floor(w), math.ceil(e)):
            f = "/vsicurl/" + url.format(tile=f"n{lat:02d}w{-lon:03d}")
            with (
                rasterio.Env(**VSI_ENV),
                rasterio.open(f) as src,
                WarpedVRT(src, crs=CRS, transform=tr, width=n, height=n, nodata=np.nan,
                          resampling=Resampling.cubic_spline, dtype="float32") as v,
            ):  # fmt: skip
                a = v.read(1)
            out = np.where(np.isnan(out), a, out)
    _write_dem(dst, out, tr)
    return dst


def shade(dem: np.ndarray, cell: float, zfactor: float, azimuth: float) -> np.ndarray:
    """RGB of land heights (m): the height tint, darkened and lit by one light at 45°."""
    hs = render.hillshade(dem, cell, zfactor, 45, azimuth, slope_limit=(50, 72))
    f = np.clip(hs / math.sin(math.radians(45)), 0, 1.35)[..., None]
    rgb = np.stack([np.interp(dem, TINT_M, TINT[:, i]) for i in range(3)], -1)
    return np.clip(rgb * (0.45 + 0.55 * f), 0, 255).astype("uint8")


def cut(rgb: np.ndarray, reach, tr) -> np.ndarray:
    """`rgb` made transparent outside `reach` (EPSG:3857): past the strip there may be no data, and tiles are far
    bigger than its edge at low zooms."""
    h, w = rgb.shape[:2]
    a = tiles.coverage(reach, tr, (h, w))
    if (a == 1).all():
        return rgb
    return np.dstack([rgb, np.round(255 * a).astype("uint8")])


@dataclass(frozen=True)
class Relief:
    """`render` for tiles.write_pyramid; a plain object, so it can be sent to its workers."""

    dem: dict[str, Path]
    scale: float  # ground metres per Web Mercator metre
    azimuth: float
    reach: object  # polygon: see `cut`

    def __call__(self, z: int, tr, shp, px: float) -> np.ndarray:
        src = self.dem["16m"] if z <= 13 else self.dem["2m"]
        a = tiles.warp_to(src, tr, shp, Resampling.average)
        # Less exaggeration close in, where real slopes fill the screen.
        zf = float(np.interp(z, [11, 14, 17], [2.0, 1.5, 1.2]))
        rgb = shade(np.nan_to_num(a, nan=0.0), px * self.scale, zf, self.azimuth)
        return cut(rgb, self.reach, tr)


def relief(
    lcfg: dict, dem: dict, azimuth: float, area, reach, out: Path, workers: int
) -> None:
    mid = math.cos(math.radians((area.bounds[1] + area.bounds[3]) / 2))
    draw = Relief(dem, mid, azimuth, reach)
    tiles.write_pyramid(out / "land-topo.pmtiles", area.bounds, range(lcfg["min_zoom"], lcfg["max_zoom"] + 1),
                        256, draw, "webp", 80,
                        {"name": "FishTopo land relief", "attribution": lcfg["attribution"]},
                        method=4, want=touching(area), workers=workers)  # fmt: skip


def _smooth_feet(avg: Path, area_utm, dst: Path, size: int = 2048) -> None:
    """Heights (m) → smoothed feet, NaN off the land; in windows, so memory doesn't grow with the region."""
    m = 8  # past the Gaussian's reach (4 σ)
    with rasterio.open(avg) as s:
        prof = {**s.profile, "driver": "GTiff", "nodata": np.nan, "tiled": True,
                "blockxsize": 512, "blockysize": 512, "compress": "deflate",
                "BIGTIFF": "IF_SAFER", "SPARSE_OK": True}  # fmt: skip
        with rasterio.open(dst, "w", **prof) as d:
            for r0 in range(0, s.height, size):
                for c0 in range(0, s.width, size):
                    core = Window(c0, r0, min(size, s.width - c0), min(size, s.height - r0))  # fmt: skip
                    here = clip_by_rect(area_utm, *s.window_bounds(core))
                    if here.is_empty:
                        continue
                    r1, c1 = max(r0 - m, 0), max(c0 - m, 0)
                    h = min(r0 + core.height + m, s.height) - r1
                    w = min(c0 + core.width + m, s.width) - c1
                    z = np.nan_to_num(s.read(1, window=Window(c1, r1, w, h)))
                    z = (gaussian_filter(z, 1.2) / FT).astype("float32")
                    z = z[r0 - r1 :, c0 - c1 :][: core.height, : core.width]
                    z[geometry_mask([here], z.shape, s.window_transform(core))] = np.nan
                    d.write(z, 1, window=core)


def contours(lcfg: dict, dem: Path, area, work: Path, dest: Path) -> None:
    """Height contours from the lidar averaged to 5 m, ending at the land polygon."""
    c = lcfg["contours"]
    avg, ft = work / "land_5m.tif", work / "land_5m_ft.tif"
    gpkg, lines = work / "land_contours.gpkg", work / "land_contours.geojsonl"
    _run(
        "gdalwarp",
        "-q",
        "-overwrite",
        "-multi",
        "-tr",
        5,
        5,
        "-r",
        "average",
        "-co",
        "COMPRESS=DEFLATE",
        "-co",
        "TILED=YES",
        "-co",
        "BIGTIFF=IF_SAFER",
        dem,
        avg,
    )
    to_utm = Transformer.from_crs("EPSG:4326", CRS, always_xy=True).transform
    _smooth_feet(avg, make_valid(transform(to_utm, area)), ft)
    for f in (gpkg, lines):
        f.unlink(missing_ok=True)
    i = c["interval_ft"]
    _run("gdal_contour", "-q", "-i", i, "-a", "ft", "-f", "GPKG", ft, gpkg)
    _run("ogr2ogr", "-f", "GeoJSONSeq", "-t_srs", "EPSG:4326", "-where", f"ft >= {i}",
         "-lco", "COORDINATE_PRECISION=6", lines, gpkg)  # fmt: skip
    _run("tippecanoe", "-q", "-f", "-P", "-o", dest, "-l", "contours", f"-Z{c['min_zoom']}",
         f"-z{c['max_zoom']}", "-y", "ft", "--drop-smallest-as-needed", lines)  # fmt: skip
    for f in (avg, ft, gpkg, lines):
        f.unlink()


def fetch_places(url: str, raw: Path, region: str, area) -> Path:
    key = digest(list(area.bounds))[:12]
    f = raw / f"places_{region}_{key}.json"
    if f.exists():
        return f
    w, s, e, n = area.bounds
    q = f"""[out:json][timeout:300][bbox:{s},{w},{n},{e}];(
      nwr[man_made~"^(tower|mast|water_tower|lighthouse|storage_tank|communications_tower|radar)$"];
      nwr[natural~"^(beach|peak|cape)$"]; nwr[amenity=parking]; nwr[leisure=slipway];
    );out tags center;"""
    for k in range(5):
        r = httpx.post(
            url, data={"data": q}, timeout=400, headers={"User-Agent": USER_AGENT}
        )
        if r.status_code == 200:
            f.write_text(json.dumps(r.json()))
            return f
        time.sleep(10 * (k + 1))
    raise RuntimeError(f"Overpass: {r.status_code}")


def place(tags: dict) -> dict | None:
    """An OSM element's properties for the app; None for parking the public can't use."""
    mm = tags.get("man_made")
    if mm == "lighthouse":
        kind = "lighthouse"
    elif mm in ("storage_tank", "water_tower"):
        kind = "tank"
    elif mm:
        kind = "tower"
    elif tags.get("leisure") == "slipway":
        kind = "ramp"
    elif tags.get("amenity") == "parking":
        if tags.get("access") in ("private", "customers", "no", "permit"):
            return None
        kind = "parking"
    else:
        kind = tags["natural"]
    p: dict = {"kind": kind}
    if tags.get("name"):
        p["name"] = tags["name"]
    if kind == "peak" and tags.get("ele"):
        try:
            p["ft"] = round(float(tags["ele"].split()[0]) / FT)
        except ValueError:
            pass
    return p


def places(elements: list[dict], area=None) -> dict:
    """GeoJSON of the ones the app shows, within `area` (lon/lat) if given."""
    inside = prep(area) if area is not None else None
    feats = []
    for e in elements:
        p, c = place(e["tags"]), e.get("center", e)
        if p and (inside is None or inside.contains(Point(c["lon"], c["lat"]))):
            at = [round(c["lon"], 6), round(c["lat"], 6)]
            feats.append(
                {
                    "type": "Feature",
                    "properties": p,
                    "geometry": {"type": "Point", "coordinates": at},
                }
            )
    return {"type": "FeatureCollection", "features": feats}


def region_land(out: Path):
    f = out / "land.geojson"
    if not f.exists():
        raise SystemExit(f"no {f}: build the region's bathymetry first")
    return make_valid(shape(json.loads(f.read_text())["geometry"]))


def land_area(out: Path, sea_area, inland_km: float):
    """The region's land within `inland_km` of its sea (lon/lat): `norcal`'s land polygon reaches as far as its bbox."""
    return near_sea(sea_area, region_land(out), inland_km)


def strip(out: Path, sea_area, inland_km: float):
    """Everything within `inland_km` of the region's sea, water too, in EPSG:3857: where the land tiles are drawn."""
    return tiles.to_mercator(around_sea(sea_area, region_land(out), inland_km))


def build_topo(cfg: dict, region: str, sea_area, d: dict[str, Path]) -> None:
    lcfg, raw, out = cfg["landmap"], d["raw"] / "landmap", d["out"]
    raw.mkdir(parents=True, exist_ok=True)
    area = land_area(out, sea_area, lcfg["inland_km"])
    reach = strip(out, sea_area, lcfg["inland_km"])
    src = fetch_places(cfg["land"]["overpass_url"], raw, region, area)
    shown = area.buffer(0.003)  # beaches and lighthouses may lie just outside the land
    fc = places(json.loads(src.read_text())["elements"], shown)
    (out / "land-places.geojson").write_text(json.dumps(fc, separators=(",", ":")))
    dem = fetch_dem(lcfg, raw, region, area)
    with ThreadPoolExecutor(1) as ex:  # the contours are mostly GDAL's own processes
        job = ex.submit(
            contours, lcfg, dem["2m"], area, d["work"], out / "land-contours.pmtiles"
        )
        relief(lcfg, dem, cfg["derive"]["hillshade"]["azimuth"], area, reach, out, cfg["tiles"]["workers"])  # fmt: skip
        job.result()
    log.info("land topo: %d places → %s", len(fc["features"]), out)


def photo_items(pcfg: dict, raw: Path, region: str, area) -> list[dict]:
    """The year's NAIP files that meet the land: url and date, oldest first. Cached."""
    key = digest([pcfg["stac_url"], pcfg["year"], list(area.bounds)])[:12]
    f = raw / f"naip_{region}_{key}.json"
    if not f.exists():
        y = pcfg["year"]
        body = {
            "collections": ["naip"],
            "bbox": area.bounds,
            "datetime": f"{y}-01-01T00:00:00Z/{y}-12-31T23:59:59Z",
            "limit": 1000,
        }
        hits = []
        while body:
            r = httpx.post(f"{pcfg['stac_url']}/search", json=body, timeout=120)
            r.raise_for_status()
            got = r.json()
            hits += [i for i in got["features"] if shape(i["geometry"]).intersects(area)]  # fmt: skip
            more = [k for k in got.get("links", []) if k["rel"] == "next"]
            body = {**body, **more[0]["body"]} if more else None
        missing = area.difference(unary_union([shape(i["geometry"]) for i in hits]))
        if missing.area > 1e-6 * area.area:
            log.warning("NAIP %s misses %.2f%% of the land", y, 100 * missing.area / area.area)  # fmt: skip
        items = [
            {
                "url": i["assets"]["image"]["href"],
                "date": i["properties"]["datetime"][:10],
            }
            for i in hits
        ]
        items.sort(key=lambda i: (i["date"], i["url"]))
        f.write_text(json.dumps(items, indent=1))
    return json.loads(f.read_text())


def _write_rgb(dst: Path, a: np.ndarray, tr, crs) -> None:
    prof = {
        "driver": "GTiff",
        "height": a.shape[1],
        "width": a.shape[2],
        "count": 3,
        "dtype": "uint8",
        "crs": crs,
        "transform": tr,
        "tiled": True,
        "blockxsize": 512,
        "blockysize": 512,
        "compress": "jpeg",
        "photometric": "ycbcr",
        "jpeg_quality": 93,
    }
    tmp = dst.with_suffix(".part")
    with rasterio.open(tmp, "w", **prof) as d:
        d.write(a)
    tmp.rename(dst)


class Token:
    """The photo server's access token (good for about an hour): asked for every 20 minutes, again when the
    server fails."""

    def __init__(self, url: str):
        self.url, self.value, self.at = url, "", -math.inf
        self.lock = threading.Lock()

    def __call__(self) -> str:
        with self.lock:
            if time.monotonic() - self.at < 1200:
                return self.value
            for k in range(8):
                try:
                    r = httpx.get(self.url, timeout=60)
                    r.raise_for_status()
                    self.value, self.at = r.json()["token"], time.monotonic()
                    return self.value
                except (httpx.HTTPError, ValueError, KeyError) as e:
                    log.warning("photo token: %r", e)
                    time.sleep(min(5 * 2**k, 120))
            raise RuntimeError(f"no photo token from {self.url}")


def fetch_photos(pcfg: dict, raw: Path, region: str, area, near) -> dict[str, Path]:
    """Every file at 1.2 m (its first overview); at 0.6 m only the part around `near`."""
    items = photo_items(pcfg, raw, region, area)
    coarse, fine = raw / "naip1m2", raw / "naip0m6"
    coarse.mkdir(exist_ok=True)
    fine.mkdir(exist_ok=True)
    to_utm = Transformer.from_crs("EPSG:4326", CRS, always_xy=True).transform
    near_utm = transform(to_utm, near)

    token = Token(pcfg["token_url"])

    def open_signed(url, **kw):
        return rasterio.open(f"/vsicurl/{url}?{token()}", **kw)

    def get(item):
        name = item["url"].split("/")[-1]
        dst = coarse / name
        if not dst.exists():
            with (
                rasterio.Env(**VSI_ENV),
                open_signed(item["url"], overview_level=0) as s,
            ):
                _write_rgb(dst, s.read([1, 2, 3]), s.transform, s.crs)
            log.info("photo %s", name)
        with rasterio.open(dst) as s:
            part = near_utm.intersection(box(*s.bounds))
        if part.is_empty:
            return dst, None
        tag = digest([round(v) for v in part.bounds])[:8]
        sharp = fine / f"{Path(name).stem}_{tag}.tif"
        if not sharp.exists():
            with rasterio.Env(**VSI_ENV), open_signed(item["url"]) as s:
                win = (
                    from_bounds(*part.bounds, s.transform)
                    .round_offsets()
                    .round_lengths()
                )
                win = win.intersection(Window(0, 0, s.width, s.height))
                a = s.read([1, 2, 3], window=win)
                _write_rgb(sharp, a, s.window_transform(win), s.crs)
            log.info("photo %s (0.6 m)", name)
        return dst, sharp

    with ThreadPoolExecutor(6) as ex:
        got = list(ex.map(get, items))
    out = {
        "1.2m": raw / f"naip1m2_{region}.vrt",
        "0.6m": raw / f"naip0m6_{region}.vrt",
        "8m": raw / f"naip8m_{region}.tif",
    }
    _run("gdalbuildvrt", "-q", "-overwrite", out["1.2m"], *(a for a, _ in got))
    _run("gdalbuildvrt", "-q", "-overwrite", out["0.6m"], *(b for _, b in got if b))
    _run("gdalwarp", "-q", "-overwrite", "-multi", "-tr", 8, 8, "-r", "average",
         "-co", "COMPRESS=DEFLATE", out["1.2m"], out["8m"])  # fmt: skip
    return out


def around_sea(sea_area, land, km: float):
    """Everything within `km` of the region's sea (lon/lat)."""
    there = Transformer.from_crs("EPSG:4326", CRS, always_xy=True).transform
    back = Transformer.from_crs(CRS, "EPSG:4326", always_xy=True).transform
    a, b = transform(there, sea_area), transform(there, land)
    return transform(back, a.difference(b).simplify(20).buffer(1000 * km))


def near_sea(sea_area, land, km: float):
    """The land within `km` of the region's sea (lon/lat)."""
    return around_sea(sea_area, land, km).intersection(land)


def drying_tiles(out: Path, dry_above_m: float, sub: int = 4):
    """Boxes (lon/lat) of the parts (1/`sub` of a tile each way) of the depth tiles (`bathy-dem.pmtiles`,
    one zoom) with ground between MLLW and `dry_above_m`: the drying strip, where the app shows the photo
    through the bathymetry. Land is capped at `dry_above_m` in those tiles, so it doesn't count."""
    import io

    from PIL import Image
    from pmtiles.reader import MmapSource, Reader, all_tiles

    boxes = []
    with open(out / "bathy-dem.pmtiles", "rb") as f:
        src = MmapSource(f)
        fine = Reader(src).header()["max_zoom"]  # all shallow water is there (ADR-063)
        for (z, x, y), data in all_tiles(src):
            if z < fine:
                continue
            a = np.asarray(Image.open(io.BytesIO(data)).convert("RGBA")).astype("int32")
            e = a[..., 0] * 256 + a[..., 1] + a[..., 2] / 256 - 32768
            dry = (e > 0) & (e < dry_above_m - 0.05) & (a[..., 3] > 0)
            n = dry.shape[0] // sub
            for j, i in zip(
                *np.nonzero(dry.reshape(sub, n, sub, n).any((1, 3))), strict=True
            ):
                boxes.append(
                    tile_box(
                        z + int(math.log2(sub)), x * sub + int(i), y * sub + int(j)
                    )
                )
    return unary_union(boxes)


@dataclass(frozen=True)
class Photo:
    """`render` for tiles.write_pyramid, like `Relief`."""

    src: dict[str, Path]
    reach: object

    def __call__(self, z: int, tr, shp, px: float) -> np.ndarray:
        path = self.src["8m" if z <= 13 else "1.2m" if z <= 16 else "0.6m"]
        how = Resampling.average if z <= 17 else Resampling.bilinear
        with (
            rasterio.open(path) as s,
            WarpedVRT(s, crs="EPSG:3857", transform=tr, width=shp[1], height=shp[0],
                      resampling=how) as v,
        ):  # fmt: skip
            return cut(np.moveaxis(v.read(), 0, -1), self.reach, tr)


def photos(pcfg: dict, src: dict, area, near, reach, out: Path, workers: int) -> None:
    draw = Photo(src, reach)
    meta = {"name": "FishTopo land photos", "attribution": pcfg["attribution"]}
    z0, z1, z2 = pcfg["min_zoom"], pcfg["max_zoom"], pcfg["fine_max_zoom"]
    tiles.write_pyramid(out / "land-photo.pmtiles", area.bounds, range(z0, z1 + 1), 256, draw, "webp",
                        pcfg["quality"], meta, method=4, margin_px=0, want=touching(area), workers=workers)  # fmt: skip
    first = touching(near)

    def want(
        z, x, y
    ):  # whole tiles of the first fine zoom, so its children are never missing
        k = z - z1 - 1
        return first(z1 + 1, x >> k, y >> k)

    tiles.write_pyramid(out / "land-photo-fine.pmtiles", near.bounds, range(z1 + 1, z2 + 1), 256, draw, "webp",
                        pcfg["quality"], meta, method=4, margin_px=0, want=want, workers=workers)  # fmt: skip


def build_photo(cfg: dict, region: str, sea_area, d: dict[str, Path]) -> None:
    pcfg, raw, out = cfg["landmap"]["photo"], d["raw"] / "landmap", d["out"]
    raw.mkdir(parents=True, exist_ok=True)
    area = land_area(out, sea_area, cfg["landmap"]["inland_km"])
    reach = strip(out, sea_area, cfg["landmap"]["inland_km"])
    near = near_sea(sea_area, area, pcfg["fine_within_km"])
    # Also over the drying strip, which reaches past the tiles that touch land (Pillar Point's reef).
    dry = drying_tiles(out, cfg["land"]["dry_above_m"])
    area, near = area.union(dry), near.union(dry)
    log.info(
        "land photos: with the drying strip, %d parts",
        len(getattr(near, "geoms", [near])),
    )
    # A fine tile on the edge of `near` reaches up to ~350 m past it.
    src = fetch_photos(pcfg, raw, region, area, near.buffer(0.005))
    photos(pcfg, src, area, near, reach, out, cfg["tiles"]["workers"])


def _run(*cmd) -> None:
    subprocess.run([str(c) for c in cmd], check=True)
