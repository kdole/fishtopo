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


def ground_px(z: int, lat: float, size: int = 256) -> float:
    """Ground size (m) of a zoom-z pixel at latitude `lat`."""
    return 2 * HALF / 2**z / size * math.cos(math.radians(lat))


def data_zoom(cell_m, lat: float, size: int = 256):
    """First zoom whose pixels are no larger than `cell_m` on the ground (2 m cells ≈ z16 at 37.5° N;
    arrays work too)."""
    c = np.asarray(cell_m, dtype="float64")
    z0 = 2 * HALF / size * math.cos(math.radians(lat))
    with np.errstate(invalid="ignore", divide="ignore"):
        z = np.ceil(np.log2(z0 / c) - 1e-6)
    return z if z.ndim else float(z)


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


def inside_alpha(area_lonlat, alpha: np.ndarray, transform, supersample: int = 4):
    """`alpha` times the anti-aliased coverage of a lon/lat area (a region polygon, ADR-020)."""
    t = Transformer.from_crs("EPSG:4326", "EPSG:3857", always_xy=True)
    from shapely import segmentize

    poly = ops.transform(t.transform, segmentize(area_lonlat, 0.002))
    ss = supersample
    h, w = alpha.shape
    cov = (
        rasterize(
            [(poly, 1)],
            out_shape=(h * ss, w * ss),
            transform=transform * Affine.scale(1 / ss),
            fill=0,
            dtype="uint8",
        )
        .reshape(h, ss, w, ss)
        .mean(axis=(1, 3))
    )
    return (alpha * cov).round().astype("uint8")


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
    block_tiles: int = 8,
    margin_px: int = 8,
    want: Callable[[int, int, int], bool] | None = None,
) -> dict:
    """render(z, transform, shape, pixel_m) → (H,W,3|4) uint8 for a grid of whole tiles. Each zoom is
    rendered in blocks of `block_tiles`² tiles (memory stays flat as regions grow, ADR-020), each with a
    `margin_px` border that is cut off again, so neighbourhood operations (hillshade) have no seams.
    `want(z, x, y)`, if given, picks the tiles to write; blocks with none are not rendered."""
    tiles = {}
    stats = {}
    for z in zooms:
        tr, _, (x0, y0, nx, ny), px = zoom_grid(bbox, z, size)
        n = nbytes = 0
        m = margin_px
        for bj in range(0, ny, block_tiles):
            for bi in range(0, nx, block_tiles):
                bnx, bny = min(block_tiles, nx - bi), min(block_tiles, ny - bj)
                keep = {
                    (i, j)
                    for j in range(bny)
                    for i in range(bnx)
                    if want is None or want(z, x0 + bi + i, y0 + bj + j)
                }
                if not keep:
                    continue
                btr = tr * Affine.translation(bi * size - m, bj * size - m)
                img = render(z, btr, (bny * size + 2 * m, bnx * size + 2 * m), px)
                img = img[m : m + bny * size, m : m + bnx * size]
                for i, j in sorted(keep):
                    t = img[j * size : (j + 1) * size, i * size : (i + 1) * size]
                    if t.shape[2] == 4 and not t[..., 3].any():
                        continue  # all transparent
                    data = encode(t, fmt, quality, method)
                    tiles[zxy_to_tileid(z, x0 + bi + i, y0 + bj + j)] = data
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


def tile_fractions(
    source,
    bbox,
    z: int,
    test: Callable[[np.ndarray], np.ndarray],
    samples: int = 16,
    want: set[tuple[int, int]] | None = None,
    block_tiles: int = 64,
) -> dict[tuple[int, int], float]:
    """{(x, y): share of the tile where `test(values)` holds} for the zoom-z tiles over bbox, from a
    `samples`² sample per tile (NaN counts as false) of a raster (nearest neighbour) or of
    `source(transform, shape)` (EPSG:3857). Sampled in blocks of `block_tiles`² tiles, so memory
    stays flat as regions grow; with `want` (tiles {(x, y)}, e.g. those touching a region polygon)
    only blocks holding one are sampled, and only those tiles are returned."""
    tr, _, (x0, y0, nx, ny), _ = zoom_grid(bbox, z, samples)
    out = {}
    for bj in range(0, ny, block_tiles):
        for bi in range(0, nx, block_tiles):
            bnx, bny = min(block_tiles, nx - bi), min(block_tiles, ny - bj)
            keys = [
                (x0 + bi + i, y0 + bj + j)
                for j in range(bny)
                for i in range(bnx)
                if want is None or (x0 + bi + i, y0 + bj + j) in want
            ]
            if not keys:
                continue
            btr = tr * Affine.translation(bi * samples, bj * samples)
            shp = (bny * samples, bnx * samples)
            v = (
                source(btr, shp)
                if callable(source)
                else warp_to(source, btr, shp, Resampling.nearest)
            )
            hit = np.zeros(v.shape, bool)
            ok = ~np.isnan(v)
            hit[ok] = test(v[ok])
            f = hit.reshape(bny, samples, bnx, samples).mean(axis=(1, 3))
            for x, y in keys:
                out[(x, y)] = float(f[y - y0 - bj, x - x0 - bi])
    return out


def tiles_touching(area_lonlat, bbox, z: int) -> set[tuple[int, int]]:
    """{(x, y)} of the zoom-z tiles over bbox that the lon/lat geometry touches (a region polygon,
    ADR-020: tiles outside it would be empty, so they aren't rendered)."""
    from shapely import segmentize

    tr, shape, (x0, y0, _, _), _ = zoom_grid(bbox, z, 1)
    t = Transformer.from_crs("EPSG:4326", "EPSG:3857", always_xy=True)
    poly = ops.transform(t.transform, segmentize(area_lonlat, 0.002))
    hit = rasterize(
        [(poly, 1)],
        out_shape=shape,
        transform=tr,
        fill=0,
        all_touched=True,
        dtype="uint8",
    )
    return {(x0 + int(i), y0 + int(j)) for j, i in zip(*np.nonzero(hit))}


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
