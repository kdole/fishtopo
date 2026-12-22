import numpy as np
from scipy.ndimage import gaussian_filter

from fishtopo.sources import heave
from fishtopo.sources.heave import remove_heave


def bars(shape, period=16, amp=0.3):
    """Rows of N-S bars, each row (a boat's line) with its own phase."""
    y, x = np.mgrid[: shape[0], : shape[1]]
    return amp * np.sin(2 * np.pi * x / period + 1.9 * (y // 70))


def test_heave_bars_go_and_the_slope_stays():
    y, x = np.mgrid[:420, :400]
    sea = -40 - 0.02 * x - 0.01 * y
    z = (sea + bars(sea.shape)).astype("float32")
    z[:30, :30] = np.nan
    out = remove_heave(z, 0.3, 0.01)
    m = np.s_[40:-40, 40:-40]
    assert np.std((out - sea)[m]) < 0.3 * np.std((z - sea)[m])
    np.testing.assert_array_equal(np.isnan(out), np.isnan(z))


def test_heave_leaves_reef_alone():
    rng = np.random.default_rng(1)
    reef = gaussian_filter(rng.normal(size=(300, 300)), 3)
    z = (-20 + 1.5 * reef / reef.std()).astype("float32")
    out = remove_heave(z, 0.3, 0.01)
    assert np.std((out - z)[30:-30, 30:-30]) < 0.05 * np.std(z)


def test_heave_across_north_south_lines_leaning():
    """Bars across N-S lines, running down to the south-east as in Monterey Bay."""
    y, x = np.mgrid[:420, :400]
    sea = -60 - 0.01 * x
    u = y - np.tan(np.radians(25)) * x
    z = (sea + 0.06 * np.sin(2 * np.pi * u / 14 + 1.9 * (x // 70))).astype("float32")
    m = np.s_[40:-40, 40:-40]

    def left(lean):
        out = remove_heave(z, 0.06, 0.0015, lines="N-S", lean=lean)
        return np.std((out - sea)[m]) / np.std((z - sea)[m])

    assert left((-15, 41)) < 0.35
    assert left((-41, -15)) > 0.8  # the wrong way: not bars


def test_heave_in_tiles_is_the_same(monkeypatch):
    x = np.mgrid[:900, :850][1]
    z = (-40 - 0.02 * x + bars(x.shape)).astype("float32")
    whole = remove_heave(z, 0.3, 0.01)
    monkeypatch.setattr(heave, "TILE", 400)
    m = np.s_[
        60:-60, 60:-60
    ]  # the survey's own edge depends a little on how the tile lies
    np.testing.assert_allclose(remove_heave(z, 0.3, 0.01)[m], whole[m], atol=0.01)


def test_heave_limit_stops_growing_in_deep_water():
    z = (-600 + bars((300, 300), amp=1.0)).astype("float32")  # a canyon's own ridges
    assert np.std(remove_heave(z, 0.06, 0.0015) - z) > 0.4
    assert np.std(remove_heave(z, 0.06, 0.0015, max_m=0.13) - z) < 0.05
