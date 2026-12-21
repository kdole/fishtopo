"""GMRT, Lamont-Doherty's synthesis of ship multibeam (~50-100 m; data-sources.md, ADR-060): measured
seabed for deep water where BlueTopo only has chart soundings. Fetched by lon/lat squares of 1°,
masked to measured cells, each drawn once onto the coarsest level's UTM lattice by cubic spline
(bilinear leaves facets the hillshade shows), and cut to water deeper than `min_depth_m`."""

from __future__ import annotations

import math
from pathlib import Path

import numpy as np
import rasterio
from affine import Affine
from rasterio.enums import Resampling
from rasterio.vrt import WarpedVRT
from rasterio.warp import transform_bounds
from shapely import prepare
from shapely.geometry import box

from .http import download

CRS = "EPSG:26910"
PAD = 0.02  # degrees fetched past each square, so neighbours overlap


def squares(area) -> list[tuple[int, int]]:
    """South-west corners (lon, lat) of the 1° squares that meet `area` (lon/lat)."""
    w, s, e, n = area.bounds
    prepare(area)
    return [
        (x, y)
        for y in range(math.floor(s), math.ceil(n))
        for x in range(math.floor(w), math.ceil(e))
        if area.intersects(box(x, y, x + 1, y + 1))
    ]


def on_lattice(src: Path, dst: Path, res: float, off: float, min_depth: float) -> Path:
    with rasterio.open(src) as s:
        l, b, r, t = transform_bounds(s.crs, CRS, *s.bounds)
        x0 = math.floor((l - off) / res) * res + off
        y1 = math.ceil((t - off) / res) * res + off
        w, h = math.ceil((r - x0) / res), math.ceil((y1 - b) / res)
        tr = Affine(res, 0, x0, 0, -res, y1)
        with WarpedVRT(
            s,
            crs=CRS,
            transform=tr,
            width=w,
            height=h,
            resampling=Resampling.cubic_spline,
            src_nodata=np.nan,
            nodata=np.nan,
            dtype="float32",
        ) as v:
            z = v.read(1)
    with np.errstate(invalid="ignore"):
        z[~((z < -min_depth) & (z > -12000))] = np.nan
    tmp = dst.with_suffix(".part")
    with rasterio.open(
        tmp, "w", driver="GTiff", width=w, height=h, count=1, dtype="float32", crs=CRS,
        transform=tr, nodata=np.nan, tiled=True, compress="deflate", predictor=3,
    ) as d:  # fmt: skip
        d.write(z, 1)
    tmp.rename(dst)
    return dst


def fetch(s: dict, raw: Path, area) -> list[Path]:
    res, off = s["out_level"]
    out = []
    for x, y in squares(area):
        name = f"gmrt_{abs(x)}W_{y}N"
        q = (
            f"west={x - PAD}&east={x + 1 + PAD}&south={y - PAD}&north={y + 1 + PAD}"
            "&layer=topo-mask&format=geotiff&resolution=max"
        )
        src = download(f"{s['url']}?{q}", raw / "gmrt" / f"{name}.tif")
        dst = src.with_name(f"{name}.{res:g}m.d{s['min_depth_m']:g}.tif")
        out.append(
            dst if dst.exists() else on_lattice(src, dst, res, off, s["min_depth_m"])
        )
    return out
