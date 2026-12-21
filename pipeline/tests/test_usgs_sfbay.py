import numpy as np
from affine import Affine

from fishtopo.sources.usgs_sfbay import smooth_steps

RES, CELL, X, Y = 2.0, 25.0, 521.5, 1000.0
T = Affine(RES, 0, 500.0, 0, -RES, 1006.0)


def grid(n=200):
    c = (np.arange(n) + 0.5) * RES
    return np.meshgrid(500.0 + c, 1006.0 - c)


def stepped(x, y, slope):
    """A plane's heights at the middles of the squares, held flat across each."""
    mx = X + CELL * (np.floor((x - X) / CELL) + 0.5)
    my = Y - CELL * (np.floor((Y - y) / CELL) + 0.5)
    return -10 + slope * (mx - 500) + 0.5 * slope * (my - 800)


def test_steps_become_the_slope_they_were_sampled_from():
    x, y = grid()
    z = stepped(x, y, 0.02)
    true = -10 + 0.02 * (x - 500) + 0.01 * (y - 800)
    out = smooth_steps(z, T, CELL, X, Y)
    m = np.s_[30:-30, 30:-30]
    assert np.abs(z - true)[m].max() > 0.3
    np.testing.assert_allclose(out[m], true[m], atol=0.01)


def test_finer_data_and_gaps_stay():
    x, y = grid()
    z = stepped(x, y, 0.02)
    real = x > 700
    z[real] = (-6 + 0.3 * np.sin(x / 5) + 0.3 * np.cos(y / 7))[real]
    z[:40, :40] = np.nan
    out = smooth_steps(z, T, CELL, X, Y)
    far = x > 700 + CELL
    np.testing.assert_array_equal(out[far], z[far])
    np.testing.assert_array_equal(np.isnan(out), np.isnan(z))


def test_nothing_stepped_nothing_changed():
    x, y = grid()
    z = -5 + 0.3 * np.sin(x / 5) + 0.01 * y
    np.testing.assert_array_equal(smooth_steps(z, T, CELL, X, Y), z)
