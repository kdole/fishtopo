"""Sanity checks before a publish (ADR-077): would a failed or broken source reach the map? They catch
gross faults (a layer gone or nearly empty, wrong units or sign, nodata read as depth), not small errors."""

from __future__ import annotations

import io
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import numpy as np
from shapely import contains_xy, prepare

from .sources import noaa_enc


def live_sizes(live: dict) -> dict[str, int]:
    """Bytes per layer of a published manifest (a layer in pieces: their sum)."""
    size = {f["path"]: f["bytes"] for f in live["files"].values()}
    parts = live.get("parts", {})
    return {
        k: sum(size[p] for p in (parts[k]["paths"] if k in parts else [path]))
        for k, path in live["layers"].items()
    }


def layers(local: dict[str, int], live: dict | None, min_share: float) -> list[str]:
    """Layers (name → bytes) that the live build has and this one lacks, or has far less of."""
    out = []
    for k, was in live_sizes(live).items() if live else ():
        if k not in local:
            out.append(f"layer {k} is missing; the live build has it")
        elif local[k] < min_share * was:
            out.append(
                f"layer {k} shrank from {was / 1e6:.2f} to {local[k] / 1e6:.2f} MB"
            )
    return out


def soundings(raw: Path, area, min_band: int) -> np.ndarray:
    """Charted soundings in `area` (lon, lat, m below MLLW), from the ENC cells already downloaded."""
    d = raw / "noaa_enc"
    cells = noaa_enc.select(
        noaa_enc.parse_catalogue(d / "ENCProdCat.xml"), area, min_band
    )

    def read(job):
        got = noaa_enc.read_cell(*job, ("SOUNDG",))["SOUNDG"]
        return [np.ravel(f["geometry"]["coordinates"])[:3] for f in got]

    jobs = [(z, c.name) for c in cells for z in d.glob(f"{c.name}_e*.zip")]
    with ThreadPoolExecutor(4) as ex:
        pts = np.array([p for got in ex.map(read, jobs) for p in got]).reshape(-1, 3)
    prepare(area)
    return pts[contains_xy(area, pts[:, 0], pts[:, 1])]


def depths(dem: Path, pts: np.ndarray, c: dict) -> list[str]:
    """The depth tiles' coarse zoom (it covers everything) against the soundings `pts`: the median
    difference in each square of `square_deg`, as a share of the charted depth (+ 5 m, so shallow
    water isn't judged by decimetres). Also any depth past `deepest_m`."""
    from PIL import Image
    from pmtiles.reader import MmapSource, Reader, all_tiles

    mine = np.full(len(pts), np.nan)
    deepest = 0.0
    with open(dem, "rb") as f:
        src = MmapSource(f)
        zoom = Reader(src).header()["min_zoom"]
        x = (pts[:, 0] + 180) / 360 * 2**zoom
        y = (1 - np.arcsinh(np.tan(np.radians(pts[:, 1]))) / np.pi) / 2 * 2**zoom
        under: dict[tuple, list[int]] = {}
        for i, k in enumerate(zip(x.astype(int), y.astype(int), strict=True)):
            under.setdefault(k, []).append(i)
        for (z, tx, ty), data in all_tiles(src):
            if z != zoom:
                continue
            a = np.asarray(Image.open(io.BytesIO(data)).convert("RGB")).astype("int32")
            depth = 32768 - (a[..., 0] * 256 + a[..., 1] + a[..., 2] / 256)
            deepest = max(deepest, float(depth.max()))
            i = under.get((tx, ty))
            if i:
                n = depth.shape[0]
                mine[i] = depth[(y[i] % 1 * n).astype(int), (x[i] % 1 * n).astype(int)]
    out = []
    if deepest > c["deepest_m"]:
        out.append(f"depth of {deepest:.0f} m: nothing here is past {c['deepest_m']} m")
    chart = np.maximum(pts[:, 2], 0)
    off = (mine - chart) / (chart + 5)
    ok = np.isfinite(off)
    squares = np.floor(pts[:, :2] / c["square_deg"]).astype(int)
    compared = 0
    for sq in np.unique(squares[ok], axis=0):
        i = ok & (squares == sq).all(1)
        if i.sum() < c["min_soundings"]:
            continue
        compared += 1
        if abs(m := float(np.median(off[i]))) > c["max_depth_error"]:
            lon, lat = (sq + 0.5) * c["square_deg"]
            out.append(
                f"near {lat:.2f}, {lon:.2f} depths are off the chart's by {m:+.0%} "
                f"(median of {i.sum()} soundings)"
            )
    if not compared:
        out.append("no charted soundings to compare the depths with")
    return out
