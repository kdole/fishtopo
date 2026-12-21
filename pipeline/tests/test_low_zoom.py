"""Reading fine levels for low zooms (`stack._decimated`) and the dry-land step's block choice."""

import numpy as np
import rasterio
from affine import Affine
from pyproj import Transformer
from rasterio.windows import Window
from shapely.geometry import Point, box
from shapely.ops import transform

from fishtopo import build, coast, stack
from fishtopo.config import blocks, load_config, region


def _level(work, blobs, L=2.0, off=0.0):
    """One level of two files with a gap between them; returns the whole array."""
    n = 60
    whole = np.full((n, 3 * n), np.nan, dtype="float32")
    rng = np.random.default_rng(1)
    for i in (0, 2):
        a = rng.normal(-20, 3, (n, n)).astype("float32")
        a[:7, :5] = np.nan
        whole[:, i * n : (i + 1) * n] = a
        g = _grid(n, n, L, 1000 * L + i * n * L)
        build.write_tif(
            work / "blocks" / f"{L:g}m" / "dem_mllw_full" / f"000_00{i}.tif", g, a
        )
    build.mosaic(work, [(L, off)])
    return whole


def _grid(h, w, res, left):
    from dataclasses import replace

    reg = region(load_config(), "pedro-point")
    return replace(
        reg, res=res, width=w, height=h, transform=Affine(res, 0, left, 0, -res, 4e6)
    )


def test_decimated_is_the_plain_average_whatever_the_window(tmp_path, monkeypatch):
    whole = _level(tmp_path, None)
    monkeypatch.setattr(stack, "CHUNK_PX", 20)  # several chunks, some with no file
    k = 5
    ok = np.isfinite(whole).reshape(12, k, 36, k)
    share = ok.mean(axis=(1, 3))
    total = np.where(ok, whole.astype("float64").reshape(12, k, 36, k), 0)
    with np.errstate(invalid="ignore"):
        mean = total.sum(axis=(1, 3)) / ok.sum(axis=(1, 3))
    vrt = stack.level_paths(tmp_path, "dem_full")[2.0]
    with rasterio.open(vrt) as src:
        for win in (Window(0, 0, 180, 60), Window(33, 12, 101, 31)):
            a, m, t = stack._decimated(src, vrt, win, k)
            r0, c0 = win.row_off // k, win.col_off // k
            at = np.s_[r0 : r0 + a.shape[0], c0 : c0 + a.shape[1]]
            np.testing.assert_allclose(a, mean[at], atol=1e-9)
            np.testing.assert_allclose(m, share[at])
            assert t.a == k * 2.0 and t.c == src.transform.c + c0 * k * 2.0
            assert (c0 + a.shape[1]) * k >= win.col_off + win.width


def test_dry_land_finds_an_islet_and_skips_deep_blocks(tmp_path, monkeypatch):
    cfg = load_config()
    reg = region(cfg, "pedro-point")
    bl = blocks(reg, 1500, 200)
    cx = reg.transform.c + 1500  # on the edge between two blocks
    cy = reg.transform.f - 700
    for b in bl:
        g = b.core_grid
        y, x = np.mgrid[0 : g.height, 0 : g.width]
        x, y = g.transform.c + (x + 0.5), g.transform.f - (y + 0.5)
        z = 5 - 0.1 * np.hypot(x - cx, y - cy)
        name = f"{b.row:03d}_{b.col:03d}.tif"
        build.write_tif(tmp_path / "blocks/1m/dem_mllw_full" / name, g, z.clip(-30))
    build.mosaic(tmp_path, [(1.0, 0.5)])
    inv = Transformer.from_crs(reg.crs, "EPSG:4326", always_xy=True)
    fwd = Transformer.from_crs("EPSG:4326", reg.crs, always_xy=True)
    far = transform(inv.transform, box(cx - 9e3, cy, cx - 8.9e3, cy + 10))
    traced = []
    job = coast._dry_job
    monkeypatch.setattr(coast, "_dry_job", lambda j: traced.append(j[1]) or job(j))
    got = transform(fwd.transform, coast.dry_land(tmp_path, reg, bl, far, cfg))
    r = (5 - cfg["land"]["dry_above_m"]) / 0.1
    islet = got.intersection(Point(cx, cy).buffer(60))
    assert abs(islet.area / (np.pi * r**2) - 1) < 0.05  # whole, across the edge
    assert 2 <= len(traced) < len(bl)
