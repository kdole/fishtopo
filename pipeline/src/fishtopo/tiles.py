"""Raster tile pyramids rendered per zoom → PMTiles (ADR-002, ADR-008)."""

from __future__ import annotations

import io
import json
import logging
import math
import tempfile
from collections import Counter
from collections.abc import Callable, Iterator
from dataclasses import dataclass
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

from . import pool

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


def to_mercator(poly_lonlat, densify: bool = False):
    """A lon/lat polygon in EPSG:3857; `densify` for long straight edges (a region polygon)."""
    from shapely import segmentize

    t = Transformer.from_crs("EPSG:4326", "EPSG:3857", always_xy=True)
    if densify:
        poly_lonlat = segmentize(poly_lonlat, 0.002)
    return ops.transform(t.transform, poly_lonlat)


def coverage(poly_merc, transform, shape, supersample: int = 4) -> np.ndarray:
    """Share of each pixel inside the polygon (EPSG:3857), rasterized at `supersample`×."""
    from shapely import box, prepare

    prepare(poly_merc)
    x0, y1 = transform * (-1, -1)
    x1, y0 = transform * (shape[1] + 1, shape[0] + 1)
    window = box(x0, y0, x1, y1)
    if not poly_merc.intersects(window):
        return np.zeros(shape)
    if poly_merc.contains(window):
        return np.ones(shape)
    ss = supersample
    return (
        rasterize(
            [(poly_merc, 1)],
            out_shape=(shape[0] * ss, shape[1] * ss),
            transform=transform * Affine.scale(1 / ss),
            fill=0,
            dtype="uint8",
        )
        .reshape(shape[0], ss, shape[1], ss)
        .mean(axis=(1, 3))
    )


def water_alpha(land_merc, transform, shape) -> np.ndarray:
    """Anti-aliased water coverage 0..255 (`land_merc`: land polygon in EPSG:3857)."""
    return ((1 - coverage(land_merc, transform, shape)) * 255).round().astype("uint8")


def inside_alpha(area_merc, alpha: np.ndarray, transform) -> np.ndarray:
    """`alpha` times the anti-aliased coverage of an area in EPSG:3857 (a region polygon, ADR-020)."""
    return (alpha * coverage(area_merc, transform, alpha.shape)).round().astype("uint8")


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


@dataclass(frozen=True)
class _TileBlock:
    """Tiles to render together: `keep` = (column, row) in the block, `x0`, `y0` its first tile."""

    z: int
    x0: int
    y0: int
    nx: int
    ny: int
    keep: tuple[tuple[int, int], ...]
    transform: Affine  # of the block's pixels, margin included
    pixel_m: float


@dataclass(frozen=True)
class _TileJob:
    render: Callable[[int, Affine, tuple, float], np.ndarray]
    size: int
    margin_px: int
    fmt: str
    quality: int
    method: int

    def __call__(self, b: _TileBlock) -> tuple[int, list[tuple[int, bytes]]]:
        size, m = self.size, self.margin_px
        h, w = b.ny * size, b.nx * size
        img = self.render(b.z, b.transform, (h + 2 * m, w + 2 * m), b.pixel_m)
        img = img[m : m + h, m : m + w]
        out = []
        for i, j in b.keep:
            t = img[j * size : (j + 1) * size, i * size : (i + 1) * size]
            if t.shape[2] == 4 and not t[..., 3].any():
                continue  # all transparent
            tid = zxy_to_tileid(b.z, b.x0 + i, b.y0 + j)
            out.append((tid, encode(t, self.fmt, self.quality, self.method)))
        return b.z, out


_job: _TileJob | _FractionJob | None = None  # this worker's


def _set_job(job: _TileJob | _FractionJob) -> None:
    global _job
    _job = job


def _run_job(b: _TileBlock):
    return _job(b)


def tile_blocks(
    bbox, z: int, size: int, block_tiles: int, want=None, margin_px: int = 0
) -> Iterator[_TileBlock]:
    """The zoom-z tiles over bbox that `want` picks, in blocks of `block_tiles`² tiles; blocks with
    none are left out."""
    tr, _, (x0, y0, nx, ny), px = zoom_grid(bbox, z, size)
    for bj in range(0, ny, block_tiles):
        for bi in range(0, nx, block_tiles):
            bnx, bny = min(block_tiles, nx - bi), min(block_tiles, ny - bj)
            keep = tuple(
                (i, j)
                for i in range(bnx)
                for j in range(bny)
                if want is None or want(z, x0 + bi + i, y0 + bj + j)
            )
            if keep:
                btr = tr * Affine.translation(
                    bi * size - margin_px, bj * size - margin_px
                )
                yield _TileBlock(z, x0 + bi, y0 + bj, bnx, bny, keep, btr, px)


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
    workers: int = 1,
    max_block_m: float = math.inf,
) -> dict:
    """render(z, transform, shape, pixel_m) → (H,W,3|4) uint8 for a grid of whole tiles. Each zoom is
    rendered in blocks of `block_tiles`² tiles (memory stays flat as regions grow, ADR-020), each with a
    `margin_px` border that is cut off again, so neighbourhood operations (hillshade) have no seams.
    `want(z, x, y)`, if given, picks the tiles to write; blocks with none are not rendered.
    `max_block_m` (EPSG:3857 metres) makes the blocks of low zooms smaller, for a `render` that reads
    data much finer than the pixels. With `workers` > 1 the blocks are rendered and encoded in worker
    processes (`render` must be picklable); this process writes the file, the same either way."""
    blocks = []
    for z in zooms:
        fit = max_block_m / (2 * HALF / 2**z)
        nt = max(int(min(block_tiles, fit)), 1)
        blocks += tile_blocks(bbox, z, size, nt, want, margin_px)
    todo = Counter(b.z for b in blocks)
    count = {z: [0, 0] for z in zooms}
    where = {}  # tile id → (offset, length) in the spool: big tilesets don't fit in memory
    w, s, e, nn = bbox
    with tempfile.TemporaryFile(dir=out.parent) as spool:
        job = _TileJob(render, size, margin_px, fmt, quality, method)
        for z, got in pool.run(_run_job, blocks, workers, _set_job, (job,)):
            for tid, data in got:
                where[tid] = (spool.tell(), len(data))
                spool.write(data)
                count[z][0] += 1
                count[z][1] += len(data)
            todo[z] -= 1
            if not todo[z]:
                n, nbytes = count[z]
                log.info("%s z%d: %d tiles, %.1f KB", out.name, z, n, nbytes / 1024)
        with out.open("wb") as f:
            wr = Writer(f)
            for tid in sorted(where):
                off, length = where[tid]
                spool.seek(off)
                wr.write_tile(tid, spool.read(length))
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
    return {z: tuple(v) for z, v in count.items()}


@dataclass(frozen=True)
class _FractionJob:
    source: object
    test: Callable[[np.ndarray], np.ndarray]
    samples: int

    def __call__(self, b: _TileBlock) -> dict[tuple[int, int], float]:
        n = self.samples
        shp = (b.ny * n, b.nx * n)
        v = (
            self.source(b.transform, shp)
            if callable(self.source)
            else warp_to(self.source, b.transform, shp, Resampling.nearest)
        )
        hit = np.zeros(v.shape, bool)
        ok = ~np.isnan(v)
        hit[ok] = self.test(v[ok])
        f = hit.reshape(b.ny, n, b.nx, n).mean(axis=(1, 3))
        return {(b.x0 + i, b.y0 + j): float(f[j, i]) for i, j in b.keep}


def tile_fractions(
    source,
    bbox,
    z: int,
    test: Callable[[np.ndarray], np.ndarray],
    samples: int = 16,
    want: set[tuple[int, int]] | None = None,
    block_tiles: int = 16,
    workers: int = 1,
) -> dict[tuple[int, int], float]:
    """{(x, y): share of the tile where `test(values)` holds} for the zoom-z tiles over bbox, from a
    `samples`² sample per tile (NaN counts as false) of a raster (nearest neighbour) or of
    `source(transform, shape)` (EPSG:3857). Sampled in blocks of `block_tiles`² tiles, so memory
    stays flat as regions grow; with `want` (tiles {(x, y)}, e.g. those touching a region polygon)
    only blocks holding one are sampled, and only those tiles are returned. With `workers` > 1,
    `source` and `test` must be picklable."""
    pick = None if want is None else (lambda _, x, y: (x, y) in want)
    out = {}
    job = _FractionJob(source, test, samples)
    blocks = tile_blocks(bbox, z, samples, block_tiles, pick)
    for part in pool.run(_run_job, blocks, workers, _set_job, (job,)):
        out |= part
    return out


def tiles_touching(area_lonlat, bbox, z: int) -> set[tuple[int, int]]:
    """{(x, y)} of the zoom-z tiles over bbox that the lon/lat geometry touches (a region polygon,
    ADR-020: tiles outside it would be empty, so they aren't rendered)."""
    tr, shape, (x0, y0, _, _), _ = zoom_grid(bbox, z, 1)
    hit = rasterize(
        [(to_mercator(area_lonlat, densify=True), 1)],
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
