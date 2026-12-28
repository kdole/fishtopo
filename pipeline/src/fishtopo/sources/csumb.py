"""Single survey grids published as Esri grids in a zip: CSUMB Seafloor Mapping Lab's (Big Sur, San Gregorio,
Point Cabrillo, Cordell Bank; the lab's server is gone, so from the Internet Archive) and USGS's open-file
reports (Rittenburg Bank, Farallon Escarpment, Tomales Bay). data-sources.md, ADR-064, ADR-090."""

from __future__ import annotations

import zipfile
from pathlib import Path

import numpy as np
import rasterio
from affine import Affine
from rasterio.fill import fillnodata
from rasterio.warp import Resampling, reproject
from scipy.ndimage import label

from .csmp import adjusted
from .heave import remove_heave
from .http import download

CRS = "EPSG:26910"


def fetch(s: dict, raw: Path) -> list[Path]:
    """The grids (config `grids`: name → {zip, grid}), each on the lattice of edges at k·res + `edge_m`
    (default 0)."""
    d = raw / s["dir"]
    out = []
    for name, g in s["grids"].items():
        dst = d / f"{name}.tif"
        if not dst.exists():
            src = download(f"{s['url']}/{g['zip']}", d / Path(g["zip"]).name)
            to_lattice(src, g["grid"], dst, g.get("edge_m", 0.0))
        if "adjust" in g:
            dst = adjusted(dst, g["adjust"])
        if m2 := g.get("fill_holes_m2"):
            full = d / f"{dst.stem}.filled-{m2:g}.tif"
            if not full.exists():
                with rasterio.open(dst) as f:
                    z, t = f.read(1), f.transform
                write(full, fill_holes(z, m2 / t.a**2), t)
            dst = full
        if h := g.get("heave"):
            flat = d / f"{dst.stem}.heave-{h['min_m']:g}-{h['per_depth']:g}.tif"
            if not flat.exists():
                with rasterio.open(dst) as f:
                    z, t = f.read(1), f.transform
                write(flat, remove_heave(z, **h), t)
            dst = flat
        out.append(dst)
    return out


def fill_holes(z: np.ndarray, max_cells: float) -> np.ndarray:
    """Holes of at most `max_cells` cells with data all around them, filled from the data around them.
    Trimming a survey's edge would otherwise widen each pinhole into a pit down to the source below (ADR-090)."""
    lab, _ = label(np.isnan(z))
    size = np.bincount(lab.ravel())
    small = size <= max_cells
    small[0] = False  # the data
    small[np.unique(np.r_[lab[0], lab[-1], lab[:, 0], lab[:, -1]])] = (
        False  # open to the outside
    )
    hole = small[lab]
    near = fillnodata(np.nan_to_num(z), mask=~np.isnan(z), max_search_distance=100)
    return np.where(hole, near, z).astype("float32")


def to_lattice(src: Path, grid: str, dst: Path, edge: float = 0.0) -> Path:
    """An Esri grid (`grid` in the zip `src`) as a GeoTIFF, moved by at most half a cell onto the
    lattice of edges at k·res + `edge` rather than resampled, which would blur it. Its WGS 84 / UTM 10N
    is read as NAD83, about 1 m apart: less than the surveys' own positioning is worth here.
    Cells that aren't whole metres (Point Cabrillo: 0.9995 m) would drift off by metres along the
    grid: those are resampled."""
    folder = dst.with_suffix(".src")
    with zipfile.ZipFile(src) as z:
        root = folder.resolve()
        for m in z.namelist():  # refuse entries that would land outside
            if not (folder / m).resolve().is_relative_to(root):
                raise ValueError(f"unsafe path in zip: {m}")
        z.extractall(folder)
    with rasterio.open(folder / grid) as f:
        z = f.read(1, masked=True).astype("float32").filled(np.nan)
        t = f.transform
    res = round(t.a)
    x, y = (round((v - edge) / res) * res + edge for v in (t.c, t.f))
    to = Affine(res, 0, x, 0, -res, y)
    if max(z.shape) * abs(t.a - res) < res / 4:
        return write(dst, z, to)
    h, w = (int(np.ceil(n * t.a / res)) + 1 for n in z.shape)
    out = np.full((h, w), np.nan, "float32")
    reproject(z, out, src_transform=t, src_crs=CRS, dst_transform=to, dst_crs=CRS,
              src_nodata=np.nan, dst_nodata=np.nan, resampling=Resampling.bilinear)  # fmt: skip
    return write(dst, out, to)


def write(dst: Path, z: np.ndarray, transform: Affine) -> Path:
    tmp = dst.with_suffix(".part")
    with rasterio.open(
        tmp, "w", driver="GTiff", width=z.shape[1], height=z.shape[0], count=1, dtype="float32",
        crs=CRS, transform=transform, nodata=np.nan, tiled=True, compress="deflate", predictor=3,
    ) as d:  # fmt: skip
        d.write(z.astype("float32"), 1)
    tmp.replace(dst)
    return dst
