"""CSUMB Seafloor Mapping Lab multibeam grids, 2 m: Big Sur 2005-06, San Gregorio (data-sources.md, ADR-064).
The lab's server is gone: the zips come from the Internet Archive."""

from __future__ import annotations

import zipfile
from pathlib import Path

import numpy as np
import rasterio
from affine import Affine

from .heave import remove_heave
from .http import download

CRS = "EPSG:26910"


def fetch(s: dict, raw: Path) -> list[Path]:
    """The grids (config `grids`: name → {zip, grid}), each on the lattice of edges at k·res."""
    d = raw / s["dir"]
    out = []
    for name, g in s["grids"].items():
        dst = d / f"{name}.tif"
        if not dst.exists():
            src = download(f"{s['url']}/{g['zip']}", d / Path(g["zip"]).name)
            to_lattice(src, g["grid"], dst)
        if h := g.get("heave"):
            flat = d / f"{name}.heave-{h['min_m']:g}-{h['per_depth']:g}.tif"
            if not flat.exists():
                with rasterio.open(dst) as f:
                    z, t = f.read(1), f.transform
                write(flat, remove_heave(z, **h), t)
            dst = flat
        out.append(dst)
    return out


def to_lattice(src: Path, grid: str, dst: Path) -> Path:
    """An Esri grid (folder `grid` in the zip `src`) as a GeoTIFF, moved by less than half a cell onto
    the lattice rather than resampled, which would blur it. Its WGS 84 / UTM 10N is read as NAD83,
    about 1 m apart: less than the surveys' own positioning is worth here."""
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
    res = t.a
    x, y = round(t.c / res) * res, round(t.f / res) * res
    return write(dst, z, Affine(res, 0, x, 0, -res, y))


def write(dst: Path, z: np.ndarray, transform: Affine) -> Path:
    tmp = dst.with_suffix(".part")
    with rasterio.open(
        tmp, "w", driver="GTiff", width=z.shape[1], height=z.shape[0], count=1, dtype="float32",
        crs=CRS, transform=transform, nodata=np.nan, tiled=True, compress="deflate", predictor=3,
    ) as d:  # fmt: skip
        d.write(z.astype("float32"), 1)
    tmp.replace(dst)
    return dst
