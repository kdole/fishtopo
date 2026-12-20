"""Land map comparison (PLAN Phase 7): test tiles for the app's `?land` switcher.

    uv run python notebooks/land_map.py fetch      # lidar, NAIP blocks, OSM places (a few GB, kept in data/raw/landmap)
    uv run python notebooks/land_map.py topo photo contours places   # → data/out/landmap/

Topo, contours, places: the published region. Topo is a hillshade + a light elevation tint, z8–16 from 2 m lidar,
plus z17 from 1 m in the test area (Pedro Point → Pillar Point). Photo: test area only, NAIP 2022 (0.6 m), z11–18.
Nothing is cut at the coast: the app clips to the region's land polygon. Not published, not part of `fishtopo build`.
"""

from __future__ import annotations

import json
import math
import subprocess
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import httpx
import numpy as np
import rasterio
from pyproj import Transformer
from rasterio.enums import Resampling
from rasterio.features import geometry_mask
from rasterio.windows import Window, from_bounds
from shapely.geometry import box, shape
from shapely.ops import transform
from shapely.prepared import prep

from fishtopo import render, tiles
from fishtopo.config import load_config

ROOT = Path(__file__).resolve().parents[1]
BBOX = (-122.535, 37.485, -122.455, 37.610)  # the test area (W S E N), not a region
RAW = ROOT / "data/raw/landmap"
OUT = ROOT / "data/out/landmap"
DEM_URL = (
    "/vsicurl/https://prd-tnm.s3.amazonaws.com/StagedProducts/Elevation/1m/Projects/"
    "CA_CaliforniaGaps_B23/TIFF/USGS_1M_10_x54y{y}_CA_CaliforniaGaps_B23.tif"
)
NAIP_URL = "https://imagery.nationalmap.gov/arcgis/rest/services/USGSNAIPPlus/ImageServer/exportImage"
TNM = "https://tnmaccess.nationalmap.gov/api/v1/products"
PROJECTS = (  # 3DEP projects, best (newest) first; the rest follow in any order
    "CA_CaliforniaGaps_B23",
    "CA_SanFrancisco_B23",
    "CA_AlamedaCounty_2021_B21",
    "CA_SantaCruzCounty_2020_A20",
    "CA_SantaClaraCounty_2020_A20",
)
OVERPASS = "https://overpass-api.de/api/interpreter"
BLOCK = 8  # z18 tiles per side of a NAIP request (2048 px, ~1 km)


def region_land():
    """The published region's land polygon (OSM coast + dry ground, ADR-039)."""
    f = ROOT / "data/out/duxbury-pigeonpt/land.geojson"
    return shape(json.loads(f.read_text())["geometry"])


def land():
    return region_land().intersection(box(*BBOX))


def tile_box(z: int, x: int, y: int):
    n = 2**z

    def lat(v):
        return math.degrees(math.atan(math.sinh(math.pi * (1 - 2 * v / n))))

    return box(x / n * 360 - 180, lat(y + 1), (x + 1) / n * 360 - 180, lat(y))


def fetch_dem():
    """Windows of the 1 m tiles (cloud-optimised GeoTIFFs), so only the test area is downloaded."""
    t = Transformer.from_crs("EPSG:4326", "EPSG:26910", always_xy=True)
    w, s, e, n = t.transform_bounds(*BBOX)
    env = {
        "GDAL_DISABLE_READDIR_ON_OPEN": "EMPTY_DIR",
        "GDAL_HTTP_MULTIRANGE": "YES",
        "GDAL_HTTP_MERGE_CONSECUTIVE_RANGES": "YES",
        "GDAL_HTTP_MAX_RETRY": "4",
        "GDAL_HTTP_RETRY_DELAY": "2",
    }

    def one(y):
        dst = RAW / f"dem_y{y}.tif"
        if dst.exists():
            return
        with rasterio.Env(**env), rasterio.open(DEM_URL.format(y=y)) as src:
            win = from_bounds(w, s, e, n, src.transform).round_offsets().round_lengths()
            win = win.intersection(Window(0, 0, src.width, src.height))
            a = src.read(1, window=win, masked=True).filled(np.nan).astype("float32")
            prof = {"driver": "GTiff", "width": a.shape[1], "height": a.shape[0], "count": 1, "dtype": "float32",
                        "crs": "EPSG:26910", "transform": src.window_transform(win), "nodata": np.nan, "tiled": True,
                        "compress": "deflate", "predictor": 3}  # fmt: skip
            tmp = dst.with_suffix(".part")
            with rasterio.open(tmp, "w", **prof) as d:
                d.write(np.round(a, 2), 1)
            tmp.rename(dst)
        print("dem", y, a.shape, f"{np.isfinite(a).mean():.0%} covered", flush=True)

    with ThreadPoolExecutor(3) as ex:
        list(ex.map(one, (415, 416, 417)))
    subprocess.run(["gdalbuildvrt", "-q", "-overwrite", str(RAW / "dem.vrt"),
                    *map(str, sorted(RAW.glob("dem_y*.tif")))], check=True)  # fmt: skip


def fetch_region_dem():
    """The whole region at 2 m: the first overview of every 1 m tile that touches its land."""
    area = region_land()
    r = httpx.get(TNM, timeout=180, params={"datasets": "Digital Elevation Model (DEM) 1 meter",
                  "bbox": ",".join(map(str, area.bounds)), "max": 500})  # fmt: skip
    r.raise_for_status()
    urls = []
    for i in r.json()["items"]:
        b = i["boundingBox"]
        if area.intersects(box(b["minX"], b["minY"], b["maxX"], b["maxY"])):
            urls.append(i["downloadURL"])

    def rank(url):
        project = url.split("/Projects/")[1].split("/")[0]
        return PROJECTS.index(project) if project in PROJECTS else len(PROJECTS)

    urls.sort(key=lambda u: (-rank(u), u))  # the VRT draws later files on top
    dem = RAW / "dem2m"
    dem.mkdir(exist_ok=True)

    def one(url):
        dst = dem / url.split("/")[-1]
        if not dst.exists():
            env = {
                "GDAL_DISABLE_READDIR_ON_OPEN": "EMPTY_DIR",
                "GDAL_HTTP_MAX_RETRY": "6",
                "GDAL_HTTP_RETRY_DELAY": "3",
            }
            with (
                rasterio.Env(**env),
                rasterio.open("/vsicurl/" + url, overview_level=0) as src,
            ):
                a = src.read(1, masked=True).filled(np.nan).astype("float32")
                prof = {"driver": "GTiff", "width": src.width, "height": src.height, "count": 1, "dtype": "float32",
                        "crs": "EPSG:26910", "transform": src.transform, "nodata": np.nan, "tiled": True,
                        "compress": "deflate", "predictor": 3}  # fmt: skip
            tmp = dst.with_suffix(".part")
            with rasterio.open(tmp, "w", **prof) as d:
                d.write(np.round(a, 2), 1)
            tmp.rename(dst)
            print("dem2m", dst.name, flush=True)
        return str(dst)

    with ThreadPoolExecutor(6) as ex:
        files = list(ex.map(one, urls))
    subprocess.run(
        [
            "gdalbuildvrt",
            "-q",
            "-overwrite",
            "-tr",
            "2",
            "2",
            str(RAW / "dem2m.vrt"),
            *files,
        ],
        check=True,
    )
    subprocess.run(["gdalwarp", "-q", "-overwrite", "-multi", "-tr", "16", "16", "-r", "average", "-co", "COMPRESS=DEFLATE",
                    str(RAW / "dem2m.vrt"), str(RAW / "dem16m.tif")], check=True)  # fmt: skip


def fetch_naip():
    """z18 blocks touching land, as JPEG from the USGS image server (newest year on top)."""
    _, _, (x0, y0, nx, ny), _ = tiles.zoom_grid(BBOX, 18, 256)
    area = prep(land())
    jobs = []
    for by in range(y0 // BLOCK, (y0 + ny - 1) // BLOCK + 1):
        for bx in range(x0 // BLOCK, (x0 + nx - 1) // BLOCK + 1):
            z = 18 - int(math.log2(BLOCK))
            if area.intersects(tile_box(z, bx, by)):
                jobs.append((bx, by))
    (RAW / "naip").mkdir(parents=True, exist_ok=True)
    side = 2 * tiles.HALF / 2**18 * BLOCK
    client = httpx.Client(timeout=180)

    def one(j):
        bx, by = j
        f = RAW / "naip" / f"{bx}_{by}.jpg"
        if f.exists():
            return f.stat().st_size
        left, top = -tiles.HALF + bx * side, tiles.HALF - by * side
        params = {
            "bbox": f"{left},{top - side},{left + side},{top}", "bboxSR": 3857, "imageSR": 3857,
            "size": f"{BLOCK * 256},{BLOCK * 256}", "format": "jpg", "compressionQuality": 92, "f": "image",
            "interpolation": "RSP_BilinearInterpolation",
            "mosaicRule": json.dumps({"mosaicMethod": "esriMosaicAttribute", "sortField": "Year",
                                       "sortValue": "2050", "ascending": True})}  # fmt: skip
        for k in range(8):
            try:
                r = client.get(NAIP_URL, params=params)
                if r.status_code == 200 and r.headers["content-type"] == "image/jpeg":
                    f.write_bytes(r.content)
                    f.with_suffix(".jgw").write_text(
                        f"{side / BLOCK / 256}\n0\n0\n{-side / BLOCK / 256}\n"
                        f"{left + side / BLOCK / 512}\n{top - side / BLOCK / 512}\n"
                    )
                    return len(r.content)
            except httpx.HTTPError:
                pass
            time.sleep(5 * (k + 1))
        raise RuntimeError(f"NAIP block {j} failed")

    with ThreadPoolExecutor(3) as ex:  # the server drops requests beyond about this
        n = list(ex.map(one, jobs))
    print(f"naip: {len(jobs)} blocks, {sum(n) / 1e6:.0f} MB", flush=True)
    subprocess.run(["gdalbuildvrt", "-q", "-overwrite", "-a_srs", "EPSG:3857", str(RAW / "naip.vrt"),
                    *map(str, sorted((RAW / "naip").glob("*.jpg")))], check=True)  # fmt: skip


def fetch_places():
    f = RAW / "places_osm_region.json"
    if f.exists():
        return
    w, s, e, n = region_land().bounds
    q = f"""[out:json][timeout:120][bbox:{s},{w},{n},{e}];(
      nwr[man_made~"^(tower|mast|water_tower|lighthouse|storage_tank|communications_tower|radar)$"];
      nwr[natural~"^(beach|peak|cape)$"]; nwr[amenity=parking]; nwr[leisure=slipway];
    );out tags center;"""
    for k in range(5):
        r = httpx.post(
            OVERPASS,
            data={"data": q},
            timeout=200,
            headers={"User-Agent": "fishtopo-pipeline"},
        )
        if r.status_code == 200:
            f.write_text(json.dumps(r.json()))
            return
        time.sleep(10 * (k + 1))
    raise RuntimeError(f"Overpass: {r.status_code}")


def wanted(where):
    area = prep(where)
    return lambda z, x, y: area.intersects(tile_box(z, x, y))


def topo():
    """Land relief: cream → tan with height, shaded by the bathymetry's light (config `hillshade`).
    topo.pmtiles: the region to z16; topo-fine.pmtiles: z17 from the 1 m lidar, test area only."""
    az = load_config(ROOT / "config.yaml")["derive"]["hillshade"]["azimuth"]
    stops = np.array([0, 60, 200, 400, 600], float)
    tint = np.array([[238, 236, 222], [232, 228, 205], [222, 211, 180], [208, 192, 160], [214, 203, 182]], float)  # fmt: skip

    def draw(z, tr, shp, px):
        if z == 17:
            dem = tiles.warp_to(RAW / "dem.vrt", tr, shp, Resampling.bilinear)
            if np.isnan(dem).any():  # past the test area
                dem = np.where(
                    np.isnan(dem),
                    tiles.warp_to(RAW / "dem2m.vrt", tr, shp, Resampling.bilinear),
                    dem,
                )
        else:
            dem = tiles.warp_to(
                RAW / ("dem16m.tif" if z <= 13 else "dem2m.vrt"),
                tr,
                shp,
                Resampling.average,
            )
        dem = np.nan_to_num(dem, nan=0.0)
        cell = px * math.cos(math.radians(37.55))
        # Less exaggeration close in, where real slopes fill the screen.
        zf = float(np.interp(z, [11, 14, 17], [2.0, 1.5, 1.2]))
        hs = render.hillshade(dem, cell, zf, 45, az, slope_limit=(50, 72))
        f = np.clip(hs / math.sin(math.radians(45)), 0, 1.35)[..., None]
        rgb = np.stack([np.interp(dem, stops, tint[:, i]) for i in range(3)], -1)
        return np.clip(rgb * (0.45 + 0.55 * f), 0, 255).astype("uint8")

    area = region_land()
    for name, bbox, zooms, where in (
        ("topo", area.bounds, range(8, 17), area),
        ("topo-fine", BBOX, range(17, 18), land()),
    ):
        report(name, tiles.write_pyramid(OUT / f"{name}.pmtiles", bbox, zooms, 256, draw, "webp", 80,
                                         {"name": "FishTopo land relief (test)"}, method=4, want=wanted(where)))  # fmt: skip


def photo():
    with rasterio.open(RAW / "naip.vrt") as src:

        def draw(z, tr, shp, px):
            win = from_bounds(
                tr.c, tr.f + shp[0] * tr.e, tr.c + shp[1] * tr.a, tr.f, src.transform
            )
            a = src.read([1, 2, 3], window=win, out_shape=(3, *shp), boundless=True, fill_value=0,
                         resampling=Resampling.average if z < 18 else Resampling.nearest)  # fmt: skip
            return np.moveaxis(a, 0, -1)

        report("photo", tiles.write_pyramid(OUT / "photo.pmtiles", BBOX, range(11, 19), 256, draw, "webp", 75,
                                            {"name": "NAIP 2022 (test)"}, method=4, margin_px=0, want=wanted(land())))  # fmt: skip


def report(name, stats):
    """MB per km² of the tiles' own footprint, per zoom."""
    km2 = {
        z: (2 * tiles.HALF / 2**z * math.cos(math.radians(37.55)) / 1000) ** 2
        for z in stats
    }
    rows = {z: {"tiles": n, "mb": round(b / 1e6, 3), "km2": round(n * km2[z], 1),
                    "mb_per_km2": round(b / 1e6 / (n * km2[z]), 4)} for z, (n, b) in stats.items()}  # fmt: skip
    (OUT / f"{name}.stats.json").write_text(json.dumps(rows, indent=1))
    for z, r in rows.items():
        print(name, z, r, flush=True)


def contours():
    """40 ft contours (200 ft index) from the region's lidar averaged to 5 m, cut to the land polygon."""
    from scipy.ndimage import gaussian_filter

    tmp, ft, lines = (
        RAW / "contour.tif",
        RAW / "contour_ft.tif",
        RAW / "contours.geojsonl",
    )
    subprocess.run(["gdalwarp", "-q", "-overwrite", "-multi", "-tr", "5", "5", "-r", "average",
                    str(RAW / "dem2m.vrt"), str(tmp)], check=True)  # fmt: skip
    with rasterio.open(tmp) as s:
        z, prof = np.nan_to_num(s.read(1)), s.profile
    to_utm = Transformer.from_crs("EPSG:4326", "EPSG:26910", always_xy=True).transform
    sea = geometry_mask([transform(to_utm, region_land())], z.shape, prof["transform"])
    z = (gaussian_filter(z, 1.2) / 0.3048).astype("float32")
    z[sea] = np.nan  # ends the lines at the coast
    prof.update(driver="GTiff", nodata=np.nan)
    with rasterio.open(ft, "w", **prof) as d:
        d.write(z, 1)
    gpkg = RAW / "contours.gpkg"
    for f in (gpkg, lines):
        f.unlink(missing_ok=True)
    subprocess.run(
        [
            "gdal_contour",
            "-q",
            "-i",
            "40",
            "-a",
            "ft",
            "-f",
            "GPKG",
            str(ft),
            str(gpkg),
        ],
        check=True,
    )
    subprocess.run(["ogr2ogr", "-f", "GeoJSONSeq", "-t_srs", "EPSG:4326", "-where", "ft >= 40",
                    "-lco", "COORDINATE_PRECISION=6", str(lines), str(gpkg)], check=True)  # fmt: skip
    subprocess.run(["tippecanoe", "-q", "-f", "-P", "-o", str(OUT / "topo-contours.pmtiles"), "-l", "contours", "-Z12", "-z15",
                    "-y", "ft", "--drop-smallest-as-needed", str(lines)], check=True)  # fmt: skip
    print("contours", (OUT / "topo-contours.pmtiles").stat().st_size / 1e6, "MB")


def places():
    """Landmarks and launch features from OSM: peaks, towers, tanks, beaches, parking, boat ramps."""
    out = []
    for e in json.loads((RAW / "places_osm_region.json").read_text())["elements"]:
        t, c = e["tags"], e.get("center", e)
        mm = t.get("man_made")
        kind = ("lighthouse" if mm == "lighthouse" else "tank" if mm in ("storage_tank", "water_tower")
                else "tower" if mm else "ramp" if t.get("leisure") == "slipway"
                else "parking" if t.get("amenity") == "parking" else t.get("natural"))  # fmt: skip
        if kind == "parking" and t.get("access") in (
            "private",
            "customers",
            "no",
            "permit",
        ):
            continue
        p = {"kind": kind}
        if t.get("name"):
            p["name"] = t["name"]
        if kind == "peak" and t.get("ele"):
            try:
                p["ft"] = round(float(t["ele"].split()[0]) / 0.3048)
            except ValueError:
                pass
        out.append({"type": "Feature", "properties": p,
                    "geometry": {"type": "Point", "coordinates": [round(c["lon"], 6), round(c["lat"], 6)]}})  # fmt: skip
    (OUT / "places.geojson").write_text(
        json.dumps({"type": "FeatureCollection", "features": out})
    )
    print("places", len(out))


def fetch():
    RAW.mkdir(parents=True, exist_ok=True)
    with ThreadPoolExecutor(3) as ex:
        for f in [
            ex.submit(g)
            for g in (fetch_dem, fetch_region_dem, fetch_naip, fetch_places)
        ]:
            f.result()


if __name__ == "__main__":
    OUT.mkdir(parents=True, exist_ok=True)
    steps = {
        "fetch": fetch,
        "topo": topo,
        "photo": photo,
        "contours": contours,
        "places": places,
    }
    for a in sys.argv[1:] or sys.exit(__doc__):
        steps[a]()
