"""USGS SF Bay 1 m elevation models (Fregoso and others 2021; data-sources.md, ADR-058): continuous
surfaces, interpolated between the survey swaths. Averaged onto `out_level` (2 m)."""

from __future__ import annotations

import logging
import subprocess
import zipfile
from pathlib import Path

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
        dst = d / f"{Path(name).stem}.{res:g}m.tif"
        if not dst.exists():
            to_level(src, dst, res, off, f.get("georef"))
        with rasterio.open(dst) as g:
            b = transform_bounds(g.crs, "EPSG:4326", *g.bounds)
        if box(*b).intersects(area):
            out.append(dst)
    return out


def to_level(
    src: Path, dst: Path, res: float, off: float, georef: list[float] | None = None
) -> None:
    """`src` (a GeoTIFF, or a zip with one) averaged onto the lattice of edges at off + k·res.
    `georef`: west edge, north edge and cell size of a file without its own (an overview file)."""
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
    tmp.rename(dst)
    vrt.unlink(missing_ok=True)
