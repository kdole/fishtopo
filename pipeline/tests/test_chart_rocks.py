"""Charted rocks in low-confidence fills (ADR-054)."""

import numpy as np
from affine import Affine
from shapely.geometry import Point, box

from fishtopo import chart_rocks as cr

C = {
    "min_band": 4,
    "uncovers_m": 0.0,
    "islet_m": 2.5,
    "islet_max_m2": 20000,
    "flank_per_m": 2.0,
    "flank_m": [12, 40],
    "survey_fade_m": 10,
}
T = Affine(4, 0, 500000, 0, -4, 4200000)


def at(row, col):
    return Point(T * (col + 0.5, row + 0.5))


def test_rock_stands_in_the_fill():
    z = np.full((60, 60), -20.0)
    f = cr.raise_fill(z, np.ones(z.shape, bool), [cr.Rock(at(30, 30), 0.0)], T, C)
    assert f[30, 30] == 0.0
    assert (f >= z).all()
    np.testing.assert_array_equal(f[:, 45:], -20.0)  # past the flank
    assert (z == -20.0).all()  # input untouched


def test_surveyed_pixels_never_change():
    z = np.full((60, 60), -20.0)
    filled = np.ones(z.shape, bool)
    filled[:, 33:] = False
    rocks = [cr.Rock(at(30, 28), 0.0), cr.Rock(at(30, 40), 0.0)]
    f = cr.raise_fill(z, filled, rocks, T, C)
    np.testing.assert_array_equal(
        f[:, 33:], -20.0
    )  # the second rock is on the survey: left out
    assert f[30, 28] == 0.0


def test_never_lowers_and_nan_stays():
    z = np.full((40, 40), 1.0)
    z[0, :] = np.nan
    f = cr.raise_fill(z, np.isfinite(z), [cr.Rock(at(5, 5), -4.8)], T, C)
    np.testing.assert_array_equal(f, z)


def test_blocks_agree():
    """A rock just outside a block raises it the same as in the whole region."""
    z = np.full((60, 60), -10.0)
    rocks = [cr.Rock(at(30, 28), 0.0)]
    whole = cr.raise_fill(z, np.ones(z.shape, bool), rocks, T, C)
    right = cr.raise_fill(
        z[:, 30:], np.ones((60, 30), bool), rocks, T * Affine.translation(30, 0), C
    )
    np.testing.assert_allclose(right, whole[:, 30:])


def test_heights_and_choice():
    assert cr.height("UWTROC", {"VALSOU": 4.8, "WATLEV": 3}, C) == -4.8
    assert cr.height("UWTROC", {"WATLEV": 4}, C) == 0.0
    assert cr.height("UWTROC", {"WATLEV": 3}, C) is None  # under water, depth unknown
    assert cr.height("LNDARE", {}, C) == 2.5
    land = box(-122.50, 37.6, -122.40, 37.7)
    dry = {"WATLEV": 4}
    feats = [
        (4, "UWTROC", dry, Point(-122.52, 37.60)),
        (4, "UWTROC", dry, Point(-122.518, 37.6013)),  # excluded
        (4, "UWTROC", dry, Point(-122.45, 37.65)),  # on land
        (3, "UWTROC", dry, Point(-122.53, 37.60)),  # chart too coarse
        (4, "LNDARE", {}, box(-122.6, 37.6, -122.55, 37.7)),  # too big for an islet
        (5, "LNDARE", {}, box(-122.5601, 37.6, -122.56, 37.6001)),
    ]
    got = cr.pick(feats, land, "EPSG:26910", C | {"exclude": [[-122.518, 37.6013]]})
    assert sorted(r.top_m for r in got) == [0.0, 2.5]


def test_reaching():
    r = [cr.Rock(Point(0, 0), 0.0)]
    assert cr.reaching(r, (30, -10, 100, 10), C) == r
    assert cr.reaching(r, (200, -10, 300, 10), C) == []
    assert cr.reaching([], (0, 0, 1, 1), None) == []
