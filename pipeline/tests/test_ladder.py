"""Resolution ladder (ADR-031): levels stacked into composites, the fill cap, the fill band at finer
levels, contour pieces paired across edges between levels, relief zooms per cell size."""

from dataclasses import replace

import numpy as np
from affine import Affine

from fishtopo import build, contours, stack, tiles
from fishtopo.config import grid_on, levels, region


def _cfg():
    return {
        "work_crs": "EPSG:26910",
        "regions": {
            "t": {
                "bbox": [-122.54, 37.58, -122.535, 37.584],
                "resolution_m": 1.0,
                "grid_offset_m": 0.5,
                "coarse_levels": [[2.0, 0.0], [4.0, 2.0]],
                "min_zoom": 10,
                "max_zoom": 16,
                "sources": [],
            }
        },
    }


def _plane(g, a=0.07, b=-0.04):
    x = g.transform.c + (np.arange(g.width) + 0.5) * g.res
    y = g.transform.f - (np.arange(g.height) + 0.5) * g.res
    X, Y = np.meshgrid(x - 540000, y - 4160000)
    return -20 + a * X + b * Y


def _write(work, L, stem, g, arr, dtype="float32", nodata=np.nan):
    build.write_tif(
        work / "blocks" / f"{L:g}m" / stem / "000_000.tif", g, arr, dtype, nodata
    )


def test_stacked_levels_have_no_steps_at_staircase_edges(tmp_path):
    """A sloping plane stored at 4 m everywhere, at 2 m and 1 m only on staircase-shaped patches (as
    blend weights end): read with the levels stacked on the region grid, it's the plane everywhere
    inside, with no dots where a finer level stops (GDAL's bilinear would carry edge cells flat
    into the next pixel)."""
    cfg = _cfg()
    reg = region(cfg, "t")
    lv = levels(cfg, "t")
    pad = replace(
        reg,
        transform=reg.transform @ Affine.translation(-8, -8),
        width=reg.width + 16,
        height=reg.height + 16,
    )
    for L, o in lv:
        g = reg if (L, o) == lv[0] else grid_on(pad, L, o)
        z = _plane(g)
        if L < 4:
            # keep a disc-ish staircase patch, smaller at the finer level
            yy, xx = np.mgrid[: g.height, : g.width]
            r = (0.3 if L == 2 else 0.2) * min(g.shape)
            z[np.hypot(yy - g.height / 2, xx - g.width / 2) > r] = np.nan
        _write(tmp_path, L, "dem_mllw_full", g, z)
        _write(tmp_path, L, "source_class", g, np.ones(g.shape), "uint8", 0)
        _write(tmp_path, L, "cell_m", g, np.where(np.isnan(z), np.nan, L))
    build.mosaic(tmp_path, lv)
    assert sorted(stack.level_paths(tmp_path, "dem_full")) == [1.0, 2.0, 4.0]
    got = stack.read_grid(tmp_path, "dem_full", reg)
    want = _plane(reg)
    inner = np.s_[4:-4, 4:-4]
    np.testing.assert_allclose(got[inner], want[inner], atol=1e-4)
    # on a coarser grid, finer levels are averaged in: still the plane
    g4 = grid_on(reg, 4.0, 2.0)
    np.testing.assert_allclose(
        stack.read_grid(tmp_path, "dem_full", g4)[2:-2, 2:-2],
        _plane(g4)[2:-2, 2:-2],
        atol=1e-4,
    )
    # cell size: the finest level stored there (min from finer levels on the coarse grid)
    cell = stack.read_grid(tmp_path, "cell", g4)
    assert set(np.unique(cell[np.isfinite(cell)])) == {1.0, 2.0, 4.0}


def test_fill_cap_keeps_cliffs_out_of_the_water():
    """A low-confidence gap between deep water and a 30 m cliff: with the land cap the fill stays
    near or below the cap instead of climbing towards the cliff top."""
    z = np.full((40, 60), np.nan)
    z[:, :15] = -10.0
    z[:, 45:] = np.linspace(20, 80, 15)[None, :]  # cliff rising inland from 20 m
    trend = np.full(z.shape, -6.0)
    trend[:, 45:] = np.nan
    free = build.fill_low_confidence(z, trend, 0.01)
    capped = build.fill_low_confidence(z, trend, 0.01, cap=2.0)
    gap = np.s_[:, 15:45]
    assert np.nanmax(free[gap]) > 5  # the cliff pulls the fill up out of the water
    assert np.nanmax(capped[gap]) <= 2.0 + 1e-9
    assert (capped[:, 45:] == z[:, 45:]).all()  # land itself is left alone


def test_fill_band_reaches_only_blend_distance_from_fine_data():
    near = np.zeros((1, 200), bool)
    near[0, :20] = True
    mask = np.ones((1, 200), bool)
    far = build.beyond_reach(mask, near, res=2.0, reach_m=66.0)
    # distance from pixel 19 (2 m per px): > 66 m from pixel 53 on
    assert not far[0, :53].any() and far[0, 53:].all()
    assert build.beyond_reach(mask, np.zeros_like(near), 2.0, 66.0).all()


def test_pair_edge_ends_joins_pieces_traced_on_different_grids():
    # a 10 ft line crossing the edge x = 100: left block traced at 1 m, right at 4 m, 0.8 m apart
    left = [[90.0, 50.0], [100.0, 50.3]]
    right = [[100.0, 51.1], [110.0, 52.0]]
    other = [[100.0, 80.0], [110.0, 80.0]]  # 20 ft: no partner, left alone
    far = [[90.0, 10.0], [100.0, 10.0]]  # 10 ft, 40 m from any end on the other side
    edges = [("x", 100.0, 0.0, 100.0, 16.0)]
    pieces = [(10.0, left), (10.0, right), (20.0, other), (10.0, far)]
    out = contours.pair_edge_ends(pieces, edges)
    assert list(out[0][1][-1]) == list(out[1][1][0]) == [100.0, 50.7]
    assert (out[2][1] == other).all() and (out[3][1] == far).all()
    joined = contours.join_pieces(out)
    assert sorted(len(g.coords) for d, g in joined if d == 10.0) == [2, 3]


def test_relief_zoom_follows_cell_size():
    lat = 37.5
    assert tiles.data_zoom(2.0, lat) == 16  # max_zoom of the 2 m regions
    assert tiles.data_zoom(1.0, lat) == 17
    assert tiles.data_zoom(4.0, lat) == 15
    assert tiles.data_zoom(16.0, lat) == 13
    assert tiles.ground_px(16, lat) <= 2.0 < tiles.ground_px(15, lat)
    np.testing.assert_array_equal(
        tiles.data_zoom(np.array([1.0, 2.0, 4.0]), lat), [17, 16, 15]
    )


def _fill_case(h=200, w=400, seed=0):
    """Surveyed strips left and right (rough, offset from the trend), a 300 px low-confidence gap."""
    rng = np.random.default_rng(seed)
    yy, xx = np.mgrid[:h, :w]
    truth = -20 - 0.02 * xx + np.sin(yy / 15.0) + 0.3 * rng.standard_normal((h, w))
    z = truth.copy()
    z[:, 50:350] = np.nan
    trend = -21.5 - 0.02 * xx + 0.2 * np.cos(yy / 40.0)  # 1.5 m off the surveys
    return z, trend


def test_fill_is_local_so_blocks_match_the_whole_region():
    """ADR-034: the fill of a window with enough margin equals the whole-grid fill in its core."""
    z, trend = _fill_case()
    fade = 20.0
    whole = build.fill_low_confidence(z, trend, 0.01, None, fade)
    m = 60  # > 1.8 × fade + band
    for r0, c0 in [(0, 0), (70, 120), (100, 280)]:
        win = np.s_[max(r0 - m, 0) : r0 + 100 + m, max(c0 - m, 0) : c0 + 100 + m]
        part = build.fill_low_confidence(z[win], trend[win], 0.01, None, fade)
        core_r = slice(r0 - max(r0 - m, 0), r0 - max(r0 - m, 0) + 100)
        core_c = slice(c0 - max(c0 - m, 0), c0 - max(c0 - m, 0) + 100)
        np.testing.assert_allclose(
            part[core_r, core_c], whole[r0 : r0 + 100, c0 : c0 + 100], atol=1e-6
        )


def test_fill_meets_the_data_and_fades_to_the_trend():
    z, trend = _fill_case()
    fade = 20.0
    f = build.fill_low_confidence(z, trend, 0.01, None, fade)
    assert np.isfinite(f).all()
    # at the edge: no step (the first fill column continues the data's last ones)
    step = np.abs(f[:, 50] - (2 * f[:, 49] - f[:, 48]))
    assert np.median(step) < 0.5  # data noise is 0.3 m
    # beyond the fade distance: the trend itself
    np.testing.assert_allclose(f[:, 50 + 25 : 350 - 25], trend[:, 75:325], atol=1e-9)
    # half-way through the fade: between the survey offset and the trend
    mid = (f - trend)[:, 60]
    assert 0.2 < np.median(mid) < 1.5
