"""The land map (ADR-050): shaded topo from 3DEP lidar and OSM, and NAIP aerial photos. Opt-in steps `land-topo`, `land-photo`.

Covers the region's land polygon (`land.geojson`, ADR-039) and isn't cut at the coast: the app clips it.
- `land-topo.pmtiles`: relief, cream → tan with height, from 2 m lidar; beaches sand-coloured (OSM sand,
  plus low flat ground between it and the water, which OSM often leaves out).
- `land-topo-fine.pmtiles`: one zoom more, from the 1 m lidar, only inside `fine_bbox`.
- `land-contours.pmtiles`: height contours in feet. `land-places.geojson`: landmarks and launch features.
- `land-photo.pmtiles`: photos; `land-photo-fine.pmtiles`: the sharpest zooms, only near the region's sea.
"""

from __future__ import annotations

import json
import logging
import math
import subprocess
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import httpx
import numpy as np
import rasterio
from pyproj import Transformer
from rasterio.enums import Resampling
from rasterio.features import geometry_mask
from rasterio.vrt import WarpedVRT
from rasterio.windows import Window, from_bounds
from scipy.ndimage import gaussian_filter
from shapely import clip_by_rect
from shapely.geometry import LineString, Polygon, box, shape
from shapely.ops import polygonize, transform, unary_union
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
SAND = np.array([247, 221, 131], float)  # the app's old sand fill (#f7dd83 at 75 %)
SAND_ALPHA = 0.75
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


def lidar_urls(lcfg: dict, raw: Path, region: str, area) -> list[str]:
    """3DEP 1 m tiles meeting the region's land, in drawing order; the list is cached per land extent."""
    key = digest([lcfg["tnm_url"], list(area.bounds)])[:12]
    f = raw / f"3dep_{region}_{key}.json"
    if not f.exists():
        r = httpx.get(
            lcfg["tnm_url"],
            params={
                "datasets": "Digital Elevation Model (DEM) 1 meter",
                "bbox": ",".join(map(str, area.bounds)),
                "max": 1000,
            },
            timeout=180,
        )
        r.raise_for_status()
        got = r.json()
        # Fewer items than `total` is normal: the server drops entries that have no file.
        if got["errors"] or got["total"] > 1000:
            raise RuntimeError(f"3DEP list: {got['total']} tiles, {got['errors']}")
        items = []
        for i in got["items"]:
            b = i["boundingBox"]
            if area.intersects(box(b["minX"], b["minY"], b["maxX"], b["maxY"])):
                items.append(i["downloadURL"])
        f.write_text(json.dumps(sorted(items), indent=1))
    return drawing_order(json.loads(f.read_text()), lcfg["dem_projects"])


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


def fetch_dem(lcfg: dict, raw: Path, region: str, area) -> dict[str, Path | None]:
    """Only what is needed of each cloud-optimised tile: its 2 m overview, and 1 m inside `fine_bbox`."""
    urls = lidar_urls(lcfg, raw, region, area)
    coarse, fine = raw / "dem2m", raw / "dem1m"
    coarse.mkdir(parents=True, exist_ok=True)
    fine.mkdir(exist_ok=True)

    def overview(url):
        dst = coarse / url.split("/")[-1]
        if not dst.exists():
            with (
                rasterio.Env(**VSI_ENV),
                rasterio.open("/vsicurl/" + url, overview_level=0) as s,
            ):
                a = s.read(1, masked=True).filled(np.nan).astype("float32")
                _write_dem(dst, a, s.transform)
            log.info("lidar %s", dst.name)
        return dst

    with ThreadPoolExecutor(6) as ex:
        files = list(ex.map(overview, urls))
    out = {
        "2m": raw / f"dem2m_{region}.vrt",
        "16m": raw / f"dem16m_{region}.tif",
        "1m": None,
    }
    _run("gdalbuildvrt", "-q", "-overwrite", "-tr", 2, 2, out["2m"], *files)
    _run("gdalwarp", "-q", "-overwrite", "-multi", "-tr", 16, 16, "-r", "average",
         "-co", "COMPRESS=DEFLATE", out["2m"], out["16m"])  # fmt: skip

    fb = lcfg.get("fine_bbox")
    if not fb or not area.intersects(box(*fb)):
        return out
    bounds = Transformer.from_crs("EPSG:4326", CRS, always_xy=True).transform_bounds(
        *fb
    )
    tag = digest(fb)[:8]

    def window(url):
        dst = fine / f"{tag}_{url.split('/')[-1]}"
        if dst.exists():
            return dst
        with rasterio.Env(**VSI_ENV), rasterio.open("/vsicurl/" + url) as s:
            b = s.bounds
            if not box(*b).intersects(box(*bounds)):
                return None
            win = from_bounds(*bounds, s.transform).round_offsets().round_lengths()
            win = win.intersection(Window(0, 0, s.width, s.height))
            a = s.read(1, window=win, masked=True).filled(np.nan).astype("float32")
            _write_dem(dst, a, s.window_transform(win))
        return dst

    with ThreadPoolExecutor(6) as ex:
        files = [f for f in ex.map(window, urls) if f]
    if files:
        out["1m"] = raw / f"dem1m_{region}.vrt"
        _run("gdalbuildvrt", "-q", "-overwrite", out["1m"], *files)
    return out


def shade(dem: np.ndarray, cell: float, zfactor: float, azimuth: float) -> np.ndarray:
    """RGB of land heights (m): the height tint, darkened and lit by one light at 45°."""
    hs = render.hillshade(dem, cell, zfactor, 45, azimuth, slope_limit=(50, 72))
    f = np.clip(hs / math.sin(math.radians(45)), 0, 1.35)[..., None]
    rgb = np.stack([np.interp(dem, TINT_M, TINT[:, i]) for i in range(3)], -1)
    return np.clip(rgb * (0.45 + 0.55 * f), 0, 255).astype("uint8")


def beach_mask(dem: np.ndarray, px: float, sand, zone, tr, shp, b: dict) -> np.ndarray:
    """0–1 sand cover of a block (EPSG:3857 grid): OSM sand, plus ground in `zone` (by the water and near
    OSM sand) that is low and flat enough to be beach. Rasterized at 2× and averaged: soft edges."""
    x0, y1 = tr * (0, 0)
    x1, y0 = tr * (shp[1], shp[0])
    rect = (x0, y0, x1, y1)
    tr2, shp2 = tr * tr.scale(0.5), (shp[0] * 2, shp[1] * 2)

    def cover(g):
        g = clip_by_rect(g, *rect)
        if g.is_empty:
            return np.zeros(shp, "float32")
        m = ~geometry_mask([g], shp2, tr2)
        return m.reshape(shp[0], 2, shp[1], 2).mean((1, 3), dtype="float32")

    out = cover(sand)
    near = cover(zone)
    if near.any():
        gy, gx = np.gradient(dem, px)
        slope = np.degrees(np.arctan(np.hypot(gx, gy)))
        low = np.clip((b["max_height_m"] - dem) / 1.0, 0, 1) * np.clip(
            (b["max_slope_deg"] - slope) / 4, 0, 1
        )
        out = np.maximum(out, near * gaussian_filter(low, 1.0))
    return out


def beach_zones(lcfg: dict, area, sand_ll):
    """(sand, zone) in EPSG:3857: OSM sand on our land, and the strip within `coast_m` of the coast and
    `near_sand_m` of that sand, where low flat ground counts as beach too."""
    b = lcfg["beach"]
    to_utm = Transformer.from_crs("EPSG:4326", CRS, always_xy=True).transform
    to_m = Transformer.from_crs(CRS, "EPSG:3857", always_xy=True).transform
    land = transform(to_utm, area)
    sand = transform(to_utm, sand_ll).intersection(land)
    strip = land.difference(land.buffer(-b["coast_m"]))
    zone = strip.intersection(sand.buffer(b["near_sand_m"]))
    return transform(to_m, sand), transform(to_m, zone)


def relief(lcfg: dict, dem: dict, azimuth: float, area, out: Path, beach=None) -> None:
    mid = math.cos(math.radians((area.bounds[1] + area.bounds[3]) / 2))
    bcfg = lcfg.get("beach")

    def draw(z, tr, shp, px):
        if z > lcfg["max_zoom"]:
            a = tiles.warp_to(dem["1m"], tr, shp, Resampling.bilinear)
            if np.isnan(a).any():  # past fine_bbox
                b = tiles.warp_to(dem["2m"], tr, shp, Resampling.bilinear)
                a = np.where(np.isnan(a), b, a)
        else:
            src = dem["16m"] if z <= 13 else dem["2m"]
            a = tiles.warp_to(src, tr, shp, Resampling.average)
        # Less exaggeration close in, where real slopes fill the screen.
        zf = float(np.interp(z, [11, 14, 17], [2.0, 1.5, 1.2]))
        a = np.nan_to_num(a, nan=0.0)
        rgb = shade(a, px * mid, zf, azimuth)
        if beach is not None and z >= bcfg["min_zoom"]:
            m = beach_mask(a, px * mid, *beach, tr, shp, bcfg)[..., None] * SAND_ALPHA
            if m.any():
                rgb = (rgb * (1 - m) + SAND * m).astype("uint8")
        return rgb

    def write(name, where, zooms):
        tiles.write_pyramid(out / name, where.bounds, zooms, 256, draw, "webp", 80,
                            {"name": "FishTopo land relief", "attribution": lcfg["attribution"]},
                            method=4, want=touching(where), margin_px=16)  # fmt: skip

    write("land-topo.pmtiles", area, range(lcfg["min_zoom"], lcfg["max_zoom"] + 1))
    fine = out / "land-topo-fine.pmtiles"
    if dem["1m"]:
        z = lcfg["max_zoom"] + 1
        write(fine.name, area.intersection(box(*lcfg["fine_bbox"])), range(z, z + 1))
    else:
        fine.unlink(missing_ok=True)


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
        dem,
        avg,
    )
    with rasterio.open(avg) as s:
        z, prof = np.nan_to_num(s.read(1)), s.profile
    to_utm = Transformer.from_crs("EPSG:4326", CRS, always_xy=True).transform
    sea = geometry_mask([transform(to_utm, area)], z.shape, prof["transform"])
    z = (gaussian_filter(z, 1.2) / FT).astype("float32")
    z[sea] = np.nan
    prof.update(driver="GTiff", nodata=np.nan)
    with rasterio.open(ft, "w", **prof) as d:
        d.write(z, 1)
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
    q = f"""[out:json][timeout:120][bbox:{s},{w},{n},{e}];(
      nwr[man_made~"^(tower|mast|water_tower|lighthouse|storage_tank|communications_tower|radar)$"];
      nwr[natural~"^(beach|peak|cape)$"]; nwr[amenity=parking]; nwr[leisure=slipway];
    );out tags center;"""
    for k in range(5):
        r = httpx.post(
            url, data={"data": q}, timeout=200, headers={"User-Agent": USER_AGENT}
        )
        if r.status_code == 200:
            f.write_text(json.dumps(r.json()))
            return f
        time.sleep(10 * (k + 1))
    raise RuntimeError(f"Overpass: {r.status_code}")


def fetch_sand(url: str, raw: Path, region: str, area) -> Path:
    """OSM beaches and sand as polygons (Overpass `out geom`), cached per region and bbox."""
    key = digest(list(area.bounds))[:12]
    f = raw / f"sand_{region}_{key}.json"
    if f.exists():
        return f
    w, s, e, n = area.bounds
    q = f"""[out:json][timeout:180][bbox:{s},{w},{n},{e}];
      (way[natural~"^(beach|sand)$"]; relation[natural~"^(beach|sand)$"];); out geom;"""
    for k in range(5):
        r = httpx.post(
            url, data={"data": q}, timeout=240, headers={"User-Agent": USER_AGENT}
        )
        if r.status_code == 200:
            f.write_text(json.dumps(r.json()))
            return f
        time.sleep(10 * (k + 1))
    raise RuntimeError(f"Overpass: {r.status_code}")


def sand_polygons(elements: list[dict]):
    """Union of the closed ways and multipolygon relations (outer minus inner rings), lon/lat."""

    def line(geom):
        return [(p["lon"], p["lat"]) for p in geom]

    polys = []
    for e in elements:
        if (
            e["type"] == "way"
            and len(e.get("geometry", [])) >= 4
            and e["geometry"][0] == e["geometry"][-1]
        ):
            polys.append(Polygon(line(e["geometry"])).buffer(0))
        elif e["type"] == "relation":
            rings = {"outer": [], "inner": []}
            for m in e.get("members", []):
                if m["type"] == "way" and m.get("geometry") and m.get("role") in rings:
                    rings[m["role"]].append(LineString(line(m["geometry"])))
            outer = (
                unary_union(list(polygonize(unary_union(rings["outer"]))))
                if rings["outer"]
                else None
            )
            if outer is not None and not outer.is_empty:
                inner = (
                    list(polygonize(unary_union(rings["inner"])))
                    if rings["inner"]
                    else []
                )
                polys.append(outer.difference(unary_union(inner)) if inner else outer)
    return unary_union(polys) if polys else Polygon()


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


def places(elements: list[dict]) -> dict:
    feats = []
    for e in elements:
        p, c = place(e["tags"]), e.get("center", e)
        if p:
            at = [round(c["lon"], 6), round(c["lat"], 6)]
            feats.append(
                {
                    "type": "Feature",
                    "properties": p,
                    "geometry": {"type": "Point", "coordinates": at},
                }
            )
    return {"type": "FeatureCollection", "features": feats}


def land_area(out: Path):
    f = out / "land.geojson"
    if not f.exists():
        raise SystemExit(f"no {f}: build the region's bathymetry first")
    return shape(json.loads(f.read_text())["geometry"])


def build_topo(cfg: dict, region: str, d: dict[str, Path]) -> None:
    lcfg, raw, out = cfg["landmap"], d["raw"] / "landmap", d["out"]
    raw.mkdir(parents=True, exist_ok=True)
    area = land_area(out)
    src = fetch_places(cfg["land"]["overpass_url"], raw, region, area)
    fc = places(json.loads(src.read_text())["elements"])
    (out / "land-places.geojson").write_text(json.dumps(fc, separators=(",", ":")))
    beach = None
    if "beach" in lcfg:
        sand = sand_polygons(
            json.loads(
                fetch_sand(cfg["land"]["overpass_url"], raw, region, area).read_text()
            )["elements"]
        )
        beach = beach_zones(lcfg, area, sand)
        log.info(
            "land topo: OSM sand %.2f km², beach zone %.2f km²",
            beach[0].area / 1e6,
            beach[1].area / 1e6,
        )
    dem = fetch_dem(lcfg, raw, region, area)
    with ThreadPoolExecutor(1) as ex:  # the contours are mostly GDAL's own processes
        job = ex.submit(
            contours, lcfg, dem["2m"], area, d["work"], out / "land-contours.pmtiles"
        )
        relief(lcfg, dem, cfg["derive"]["hillshade"]["azimuth"], area, out, beach)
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
        r = httpx.post(f"{pcfg['stac_url']}/search", json=body, timeout=120)
        r.raise_for_status()
        got = r.json()
        if any(link["rel"] == "next" for link in got.get("links", [])):
            raise RuntimeError("NAIP: more files than one page lists")
        hits = [i for i in got["features"] if shape(i["geometry"]).intersects(area)]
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


def fetch_photos(pcfg: dict, raw: Path, region: str, area, near) -> dict[str, Path]:
    """Every file at 1.2 m (its first overview); at 0.6 m only the part around `near`."""
    items = photo_items(pcfg, raw, region, area)
    coarse, fine = raw / "naip1m2", raw / "naip0m6"
    coarse.mkdir(exist_ok=True)
    fine.mkdir(exist_ok=True)
    to_utm = Transformer.from_crs("EPSG:4326", CRS, always_xy=True).transform
    near_utm = transform(to_utm, near)

    def open_signed(url, **kw):
        r = httpx.get(pcfg["token_url"], timeout=60)
        r.raise_for_status()
        return rasterio.open(f"/vsicurl/{url}?{r.json()['token']}", **kw)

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


def near_sea(sea_area, land, km: float):
    """The land within `km` of the region's sea (lon/lat)."""
    there = Transformer.from_crs("EPSG:4326", CRS, always_xy=True).transform
    back = Transformer.from_crs(CRS, "EPSG:4326", always_xy=True).transform
    a, b = transform(there, sea_area), transform(there, land)
    return transform(back, a.difference(b).simplify(20).buffer(1000 * km)).intersection(land)  # fmt: skip


def drying_tiles(out: Path, dry_above_m: float, sub: int = 4):
    """Boxes (lon/lat) of the parts (1/`sub` of a tile each way) of the depth tiles (`bathy-dem.pmtiles`,
    one zoom) with ground between MLLW and `dry_above_m`: the drying strip, where the app shows the photo
    through the bathymetry. Land is capped at `dry_above_m` in those tiles, so it doesn't count."""
    import io

    from PIL import Image
    from pmtiles.reader import MmapSource, all_tiles

    boxes = []
    with open(out / "bathy-dem.pmtiles", "rb") as f:
        for (z, x, y), data in all_tiles(MmapSource(f)):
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


def photos(pcfg: dict, src: dict, area, near, out: Path) -> None:
    def draw(z, tr, shp, px):
        path = src["8m"] if z <= 13 else src["1.2m"] if z <= 16 else src["0.6m"]
        how = Resampling.average if z <= 17 else Resampling.bilinear
        with (
            rasterio.open(path) as s,
            WarpedVRT(s, crs="EPSG:3857", transform=tr, width=shp[1], height=shp[0],
                      resampling=how) as v,
        ):  # fmt: skip
            return np.moveaxis(v.read(), 0, -1)

    meta = {"name": "FishTopo land photos", "attribution": pcfg["attribution"]}
    z0, z1, z2 = pcfg["min_zoom"], pcfg["max_zoom"], pcfg["fine_max_zoom"]
    tiles.write_pyramid(out / "land-photo.pmtiles", area.bounds, range(z0, z1 + 1), 256, draw, "webp",
                        pcfg["quality"], meta, method=4, margin_px=0, want=touching(area))  # fmt: skip
    first = touching(near)

    def want(
        z, x, y
    ):  # whole tiles of the first fine zoom, so its children are never missing
        k = z - z1 - 1
        return first(z1 + 1, x >> k, y >> k)

    tiles.write_pyramid(out / "land-photo-fine.pmtiles", near.bounds, range(z1 + 1, z2 + 1), 256, draw, "webp",
                        pcfg["quality"], meta, method=4, margin_px=0, want=want)  # fmt: skip


def build_photo(cfg: dict, region: str, sea_area, d: dict[str, Path]) -> None:
    pcfg, raw, out = cfg["landmap"]["photo"], d["raw"] / "landmap", d["out"]
    raw.mkdir(parents=True, exist_ok=True)
    area = land_area(out)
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
    photos(pcfg, src, area, near, out)


def _run(*cmd) -> None:
    subprocess.run([str(c) for c in cmd], check=True)
