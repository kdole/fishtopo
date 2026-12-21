"""USGS SF Bay 1 m elevation models (Fregoso and others 2021; data-sources.md, ADR-058): continuous
surfaces, interpolated between the survey swaths. Averaged onto `out_level` (2 m)."""

from __future__ import annotations

import logging
import subprocess
import zipfile
from pathlib import Path

import numpy as np
import rasterio
from rasterio.warp import transform_bounds
from shapely.geometry import box

from .http import download

log = logging.getLogger(__name__)
CRS = "EPSG:26910"
NODATA = -3.4028234663852886e38  # Esri's, which the overview file doesn't declare


def fetch(s: dict, raw: Path, area) -> list[Path]:
    """The models (config `files`: name → {url, or none for one that has to be downloaded in a
    browser}) that touch `area`; a missing one without a URL is skipped with a warning."""
    d = raw / "usgs_sfbay"
    d.mkdir(parents=True, exist_ok=True)
    res, off = s["out_level"]
    out = []
    for name, f in s["files"].items():
        src = d / name
        if not src.exists():
            if not f.get("url"):
                log.warning(
                    "%s: not there; download it in a browser (%s)", src, f["page"]
                )
                continue
            download(f["url"], src)
        steps = f.get("steps")
        dst = d / f"{Path(name).stem}.{res:g}m{'.smooth' if steps else ''}.tif"
        if not dst.exists():
            to_level(src, dst, res, off, f.get("georef"), steps)
        with rasterio.open(dst) as g:
            b = transform_bounds(g.crs, "EPSG:4326", *g.bounds)
        if box(*b).intersects(area):
            out.append(dst)
    return out


def to_level(
    src: Path,
    dst: Path,
    res: float,
    off: float,
    georef: list[float] | None = None,
    steps: list[float] | None = None,
) -> None:
    """`src` (a GeoTIFF, or a zip with one) averaged onto the lattice of edges at off + k·res.
    `georef`: west edge, north edge and cell size of a file without its own (an overview file).
    `steps`: cell size and any cell's west and north edge of coarser data stored as flat squares (`smooth_steps`)."""
    path = str(src)
    if src.suffix == ".zip":
        with zipfile.ZipFile(src) as z:
            tif = [n for n in z.namelist() if n.lower().endswith(".tif")]
        if len(tif) != 1:
            raise ValueError(f"{src}: expected one GeoTIFF, found {tif}")
        path = f"/vsizip/{src}/{tif[0]}"
    vrt = dst.with_suffix(".src.vrt")
    if georef:
        with rasterio.open(path) as f:
            w, h, nod = f.width, f.height, f.nodata
        x, y, c = georef
        subprocess.run(
            ["gdal_translate", "-q", "-of", "VRT", "-a_srs", CRS, "-a_ullr", str(x), str(y),
             str(x + w * c), str(y - h * c), *([] if nod is not None else ["-a_nodata", str(NODATA)]),
             path, str(vrt)],
            check=True,
        )  # fmt: skip
        path = str(vrt)
    with rasterio.open(path) as f:
        x0, y0, x1, y1 = transform_bounds(f.crs, CRS, *f.bounds)
    te = [(v - off) // res * res + off for v in (x0, y0)]
    te += [-((off - v) // res) * res + off for v in (x1, y1)]
    tmp = dst.with_suffix(".part.tif")
    subprocess.run(
        ["gdalwarp", "-q", "-overwrite", "-t_srs", CRS, "-tr", str(res), str(res), "-te",
         *map(str, te), "-r", "average", "-ot", "Float32", "-dstnodata", "nan", "-multi",
         "-wo", "NUM_THREADS=2", "-wm", "1024", "-co", "TILED=YES", "-co", "COMPRESS=DEFLATE",
         "-co", "PREDICTOR=3", "-co", "BIGTIFF=IF_SAFER", path, str(tmp)],
        check=True,
    )  # fmt: skip
    if steps:
        with rasterio.open(tmp, "r+") as f:
            f.write(smooth_steps(f.read(1), f.transform, *steps), 1)
    tmp.rename(dst)
    vrt.unlink(missing_ok=True)


def smooth_steps(
    z: np.ndarray, transform, cell: float, x: float, y: float
) -> np.ndarray:
    """The south bay model holds coarse data as flat squares of `cell` m with short ramps between them (edges at
    x + k·cell, y + k·cell): shaded, a waffle. Squares that are flat in the middle are replaced by a smooth surface
    (cubic B-spline) through the squares' heights, fading out over half a square into the finer data around them."""
    from scipy.ndimage import distance_transform_edt, map_coordinates

    res = transform.a
    h, w = z.shape
    # pixel centres in cells: whole numbers are the middles of the squares
    x0, y0 = x + cell * ((transform.c - x) // cell), y - cell * ((y - transform.f) // cell)  # fmt: skip
    u = (transform.c + (np.arange(w) + 0.5) * res - x0) / cell - 0.5
    v = (y0 - (transform.f - (np.arange(h) + 0.5) * res)) / cell - 0.5
    nx, ny = int(u[-1]) + 2, int(v[-1]) + 2
    k = int(0.3 * cell / res)  # the middle: ±0.3 of a square, clear of the ramps
    ci = np.searchsorted(v, np.arange(ny))[:, None] + np.arange(-k, k)
    cj = np.searchsorted(u, np.arange(nx))[:, None] + np.arange(-k, k)
    inside = ((ci >= 0) & (ci < h)).all(1)[:, None] & ((cj >= 0) & (cj < w)).all(1)
    lo, hi = np.full((ny, nx), np.nan), np.full((ny, nx), np.nan)
    for i in range(ny):
        mid = z[np.clip(ci[i], 0, h - 1)][:, np.clip(cj, 0, w - 1)]
        lo[i], hi[i] = mid.min(axis=(0, 2)), mid.max(axis=(0, 2))  # NaN if any is
    known = inside & np.isfinite(lo)
    flat = known & (hi - lo < 1e-3)
    if not flat.any():
        return z
    near = distance_transform_edt(~known, return_distances=False, return_indices=True)
    mean = ((lo + hi) / 2)[tuple(near)]
    out = z.copy()
    for i in range(0, h, 512):
        at = np.meshgrid(v[i : i + 512], u, indexing="ij")
        f = map_coordinates(flat.astype("float32"), at, order=1, mode="nearest")
        s = map_coordinates(mean, at, order=3, mode="nearest", prefilter=False)
        part = out[i : i + 512]
        part[:] = np.where(f > 0, (1 - f) * part + f * s, part)
    return out
