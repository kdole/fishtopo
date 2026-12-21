"""USACE NCMP coastal lidar DEMs from NOAA Digital Coast (data-sources.md, ADR-053): 1 m grids in
geographic coordinates (NAD83, NAVD88), holes where nothing was measured. Each file that touches the
region is downloaded once and averaged onto a UTM lattice (`out_level`), without the `exclude` boxes
(docks: they aren't seabed) and, if given, only inside the `areas` boxes."""

from __future__ import annotations

import hashlib
import json
import re
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import numpy as np
import rasterio
from affine import Affine
from rasterio.warp import Resampling, reproject, transform_bounds
from shapely.geometry import box

from .http import download

CRS = "EPSG:26910"


def _keys(bucket: str, prefix: str) -> dict[str, int]:
    """GeoTIFF key → size under `prefix`."""
    out, token = {}, ""
    while True:
        q = {"list-type": "2", "prefix": prefix}
        if token:
            q["continuation-token"] = token
        with urllib.request.urlopen(
            f"{bucket}/?{urllib.parse.urlencode(q)}", timeout=60
        ) as r:
            t = r.read().decode()
        for k, n in re.findall(
            r"<Key>([^<]*)</Key>.*?<Size>(\d+)</Size>", t, re.DOTALL
        ):
            if k.endswith(".tif"):
                out[k] = int(n)
        m = re.search(r"<NextContinuationToken>([^<]*)<", t)
        if not m:
            return out
        token = m[1]


def index(s: dict, d: Path) -> list[dict]:
    """The dataset's files with size and lon/lat bounds, read from their headers once."""
    path = d / "index.json"
    if path.exists():
        return json.loads(path.read_text())

    def one(kv):
        with (
            rasterio.Env(GDAL_DISABLE_READDIR_ON_OPEN="EMPTY_DIR"),
            rasterio.open(f"/vsicurl/{s['bucket']}/{kv[0]}") as f,
        ):
            b = transform_bounds(f.crs, "EPSG:4326", *f.bounds)
        return {"key": kv[0], "size": kv[1], "bounds": list(b)}

    with ThreadPoolExecutor(16) as ex:
        out = list(ex.map(one, sorted(_keys(s["bucket"], s["prefix"]).items())))
    path.write_text(json.dumps(out))
    return out


def to_level(src: Path, dst: Path, s: dict) -> None:
    """`src` averaged onto the `out_level` lattice in UTM, cut to `areas` and without `exclude`."""
    res, off = s["out_level"]
    with rasterio.open(src) as f:
        z = f.read(1, masked=True).astype("float32").filled(np.nan)
        z[np.abs(z) > 1e4] = np.nan
        rows, cols = np.arange(f.height) + 0.5, np.arange(f.width) + 0.5
        lon, lat = (
            f.transform.c + cols * f.transform.a,
            f.transform.f + rows * f.transform.e,
        )

        def inside(b):
            return ((lat >= b[1]) & (lat <= b[3]))[:, None] & (
                (lon >= b[0]) & (lon <= b[2])
            )

        if s.get("areas"):
            keep = np.zeros(z.shape, dtype=bool)
            for b in s["areas"]:
                keep |= inside(b)
            z[~keep] = np.nan
        for b in s.get("exclude", ()):
            z[inside(b)] = np.nan
        w, so, e, n = transform_bounds(f.crs, CRS, *f.bounds)
        x0 = np.floor((w - off) / res) * res + off
        y1 = np.ceil((n - off) / res) * res + off
        shape = (int(np.ceil((y1 - so) / res)), int(np.ceil((e - x0) / res)))
        t = Affine(res, 0, x0, 0, -res, y1)
        out = np.full(shape, np.nan, dtype="float32")
        reproject(z, out, src_transform=f.transform, src_crs=f.crs, dst_transform=t,
                  dst_crs=CRS, src_nodata=np.nan, dst_nodata=np.nan,
                  resampling=Resampling.average)  # fmt: skip
    tmp = dst.with_suffix(".part")
    with rasterio.open(tmp, "w", driver="GTiff", height=shape[0], width=shape[1], count=1,
                       dtype="float32", crs=CRS, transform=t, nodata=np.nan, tiled=True,
                       compress="deflate", predictor=3, sparse_ok=True) as g:  # fmt: skip
        g.write(out, 1)
    tmp.rename(dst)


def fetch(s: dict, raw: Path, area) -> list[Path]:
    """The dataset's files that touch `area` (lon/lat polygon), on the `out_level` lattice."""
    d = raw / "usace_ncmp" / str(s["year"])
    d.mkdir(parents=True, exist_ok=True)
    cut = {k: s.get(k) for k in ("out_level", "areas", "exclude")}
    tag = hashlib.sha256(json.dumps(cut, sort_keys=True).encode()).hexdigest()[:8]
    out = []
    for f in index(s, d):
        b = box(*f["bounds"])
        if not b.intersects(area):
            continue
        if s.get("areas") and not any(b.intersects(box(*a)) for a in s["areas"]):
            continue
        src = d / Path(f["key"]).name
        if not src.exists() or src.stat().st_size != f["size"]:
            src.unlink(missing_ok=True)  # half a file
            download(f"{s['bucket']}/{f['key']}", src)
        dst = d / f"{src.stem}.level-{tag}.tif"
        if not dst.exists():
            to_level(src, dst, s)
        out.append(dst)
    return out
