"""NOAA's merged topobathy grid of the California coast, 2009-2011 (data-sources.md, ADR-090): lidar and the
state's and CSUMB's sonar to 3 nm, 1 m, NAVD88. It repeats most surveys we have in better form, so it ranks
below them and only the `areas` where it holds something else are read: its tiles there are averaged
onto `out_level` (the sonar in it is 2 m or coarser), without anything above `max_elev_m`
(land, surf, the lidar's sea surface) and pieces smaller than `min_area_m2`."""

from __future__ import annotations

import hashlib
import json
import re
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import numpy as np
import rasterio
from affine import Affine
from rasterio.warp import transform_bounds
from scipy.ndimage import label
from shapely.geometry import box

from .csumb import write
from .http import download

CRS = "EPSG:26910"
_TILE = re.compile(
    r"<SourceFilename[^>]*>([^<]+)</SourceFilename>.*?"
    r'<DstRect xOff="([^"]+)" yOff="([^"]+)" xSize="([^"]+)" ySize="([^"]+)"',
    re.DOTALL,
)


def tiles(vrt: str) -> dict[str, tuple[float, float, float, float]]:
    """Tile name → bounds in UTM, from the dataset's own mosaic file (read as text: opening it would
    look for its 5,866 tiles)."""
    x0, dx, _, y0, _, dy = (
        float(v) for v in re.search(r"<GeoTransform>([^<]+)<", vrt)[1].split(",")
    )
    out = {}
    for name, *r in _TILE.findall(vrt):
        x, y, w, h = map(float, r)
        left, top = round(x0 + x * dx), round(y0 + y * dy)
        out[name.removeprefix("./")] = (
            left,
            top + round(h * dy),
            left + round(w * dx),
            top,
        )
    return out


def to_level(src: Path, dst: Path, s: dict) -> None:
    res, off = s["out_level"]
    with rasterio.open(src) as f:
        z = f.read(1, masked=True).astype("float32").filled(np.nan)
        t = f.transform
    n = round(res / t.a)
    x, y = round(t.c), round(t.f)
    if (x - off) % res or (y - off) % res or z.shape[0] % n or z.shape[1] % n:
        raise ValueError(f"{src.name}: not on the {res} m lattice")
    z[~(z <= s["max_elev_m"])] = np.nan
    cells = z.reshape(z.shape[0] // n, n, z.shape[1] // n, n)
    ok = np.isfinite(cells)
    k = ok.sum((1, 3))
    out = np.where(ok, cells, 0).sum((1, 3), dtype="float64") / np.maximum(k, 1)
    out[k < n * n / 2] = np.nan
    lab, _ = label(np.isfinite(out))
    small = np.bincount(lab.ravel()) * res * res < s["min_area_m2"]
    # a piece at the tile's edge may go on in the next tile: kept
    small[np.unique(np.concatenate([lab[0], lab[-1], lab[:, 0], lab[:, -1]]))] = False
    small[0] = False
    out[small[lab]] = np.nan
    write(dst, out, Affine(res, 0, x, 0, -res, y))


def fetch(s: dict, raw: Path, area) -> list[Path]:
    """The tiles inside both `areas` and `area` (lon/lat polygon), on the `out_level` lattice."""
    d = raw / "noaa_topobathy_2013"
    vrt = download(f"{s['url']}/{s['vrt']}", d / s["vrt"]).read_text()
    cut = {k: s[k] for k in ("out_level", "max_elev_m", "min_area_m2")}
    tag = hashlib.sha256(json.dumps(cut, sort_keys=True).encode()).hexdigest()[:8]
    want = []
    for name, b in sorted(tiles(vrt).items()):
        g = box(*transform_bounds(CRS, "EPSG:4326", *b))
        if g.intersects(area) and any(g.intersects(box(*a)) for a in s["areas"]):
            want.append(name)

    def one(name):
        src = d / Path(name).name
        dst = d / f"{src.stem}.level-{tag}.tif"
        if not dst.exists():
            to_level(download(f"{s['url']}/{name}", src), dst, s)
        return dst

    with ThreadPoolExecutor(8) as ex:
        return list(ex.map(one, want))
