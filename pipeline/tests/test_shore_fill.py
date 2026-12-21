"""Fills along the shore (ADR-052): land's reach, the coarser level as base."""

import numpy as np

from fishtopo import build, merge


def test_jetty_does_not_raise_a_shoal():
    """A 3 px jetty in 5 m of water: with a land reach the fill is back at the trend past it."""
    z = np.full((101, 101), np.nan)
    z[:, 49:52] = 4.0
    trend = np.full(z.shape, -5.0)
    wide = build.fill_low_confidence(z, trend, 0.01, 2.0, 50.0)
    f = build.fill_low_confidence(z, trend, 0.01, 2.0, 50.0, land_fade_px=8.0)
    assert wide[50, 65] > -2  # the halo
    np.testing.assert_allclose(f[:, 62:], -5.0, atol=1e-6)
    assert f[50, 52] > 0  # still meets the jetty
    assert np.nanmax(np.where(np.isnan(z), f, np.nan)) <= 2.0 + 1e-6


def test_low_breakwater_does_not_either():
    """Its crest below the cap: still ground that dries, not a survey with the long reach."""
    z = np.full((101, 101), np.nan)
    z[:, 49:52] = 1.0
    trend = np.full(z.shape, -5.0)
    f = build.fill_low_confidence(z, trend, 0.01, 2.0, 50.0, land_fade_px=8.0)
    np.testing.assert_allclose(f[:, 62:], -5.0, atol=1e-6)


def test_fill_between_shore_and_survey_goes_one_way():
    """A strip narrower than either reach, on a flat trend: from land down to the survey, no ridge."""
    z = np.full((40, 60), np.nan)
    z[:, :15] = 6.0
    z[:, 30:] = -8.0
    trend = np.full(z.shape, -1.5)
    f = build.fill_low_confidence(z, trend, 0.01, 2.0, 50.0, land_fade_px=8.0)
    strip = f[20, 15:30]
    assert (np.diff(strip) < 0.25).all() and strip.min() > -8.5 and strip.max() < 2.01


def test_finer_level_continues_the_coarser_result():
    """Fine data equal to the coarser result: the finer fill is that result, whatever the trend."""
    yy, xx = np.mgrid[:40, :80]
    prior = -2 - 0.1 * xx + 0.3 * np.sin(yy / 6.0)
    z = np.where(xx >= 50, prior, np.nan)
    trend = np.full(z.shape, -1.0)
    f = build.fill_low_confidence(z, trend, 0.01, 2.0, 50.0, 8.0, prior)
    np.testing.assert_allclose(f, prior, atol=1e-6)
    # fine data 0.5 m deeper: no step at the edge, the coarser result far away
    f = build.fill_low_confidence(z - 0.5, trend, 0.01, 2.0, 20.0, 8.0, prior)
    np.testing.assert_allclose(f[:, 49] - prior[:, 49], -0.5, atol=0.1)
    np.testing.assert_allclose(f[:, :28], prior[:, :28], atol=1e-6)


def test_misaligned_cliffs_do_not_sink_the_water():
    """Two lidars whose cliffs are a few metres apart: the water beside them stays where it was."""
    old = np.full((40, 80), 1.0)
    old[:, 40:] = 40.0
    new = np.full((40, 80), np.nan)
    new[:, 38:] = 40.0
    new[:, 38:44] = 3.0  # its cliff stands 4 px further inland
    free, _ = merge.feather_merge([new, old], 20.0, 0.01)
    out, _ = merge.feather_merge([new, old], 20.0, 0.01, 2.0)
    assert np.abs(out[:, :38] - 1.0).max() < 2.0
    assert np.isfinite(free).all()


def test_a_few_wet_pixels_at_a_jetty_are_no_survey():
    """Lidar pixels just below 0 m at its foot raised the harbour for 200 m around (ADR-058)."""
    z = np.full((101, 101), np.nan)
    z[:, 49:52] = 1.0
    z[50:52, 52:54] = -0.3
    trend = np.full(z.shape, -5.0)
    raised = build.fill_low_confidence(z, trend, 0.01, 2.0, 50.0, land_fade_px=8.0)
    assert raised[50, 70] > -3  # what it did
    f = build.fill_low_confidence(
        z, trend, 0.01, 2.0, 50.0, land_fade_px=8.0, min_sea_px=20
    )
    np.testing.assert_allclose(f[:, 66:], -5.0, atol=1e-6)
    z[20:80, 52:60] = -0.3  # a real patch of survey keeps the long reach
    f = build.fill_low_confidence(
        z, trend, 0.01, 2.0, 50.0, land_fade_px=8.0, min_sea_px=20
    )
    assert f[50, 75] > -3
