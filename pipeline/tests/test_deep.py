from types import SimpleNamespace

import numpy as np
from affine import Affine

from fishtopo import deep


def grid(x0, y1, res, n):
    return SimpleNamespace(
        transform=Affine(res, 0, x0, 0, -res, y1), width=n, height=n, shape=(n, n)
    )


def test_facets_become_a_smooth_surface_that_meets_the_survey():
    x = np.mgrid[:120, :120][1].astype(float)
    sea = -3000 - 2 * x
    measured = np.where((x < 30) | (x > 90), sea, np.nan)
    roof = sea + 40 - np.abs(x - 60)  # a crease along x = 60, 10 m off at the edges
    out = deep.smooth_gaps(measured, roof, 6.0, 20.0)
    bend = np.abs(np.diff(out[60], 2))
    assert bend[45:75].max() < 0.1 * np.abs(np.diff(roof[60], 2)).max()
    assert np.abs(out - sea)[60, 31] < 2.5 and np.abs(out - sea)[60, 89] < 2.5
    assert np.isfinite(out).all()


def test_blocks_sample_the_same_from_a_clip():
    v = np.random.default_rng(0).normal(size=(60, 60))
    s = deep.Surface(v, Affine(256, 0, 0, 0, -256, 60 * 256))
    g = grid(5008, 10008, 16, 100)
    part = s.clip((5008, 10008 - 1600, 5008 + 1600, 10008))
    assert part.values.size < v.size / 4
    np.testing.assert_allclose(part.on(g), s.on(g))
    plane = deep.Surface(np.tile(np.arange(60.0), (60, 1)), s.transform)
    np.testing.assert_allclose(plane.on(g)[0, 0], (5008 + 8) / 256 - 0.5)


def test_blend_only_below_the_depth():
    t = np.array([-400.0, -750.0, -2000.0, np.nan])
    out = deep.blend(t, np.array([-1.0, -850.0, -2100.0, -5.0]), [500, 1000])
    np.testing.assert_allclose(out[[0, 1, 2]], [-400, -800, -2100])
    assert np.isnan(out[3])
