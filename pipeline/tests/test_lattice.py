"""Per-block merge grids (ADR-029, ADR-031): which levels a block merges on, the way between levels, the blend, level grids per block."""

from dataclasses import replace

import numpy as np
import rasterio
from affine import Affine
from rasterio.enums import Resampling

from fishtopo.build import _resample, blend_fine, finest_need, level_core, merge_grids
from fishtopo.config import blocks, grid_on, lattice, levels, need_level, region


def _cfg(coarse=True, ladder=((2.0, 0.0),)):
    r = {
        "bbox": [-122.54, 37.58, -122.52, 37.595],
        "resolution_m": 1.0,
        "grid_offset_m": 0.5,
        "min_zoom": 10,
        "max_zoom": 16,
        "sources": [],
    }
    if coarse:
        r |= {"coarse_levels": [list(x) for x in ladder]}
    return {"work_crs": "EPSG:26910", "fine_blend_m": 60, "regions": {"t": r}}


def _tif(path, reg, res, off, fill_box=None):
    """A survey file over the region on lattice (res, off); data only inside `fill_box` (x0, y0, x1, y1 in m)."""
    pad = 200  # the file reaches 200 m past the region
    padded = replace(
        reg,
        transform=reg.transform @ Affine.translation(-pad, -pad),
        width=reg.width + 2 * pad,
        height=reg.height + 2 * pad,
    )
    g = grid_on(padded, res, off)
    z = np.full(g.shape, np.nan, "float32")
    if fill_box is not None:
        x0, y0, x1, y1 = fill_box
        xs = g.transform.c + (np.arange(g.width) + 0.5) * res
        ys = g.transform.f - (np.arange(g.height) + 0.5) * res
        z[np.ix_((ys > y0) & (ys < y1), (xs > x0) & (xs < x1))] = -10.0
    with rasterio.open(
        path,
        "w",
        driver="GTiff",
        width=g.width,
        height=g.height,
        count=1,
        dtype="float32",
        crs=g.crs,
        transform=g.transform,
        nodata=np.nan,
    ) as d:
        d.write(z, 1)
    return path


def _everywhere(reg):
    left, top = reg.transform.c, reg.transform.f
    return (left - 1e4, top - 1e5, left + 1e5, top + 1e4)


def test_grid_on_snaps_outward():
    reg = region(_cfg(), "t")
    assert lattice(reg) == (1.0, 0.5)
    g = grid_on(reg, 2.0, 0.0)
    assert lattice(g) == (2.0, 0.0)
    assert g.transform.c <= reg.transform.c < g.transform.c + 2
    assert g.transform.f >= reg.transform.f > g.transform.f - 2
    assert g.transform.c + g.width * 2 >= reg.transform.c + reg.width
    assert g.transform.f - g.height * 2 <= reg.transform.f - reg.height


def test_fine_merge_only_near_cells_the_coarse_grid_cant_take(tmp_path):
    cfg = _cfg()
    reg = region(cfg, "t")
    (b,) = blocks(reg, 1e6, 0)
    every = _everywhere(reg)
    csmp = _tif(tmp_path / "csmp.tif", reg, 2.0, 0.0, every)
    noaa2 = _tif(tmp_path / "noaa2.tif", reg, 2.0, 1.0, every)
    bt = _tif(tmp_path / "bt.tif", reg, 4.0, 0.0, every)
    x0, top = reg.transform.c, reg.transform.f
    far = (x0 - 5000, top + 4000, x0 - 4000, top + 5000)  # 4 km outside the core
    near = (
        x0 - 50,
        top + 10,
        x0 - 10,
        top + 50,
    )  # 10-50 m outside it: within fine_blend_m
    noaa1_far = _tif(tmp_path / "noaa1_far.tif", reg, 1.0, 0.5, far)
    noaa1_near = _tif(tmp_path / "noaa1_near.tif", reg, 1.0, 0.5, near)
    noaa1 = _tif(tmp_path / "noaa1.tif", reg, 1.0, 0.5, every)

    def fine(inputs):
        return finest_need(cfg, reg, b, inputs) < 2

    assert not fine({})
    assert not fine({"c": [csmp], "b": [bt]})  # all on (or coarser than) 2 m
    assert fine({"n": [noaa2]})  # 2 m cells on odd metres
    assert fine({"n": [noaa1]})
    assert fine({"n": [noaa1_near]})
    assert not fine({"n": [noaa1_far], "c": [csmp]})
    grids = merge_grids(cfg, reg, b, {"n": [noaa1]})
    assert [lattice(g) for g in grids] == [(2.0, 0.0), (1.0, 0.5)] and grids[
        1
    ] == b.grid
    assert [lattice(g) for g in merge_grids(cfg, reg, b, {"c": [csmp]})] == [(2.0, 0.0)]
    # a region without a coarse grid merges every block on its own grid only
    flat = _cfg(coarse=False)
    assert merge_grids(flat, region(flat, "t"), b, {"n": [noaa1]}) == [b.grid]


def test_ladder_merges_every_level_from_the_coarsest_to_the_finest_needed(tmp_path):
    cfg = _cfg(ladder=((2.0, 0.0), (4.0, 2.0)))
    reg = region(cfg, "t")
    (b,) = blocks(reg, 1e6, 0)
    every = _everywhere(reg)
    bt = _tif(tmp_path / "bt.tif", reg, 4.0, 2.0, every)
    bt0 = _tif(tmp_path / "bt0.tif", reg, 4.0, 0.0, every)  # 4 m on another lattice
    csmp = _tif(tmp_path / "csmp.tif", reg, 2.0, 0.0, every)
    noaa1 = _tif(tmp_path / "noaa1.tif", reg, 1.0, 0.5, every)

    def lat(inputs):
        return [lattice(g) for g in merge_grids(cfg, reg, b, inputs)]

    assert lat({"b": [bt]}) == [(4.0, 2.0)]
    assert lat({"b": [bt0]}) == [(4.0, 2.0), (2.0, 0.0)]
    assert lat({"b": [bt], "c": [csmp]}) == [(4.0, 2.0), (2.0, 0.0)]
    assert lat({"b": [bt], "n": [noaa1]}) == [(4.0, 2.0), (2.0, 0.0), (1.0, 0.5)]


def test_need_level():
    lv = [(1.0, 0.5), (2.0, 0.0), (4.0, 2.0)]
    assert need_level(1.0, 0.5, lv) == 1
    assert need_level(2.0, 1.0, lv) == 1  # NOAA 2 m on odd metres
    assert need_level(2.0, 0.0, lv) == 2  # CSMP
    assert need_level(4.0, 2.0, lv) == 4  # BlueTopo
    assert need_level(4.0, 0.0, lv) == 2
    assert need_level(16.0, 0.0, lv) == 4  # coarser than every level
    assert need_level(0.5, 0.0, lv) == 1  # finer than every level
    assert need_level(np.nan, np.nan, lv) == np.inf
    arr = need_level(np.array([1.0, 2.0, np.nan]), np.array([0.5, 0.0, np.nan]), lv)
    assert arr.tolist() == [1.0, 2.0, np.inf]
    assert levels(_cfg(ladder=((2.0, 0.0), (4.0, 2.0))), "t") == lv


def test_level_cores_partition_each_level():
    """The blocks' parts of a coarse level cover it once: every cell whose centre is in the region
    exactly once, plus the cells that stick out past the region's edge."""
    cfg = _cfg(ladder=((2.0, 0.0), (4.0, 2.0)))
    reg = region(cfg, "t")
    for L, o in levels(cfg, "t"):
        level = grid_on(reg, L, o)
        count = np.zeros(level.shape, int)
        for b in blocks(reg, 301, 37):
            g = reg if (L, o) == lattice(reg) else grid_on(b.grid, L, o)
            g = b.grid if (L, o) == lattice(reg) else g
            win = level_core(b, g, reg)
            # position of this window in the whole level grid
            c0 = round((g.transform.c - level.transform.c) / L) + win[1].start
            r0 = round((level.transform.f - g.transform.f) / L) + win[0].start
            count[
                r0 : r0 + win[0].stop - win[0].start,
                c0 : c0 + win[1].stop - win[1].start,
            ] += 1
        assert (count == 1).all(), (L, np.unique(count, return_counts=True))


def test_blend_keeps_fine_cells_and_reaches_coarse_at_blend_m():
    shape = (1, 200)
    m = np.zeros(shape, bool)
    m[0, :50] = True
    one = np.ones(shape)

    def arrs(z, k):
        return {
            "dem_full": z * one,
            "class": np.full(shape, k, "uint8"),
            "cell": k * one,
            "filled": np.zeros(shape, bool),
            "cut": np.zeros(shape, bool),
            "need": np.where(m, 1.0, 2.0) if k == 5 else np.full(shape, 2.0),
        }

    out, w = blend_fine(arrs(-10.0, 5), arrs(-12.0, 1), res=1.0, blend_m=60)
    assert (w[0, :50] == 1).all() and (w[0, 110:] == 0).all()
    z = out["dem_full"][0]
    assert (z[:50] == -10).all()  # fine cells unchanged
    assert (z[50 + 60 :] == -12).all()  # coarse from blend_m on
    assert np.all(np.diff(z[49:111]) <= 0)  # monotone fade between
    assert (out["class"][0, :50] == 5).all() and (out["class"][0, 120:] == 1).all()


def test_upsampling_keeps_the_bilinear_surface():
    """2 m cells (edges on even metres) → the 1 m grid with edges at x.5 m: the 1 m centres sit on
    the 2 m centres and midway between them, so a bilinear surface comes through exactly."""
    reg = region(_cfg(), "t")
    coarse = grid_on(reg, 2.0, 0.0)
    x = coarse.transform.c + (np.arange(coarse.width) + 0.5) * 2
    y = coarse.transform.f - (np.arange(coarse.height) + 0.5) * 2
    X, Y = np.meshgrid(x - x[0], y - y[0])
    z = -20 + 0.01 * X - 0.02 * Y + 1e-5 * X * Y
    up = _resample(z, coarse, reg, Resampling.bilinear)
    xf = reg.transform.c + (np.arange(reg.width) + 0.5) - x[0]
    yf = reg.transform.f - (np.arange(reg.height) + 0.5) - y[0]
    Xf, Yf = np.meshgrid(xf, yf)
    want = -20 + 0.01 * Xf - 0.02 * Yf + 1e-5 * Xf * Yf
    inner = np.s_[2:-2, 2:-2]  # away from the coarse grid's edge
    np.testing.assert_allclose(up[inner], want[inner], atol=1e-9)
    # nearest for class codes: every value is one of the coarse cells'
    cls = (np.arange(coarse.width)[None, :] % 5 + np.zeros((coarse.height, 1))).astype(
        "uint8"
    )
    assert set(np.unique(_resample(cls, coarse, reg, Resampling.nearest))) <= set(
        range(5)
    )
