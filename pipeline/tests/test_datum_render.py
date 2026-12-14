import numpy as np

from fishtopo.datum import mllw_offset, navd88_to_mllw
from fishtopo.render import band_colors, hillshade, terrarium

CFG = {
    "method": "station_offset",
    "stations": [
        {"lat": 37.5025, "mllw_minus_navd88_m": 0.013},
        {"lat": 37.8063, "mllw_minus_navd88_m": 0.018},
    ],
}


def test_station_offset_interpolates_and_clamps():
    assert mllw_offset(CFG, 37.5025) == 0.013
    assert abs(mllw_offset(CFG, (37.5025 + 37.8063) / 2) - 0.0155) < 1e-9
    assert mllw_offset(CFG, 30.0) == 0.013  # clamped south


def test_navd88_to_mllw_sign():
    # MLLW is 0.015 m above NAVD88, so a point at NAVD88 -10 m is 10.015 m below MLLW.
    assert np.isclose(navd88_to_mllw(np.array([-10.0]), 0.015)[0], -10.015)


def test_terrarium_roundtrip():
    z = np.array([[-45.123, 0.0, 12.5]])
    rgb = terrarium(z).astype(float)
    back = rgb[..., 0] * 256 + rgb[..., 1] + rgb[..., 2] / 256 - 32768
    assert np.allclose(back, z, atol=1 / 256)


def test_bands_step_at_edges():
    edges = np.array([0, 10, 20, 99999.0])
    colors = np.array([[0, 0, 100], [0, 0, 150], [0, 0, 200], [0, 0, 250]], float)
    c = band_colors(np.array([[9.9, 10.1, 19.9]]), edges, colors, gradient=0.0)
    assert c[0, 0, 2] == 150 and c[0, 1, 2] == 200 and c[0, 2, 2] == 200


def test_single_light_comes_from_northwest():
    # A ridge running SW→NE: its NW flank faces the 315° light, its SE flank faces away.
    y, x = np.mgrid[:40, :40].astype("float64")
    z = -np.abs((x + y - 39) / np.sqrt(2))  # crest on the anti-diagonal (row 0 = north)
    hs = hillshade(z, 1.0, 1.0, altitude=35, azimuth=315)
    nw_flank = hs[5:15, 5:15].mean()
    se_flank = hs[25:35, 25:35].mean()
    flat = hillshade(np.zeros((10, 10)), 1.0, 1.0, altitude=35)[5, 5]
    assert abs(flat - np.sin(np.radians(35))) < 0.01
    assert nw_flank > flat > se_flank
