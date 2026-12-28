"""USGS DS 781 / CSMP map-area bathymetry (data-sources.md §CSMP)."""

from __future__ import annotations

import hashlib
import json
import subprocess
import zipfile
from pathlib import Path

import numpy as np
import rasterio
from rasterio.transform import Affine
from scipy.ndimage import binary_opening, convolve1d, label, uniform_filter

from .heave import remove_heave
from .http import download
from .regrid import restore


def fetch(src_cfg: dict, raw_dir: Path) -> list[Path]:
    """The source's files, finest first: the map-area grid, or with `upsampled` in its config its true
    2 m part and its smoothed coarse part (`split_upsampled`)."""
    d = raw_dir / "csmp"
    tif = d / src_cfg["tif"]
    if not tif.exists():
        z = download(src_cfg["url"], d / Path(src_cfg["url"]).name)
        with zipfile.ZipFile(z) as zf:
            root = d.resolve()
            for m in zf.infolist():  # refuse entries that would land outside d
                if not (d / m.filename).resolve().is_relative_to(root):
                    raise ValueError(f"unsafe path in zip: {m.filename}")
            zf.extractall(d / Path(src_cfg["tif"]).parts[0])
    if "georef" in src_cfg:
        tif = fix_georef(tif, src_cfg["georef"]["crs"], src_cfg["georef"]["origin"])
    if "resampled" in src_cfg:
        tif = restored(tif, src_cfg["resampled"])
    if "adjust" in src_cfg:
        tif = adjusted(tif, src_cfg["adjust"])
    if "heave" in src_cfg:
        tif = without_heave(tif, src_cfg["heave"])
    if "upsampled" in src_cfg:
        u = src_cfg["upsampled"]
        return list(split_upsampled(tif, u["cell_m"], tuple(u["out_level"])))
    return [tif]


def fix_georef(tif: Path, crs: str, origin: list[float]) -> Path:
    """A VRT beside `tif` that reads it with `crs` and its top-left corner at `origin` (x, y): for a
    grid published with the wrong georeferencing (CSMP San Gregorio, ADR-036). Rewritten only when
    its content changes, so the file's mtime (a block cache input) stays put."""
    vrt = tif.with_suffix(".georef.vrt")
    with rasterio.open(tif) as s:
        w, h, rx, ry = s.width, s.height, s.transform.a, -s.transform.e
    x0, y0 = origin
    tmp = vrt.with_suffix(".tmp.vrt")
    subprocess.run(
        ["gdal_translate", "-q", "-of", "VRT", "-a_srs", crs, "-a_ullr"]
        + [str(v) for v in (x0, y0, x0 + w * rx, y0 - h * ry)]
        + [str(tif), str(tmp)],
        check=True,
    )
    if vrt.exists() and vrt.read_bytes() == tmp.read_bytes():
        tmp.unlink()
    else:
        tmp.replace(vrt)
    return vrt


def derived(src: Path, tag: str, how: dict, make) -> Path:
    """`make(z, src's profile)` -> (grid, transform), written once beside `src`, NaN outside the data
    (the hash of file size and settings `how` is in the name)."""
    h = hashlib.sha256(json.dumps([src.stat().st_size, how], sort_keys=True).encode())
    dst = src.with_name(f"{src.name.removesuffix('.tif').removesuffix('.georef.vrt')}.{tag}-{h.hexdigest()[:8]}.tif")  # fmt: skip
    if dst.exists():
        return dst
    with rasterio.open(src) as s:
        z = s.read(1, masked=True).astype("float32").filled(np.nan)
        crs, tr = s.crs, s.transform
    z[z < -1e30] = np.nan
    z, tr = make(z, tr)
    tmp = dst.with_suffix(".part")
    with rasterio.open(
        tmp, "w", driver="GTiff", width=z.shape[1], height=z.shape[0], count=1, dtype="float32",
        crs=crs, transform=tr, nodata=np.nan, tiled=True, compress="deflate", predictor=3,
    ) as d:  # fmt: skip
        d.write(z, 1)
    tmp.replace(dst)
    return dst


def adjusted(src: Path, areas: list[dict]) -> Path:
    """`src` corrected inside lon/lat polygons (`area`) where it's known to be wrong: raised by `add_m`,
    or cut out where that isn't given."""
    from rasterio.features import geometry_mask
    from rasterio.warp import transform_geom

    with rasterio.open(src) as s:
        crs = s.crs

    def make(z, tr):
        for a in areas:
            ring = [*a["area"], a["area"][0]]
            g = {"type": "Polygon", "coordinates": [ring]}
            inside = ~geometry_mask([transform_geom("EPSG:4326", crs, g)], z.shape, tr)
            z[inside] += a.get("add_m", np.nan)
        return z, tr

    return derived(src, "adjusted", {"adjust": areas}, make)


def without_heave(src: Path, how: dict) -> Path:
    """`src` less the boat's heave (`remove_heave` with `how`)."""
    return derived(src, "heave", how, lambda z, tr: (remove_heave(z, **how), tr))


def restored(src: Path, how: dict) -> Path:
    """`src` as it was before it was resampled to another projection and back (`regrid.restore` with
    `how`), its cells on whole multiples of their size (moved by less than half a cell)."""

    def make(z, tr):
        res, at = tr.a, how["cells_at"]
        out = restore(z, (tr.c, tr.f), res, **how)
        x, y = (round(v / res) * res for v in (tr.c + res * at[0], tr.f - res * at[1]))
        return out, Affine(res, 0, x, 0, -res, y)

    return derived(src, "restored", how, make)


def repeat_share(z: np.ndarray, size: int) -> np.ndarray:
    """Share of each pixel's neighbourhood (`size` px square) whose right / lower neighbour holds
    exactly the same value: ~0.05 in a true survey grid, ~0.9 in a nearest-neighbour enlargement."""
    v = ~np.isnan(z)
    same = np.zeros(z.shape)
    n = np.zeros(z.shape)
    for ax in (0, 1):
        a, b = (z[1:], z[:-1]) if ax == 0 else (z[:, 1:], z[:, :-1])
        ok = v[1:] & v[:-1] if ax == 0 else v[:, 1:] & v[:, :-1]
        s = np.zeros(z.shape)
        k = np.zeros(z.shape)
        if ax == 0:
            s[1:], k[1:] = (a == b) & ok, ok
        else:
            s[:, 1:], k[:, 1:] = (a == b) & ok, ok
        same += s
        n += k
    return uniform_filter(same, size) / np.maximum(uniform_filter(n, size), 1e-9)


def box_kernel(width_px: float) -> np.ndarray:
    """1-D box `width_px` wide (fractional ends) centred on a pixel; sums to 1."""
    half = width_px / 2
    r = int(np.ceil(half - 0.5))
    k = np.ones(2 * r + 1)
    k[0] = k[-1] = half - (r - 0.5)
    return k / k.sum()


def smooth_cells(z: np.ndarray, cell_px: float) -> np.ndarray:
    """A nearest-neighbour enlargement of `cell_px`-pixel cells, box-filtered one cell wide in x and
    y: bilinear interpolation between the cell centres, wherever the cells' edges fall (so a mosaic of
    coarse grids on different lattices needs no lattice). NaN-aware; NaN stays NaN."""
    v = ~np.isnan(z)
    k = box_kernel(cell_px)
    num, den = np.where(v, z, 0.0), v.astype("float64")
    for ax in (0, 1):
        num = convolve1d(num, k, axis=ax, mode="constant")
        den = convolve1d(den, k, axis=ax, mode="constant")
    return np.where(v, num / np.maximum(den, 1e-9), np.nan)


def split_upsampled(
    src: Path,
    cell_m: float,
    out_level: tuple[float, float],
    threshold: float = 0.35,
    min_area_m2: float = 1e6,
) -> tuple[Path, Path]:
    """Split a grid that is partly a coarse grid (`cell_m` cells) enlarged by nearest neighbour
    (CSMP San Gregorio north of ~37.28° N, ADR-037) into two files beside it: its true-resolution part
    (enlarged areas NaN) and the enlarged part smoothed (`smooth_cells`) and averaged onto
    `out_level` (cell size, edge offset), so the merge takes it as data of that cell size, not 2 m.
    Enlarged areas smaller than `min_area_m2` are flat true-resolution seafloor (repeated values),
    left alone. Written once per source file and parameters (their hash is in the names)."""
    key = json.dumps(
        [str(src), src.stat().st_size, cell_m, list(out_level), threshold, min_area_m2]
    )
    h = hashlib.sha256(key.encode()).hexdigest()[:8]
    fine = src.with_name(f"{src.stem}.split-{h}.native.tif")
    coarse = src.with_name(f"{src.stem}.split-{h}.coarse.tif")
    if fine.exists() and coarse.exists():
        return fine, coarse
    with rasterio.open(src) as s:
        z = s.read(1).astype("float64")
        prof, tr, nod = s.profile, s.transform, s.nodata
    if nod is not None and not np.isnan(nod):
        z[z == nod] = np.nan
    z[z < -1e30] = np.nan
    res = tr.a
    cell_px = cell_m / res
    up = repeat_share(z, round(2 * cell_px) | 1) > threshold
    up = binary_opening(up, iterations=int(cell_px)) & ~np.isnan(z)
    lab, _ = label(up)
    big = np.bincount(lab.ravel()) * res * res >= min_area_m2
    big[0] = False
    up = big[lab]
    prof.update(driver="GTiff", dtype="float32", nodata=np.nan, compress="deflate",
                predictor=3, tiled=True, blockxsize=512, blockysize=512, count=1)  # fmt: skip
    prof.pop("blockysize", None) if prof["height"] < 512 else None
    tmp = fine.with_suffix(".tmp.tif")
    with rasterio.open(tmp, "w", **prof) as d:
        d.write(np.where(up, np.nan, z).astype("float32"), 1)
    tmp.replace(fine)
    # coarse part: smoothed, then averaged onto out_level's lattice (whole cells covering the data)
    sm = np.where(up, smooth_cells(z, cell_px), np.nan)
    L, off = out_level
    f = round(L / res)
    x0 = np.floor((tr.c - off) / L) * L + off
    y0 = np.ceil((tr.f - off) / L) * L + off
    px, py = round((tr.c - x0) / res), round((y0 - tr.f) / res)
    H = int(np.ceil((z.shape[0] + py) / f))
    W = int(np.ceil((z.shape[1] + px) / f))
    pad = np.full((H * f, W * f), np.nan)
    pad[py : py + z.shape[0], px : px + z.shape[1]] = sm
    blk = pad.reshape(H, f, W, f)
    cnt = (~np.isnan(blk)).sum((1, 3))
    with np.errstate(invalid="ignore"):
        avg = np.nansum(blk, (1, 3)) / cnt
    avg[cnt < f * f / 2] = np.nan  # cells mostly outside the enlarged area
    cp = dict(prof, width=W, height=H, transform=Affine(L, 0, x0, 0, -L, y0))
    cp.pop("blockxsize", None), cp.pop("blockysize", None)
    cp["tiled"] = False
    tmp = coarse.with_suffix(".tmp.tif")
    with rasterio.open(tmp, "w", **cp) as d:
        d.write(avg.astype("float32"), 1)
    tmp.replace(coarse)
    return fine, coarse
