import numpy as np

from fishtopo.merge import extend, feather_merge


def test_touching_layers_blend_without_step():
    # Left half = high priority at -10 m, right half = low priority at -12 m; they touch, no overlap.
    hi = np.full((20, 40), np.nan)
    lo = np.full((20, 40), np.nan)
    hi[:, :20] = -10.0
    lo[:, 20:] = -12.0
    z, cls = feather_merge([hi, lo], feather_px=5)
    row = z[10]
    assert not np.isnan(row).any()
    assert np.abs(np.diff(row)).max() < 0.5  # 2 m spread over ~5 px, no single 2 m step
    assert row[0] == -10.0 and row[-1] == -12.0
    assert (cls[:, :22] == 1).all() and (cls[:, 23:] == 2).all()


def test_no_feathering_into_nodata():
    hi = np.full((10, 10), np.nan)
    hi[:, :5] = -3.0
    z, cls = feather_merge([hi, np.full((10, 10), np.nan)], feather_px=4)
    assert np.allclose(z[:, :5], -3.0)
    assert np.isnan(z[:, 5:]).all()
    assert (cls[:, 5:] == 0).all()


def test_overlap_high_priority_wins_inside():
    hi = np.full((30, 30), -5.0)
    lo = np.full((30, 30), -9.0)
    hi[:, 20:] = np.nan
    z, _ = feather_merge([hi, lo], feather_px=3)
    assert np.allclose(z[:, :20], -5.0)  # unchanged right up to its edge
    assert np.allclose(z[:, 23:], -9.0)
    assert (np.diff(z[10, 19:23]) < 0).all()  # the step is eased in the lower layer


def test_high_priority_detail_kept_at_its_edge():
    # A rough reef along the edge of the better survey must not be diluted by the smoother fill below.
    rng = np.random.default_rng(0)
    hi = np.full((40, 40), np.nan)
    hi[:, :20] = -8.0 + rng.standard_normal((40, 20))
    lo = np.full((40, 40), -8.0)
    z, cls = feather_merge([hi, lo], feather_px=10)
    assert np.array_equal(z[:, :20], hi[:, :20])
    assert (cls[:, :20] == 1).all()
    assert np.allclose(z[:, 31:], -8.0)


def test_no_crack_at_edge_on_a_slope():
    # Both layers slope; the better one sits 0.5 m above. The first pixel outside its edge must
    # continue the slope, not jump (a smoothed extension of the higher surface would step by
    # slope × smoothing width, which the hillshade shows as a crack).
    x = np.tile(np.arange(60, dtype=float), (20, 1))
    lo = -0.2 * x
    hi = np.where(x < 30, -0.2 * x + 0.5, np.nan)
    z, _ = feather_merge([hi, lo], feather_px=10)
    steps = np.diff(z[10, 25:45])
    assert np.all(steps < 0) and np.abs(steps + 0.2).max() < 0.06


def test_extend_limits_distance():
    z = np.full((1, 10), np.nan)
    z[0, 0] = 1.0
    e = extend(z, 3)
    assert np.allclose(e[0, :4], 1.0) and np.isnan(e[0, 4:]).all()
