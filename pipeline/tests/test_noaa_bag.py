import numpy as np
import pytest

from fishtopo.merge import source_class
from fishtopo.sources.noaa_bag import despike, fill_small_holes


def _sand(n=60, seed=0):
    rng = np.random.default_rng(seed)
    _, x = np.mgrid[:n, :n]
    return -20 + 0.01 * x + 0.03 * np.sin(x / 2.0) + 0.005 * rng.standard_normal((n, n))


def test_despike_removes_isolated_spike_in_sand():
    z = _sand()
    z[30, 30] += 0.8
    z[20, 40] -= 0.5
    out, n = despike(z, min_m=0.3, k=6, size=5)
    assert n == 2
    assert np.isnan(out[30, 30]) and np.isnan(out[20, 40])
    assert np.isfinite(out).sum() == z.size - 2


def test_despike_keeps_rough_reef():
    rng = np.random.default_rng(1)
    z = _sand()
    z[10:50, 10:50] += 1.5 * rng.standard_normal(
        (40, 40)
    )  # rough rock: big local spread
    _, n = despike(z, min_m=0.3, k=6, size=5)
    assert n < 0.002 * z.size


def test_despike_ignores_edges_and_nan():
    z = _sand()
    z[:, :20] = np.nan
    z[30, 21] += 2.0  # next to the data edge: median biased, left alone
    out, n = despike(z, min_m=0.3, k=6, size=5)
    assert n == 0
    assert out[30, 21] == z[30, 21]


def test_fill_small_holes_only_enclosed_and_small():
    z = _sand()
    z[30:32, 30:32] = np.nan  # 4 px hole → filled near its surroundings
    z[5:20, 5:20] = np.nan  # 225 px hole → stays
    z[:, -3:] = np.nan  # touches the edge → stays
    out = fill_small_holes(z, max_px=25)
    assert np.isfinite(out[30:32, 30:32]).all()
    assert abs(out[30, 30] - np.nanmean(z[28:34, 28:34])) < 0.05
    assert np.isnan(out[5:20, 5:20]).all()
    assert np.isnan(out[:, -3:]).all()


def test_source_class_codes():
    assert source_class("csmp_pacifica") == 1
    assert source_class("noaa_bag") == 5
    with pytest.raises(ValueError):
        source_class("bluetopo")
