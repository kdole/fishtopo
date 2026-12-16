"""Depth contours in feet → GeoJSON (EPSG:4326) → tippecanoe → PMTiles."""

from __future__ import annotations

import json
import subprocess
from pathlib import Path

import numpy as np
import rasterio
from scipy.ndimage import gaussian_filter


def smoothed_feet_tif(dem: Path, out: Path, sigma_m: float) -> Path:
    with rasterio.open(dem) as d:
        z = d.read(1).astype("float64")
        prof = d.profile
        res = d.res[0]
    valid = ~np.isnan(z)
    # Normalized convolution so the coast edge isn't pulled toward 0 by NaN filling.
    num = gaussian_filter(np.where(valid, z, 0.0), sigma_m / res)
    den = gaussian_filter(valid.astype("float64"), sigma_m / res)
    zs = np.where(valid & (den > 0.2), num / np.maximum(den, 1e-9), np.nan)
    depth_ft = -zs / 0.3048
    # The DEM may be a VRT mosaic of blocks (ADR-027): write a plain GeoTIFF.
    prof = {
        "driver": "GTiff",
        "width": prof["width"],
        "height": prof["height"],
        "count": 1,
        "dtype": "float32",
        "crs": prof["crs"],
        "transform": prof["transform"],
        "nodata": -9999.0,
        "compress": "deflate",
        "tiled": True,
    }
    with rasterio.open(out, "w", **prof) as d:
        d.write(np.where(np.isnan(depth_ft), -9999.0, depth_ft).astype("float32"), 1)
    return out


def build(
    dem: Path, work: Path, out_pmtiles: Path, ccfg: dict, min_zoom: int, max_zoom: int
) -> Path:
    ft = smoothed_feet_tif(dem, work / "depth_ft_smooth.tif", ccfg["smooth_sigma_m"])
    raw = work / "contours_raw.geojson"
    raw.unlink(missing_ok=True)
    subprocess.run(
        [
            "gdal_contour",
            "-q",
            "-a",
            "depth_ft",
            "-i",
            str(ccfg["interval_ft"]),
            "-snodata",
            "-9999",
            "-f",
            "GeoJSON",
            str(ft),
            str(raw),
        ],
        check=True,
    )
    wgs = work / "contours.geojson"
    wgs.unlink(missing_ok=True)
    subprocess.run(
        [
            "ogr2ogr",
            "-q",
            "-t_srs",
            "EPSG:4326",
            "-lco",
            "COORDINATE_PRECISION=7",
            str(wgs),
            str(raw),
        ],
        check=True,
    )
    # Annotate major/index and per-feature min zoom (tippecanoe reads "tippecanoe": {"minzoom"}).
    g = json.loads(wgs.read_text())
    mz = ccfg["min_zoom"]
    feats = []
    for f in g["features"]:
        d = round(f["properties"]["depth_ft"])
        if d <= 0:
            continue  # MLLW line and above: the land mask/basemap shows the shore
        kind = (
            "index"
            if d % ccfg["index_ft"] == 0
            else "major"
            if d % ccfg["major_ft"] == 0
            else "minor"
        )
        f["properties"] = {"depth_ft": d, "kind": kind}
        f["tippecanoe"] = {"minzoom": mz[kind]}
        feats.append(f)
    g["features"] = feats
    wgs.write_text(json.dumps(g))
    out_pmtiles.unlink(missing_ok=True)
    subprocess.run(
        [
            "tippecanoe",
            "-q",
            "-o",
            str(out_pmtiles),
            "-l",
            "contours",
            "-Z",
            str(min_zoom),
            "-z",
            str(max_zoom),
            "--no-feature-limit",
            "--no-tile-size-limit",
            "--simplification=2",
            "--force",
            str(wgs),
        ],
        check=True,
    )
    return out_pmtiles
