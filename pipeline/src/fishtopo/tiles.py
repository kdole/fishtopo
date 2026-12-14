"""Raster tile pyramids rendered per zoom → PMTiles (ADR-002, ADR-008)."""

from __future__ import annotations

import io
import json
import logging
import math
from collections.abc import Callable
from pathlib import Path

import numpy as np
import rasterio
from affine import Affine
from PIL import Image
from pmtiles.tile import Compression, TileType, zxy_to_tileid
from pmtiles.writer import Writer
from pyproj import Transformer
from rasterio.enums import Resampling
from rasterio.features import rasterize
from rasterio.vrt import WarpedVRT
from shapely import ops

log = logging.getLogger(__name__)
HALF = 20037508.342789244  # Web Mercator half-extent


def tile_range(bbox, z: int):
    w, s, e, n = bbox

    def xy(lon, lat):
        n2 = 2**z
        x = (lon + 180) / 360 * n2
        y = (1 - math.asinh(math.tan(math.radians(lat))) / math.pi) / 2 * n2
        return math.floor(x), math.floor(y)

    x0, y0 = xy(w, n)
    x1, y1 = xy(e, s)
    return x0, y0, x1, y1


def zoom_grid(bbox, z: int, size: int):
    """Transform/shape covering whole tiles over bbox at zoom z (EPSG:3857)."""
    x0, y0, x1, y1 = tile_range(bbox, z)
    tile_m = 2 * HALF / 2**z
    px = tile_m / size
    left = -HALF + x0 * tile_m
    top = HALF - y0 * tile_m
    nx, ny = x1 - x0 + 1, y1 - y0 + 1
    return (
        Affine(px, 0, left, 0, -px, top),
        (ny * size, nx * size),
        (x0, y0, nx, ny),
        px,
    )


def warp_to(path: Path, transform, shape, resampling=Resampling.average) -> np.ndarray:
    with (
        rasterio.open(path) as src,
        WarpedVRT(
            src,
            crs="EPSG:3857",
            transform=transform,
            width=shape[1],
            height=shape[0],
            resampling=resampling,
            nodata=np.nan,
        ) as v,
    ):
        return v.read(1).astype("float64")


def water_alpha(land_lonlat, transform, shape, supersample: int = 4) -> np.ndarray:
    """Anti-aliased water coverage 0..255 (land polygon rasterized at 4× and averaged)."""
    t = Transformer.from_crs("EPSG:4326", "EPSG:3857", always_xy=True)
    poly = ops.transform(t.transform, land_lonlat)
    ss = supersample
    tr = transform * Affine.scale(1 / ss)
    land = rasterize(
        [(poly, 1)],
        out_shape=(shape[0] * ss, shape[1] * ss),
        transform=tr,
        fill=0,
        dtype="uint8",
    )
    cov = land.reshape(shape[0], ss, shape[1], ss).mean(axis=(1, 3))
    return ((1 - cov) * 255).round().astype("uint8")


def encode(img: np.ndarray, fmt: str, quality: int, method: int = 6) -> bytes:
    buf = io.BytesIO()
    mode = "RGBA" if img.shape[2] == 4 else "RGB"
    im = Image.fromarray(img, mode)
    if fmt == "webp":
        im.save(buf, "WEBP", quality=quality, method=method, exact=False)
    elif fmt == "webp-lossless":
        im.save(buf, "WEBP", lossless=True, method=6)
    else:
        im.save(buf, "PNG", optimize=True)
    return buf.getvalue()


def write_pyramid(
    out: Path,
    bbox,
    zooms: range,
    size: int,
    render: Callable[[int, Affine, tuple, float], np.ndarray],
    fmt: str,
    quality: int,
    metadata: dict,
    method: int = 6,
) -> dict:
    """render(z, transform, shape, pixel_m) → (H,W,3|4) uint8 for the zoom's whole-tile grid."""
    tiles = {}
    stats = {}
    for z in zooms:
        tr, shape, (x0, y0, nx, ny), px = zoom_grid(bbox, z, size)
        img = render(z, tr, shape, px)
        n = nbytes = 0
        for j in range(ny):
            for i in range(nx):
                t = img[j * size : (j + 1) * size, i * size : (i + 1) * size]
                if t.shape[2] == 4 and not t[..., 3].any():
                    continue  # all transparent
                data = encode(t, fmt, quality, method)
                tiles[zxy_to_tileid(z, x0 + i, y0 + j)] = data
                n += 1
                nbytes += len(data)
        stats[z] = (n, nbytes)
        log.info("%s z%d: %d tiles, %.1f KB", out.name, z, n, nbytes / 1024)
    w, s, e, nn = bbox
    with out.open("wb") as f:
        wr = Writer(f)
        for tid in sorted(tiles):
            wr.write_tile(tid, tiles[tid])
        wr.finalize(
            {
                "tile_type": TileType.PNG if fmt == "png" else TileType.WEBP,
                "tile_compression": Compression.NONE,
                "min_lon_e7": int(w * 1e7),
                "min_lat_e7": int(s * 1e7),
                "max_lon_e7": int(e * 1e7),
                "max_lat_e7": int(nn * 1e7),
                "center_zoom": zooms[len(zooms) // 2],
                "center_lon_e7": int((w + e) / 2 * 1e7),
                "center_lat_e7": int((s + nn) / 2 * 1e7),
            },
            metadata,
        )
    return stats


def write_stats(path: Path, stats: dict, area_km2: float):
    total = sum(b for _, b in stats.values())
    path.write_text(
        json.dumps(
            {
                "area_km2": round(area_km2, 2),
                "per_zoom": {
                    z: {"tiles": n, "kb": round(b / 1024, 1)}
                    for z, (n, b) in stats.items()
                },
                "total_mb": round(total / 2**20, 2),
                "mb_per_km2": round(total / 2**20 / area_km2, 3),
            },
            indent=1,
        )
    )
