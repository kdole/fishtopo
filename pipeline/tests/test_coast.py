import numpy as np
from affine import Affine

from fishtopo.coast import dry_polygons


def test_dry_polygons_trace_the_level_between_pixel_centres():
    # A beach rising 0.5 m per 2 m pixel eastwards: 2.0 m is reached halfway between columns 3 and 5.
    x = np.arange(20, dtype="float64")
    z = np.tile(x * 0.5 - 0.5, (10, 1))  # column 5 = 2.0 m
    t = Affine(2.0, 0, 1000.0, 0, -2.0, 5000.0)
    (p,) = dry_polygons(z, t, 2.0, 10.0)
    minx, _, maxx, _ = p.bounds
    assert (
        abs(minx - (1000.0 + 5.5 * 2.0)) < 1e-6
    )  # column 5's centre: exactly at the level
    assert abs(maxx - (1000.0 + 19.5 * 2.0)) < 1e-6  # last column's centre


def test_dry_polygons_drop_specks_and_small_holes_and_treat_nan_as_below():
    z = np.zeros((40, 40))
    z[20, 5] = 50.0  # one-pixel spike: a ~2 m² diamond
    z[5:35, 15:35] = 5.0  # a 30 × 20 px island…
    z[20, 25] = 0.0  # …with a one-pixel pit
    z[0:3, 0:3] = np.nan
    t = Affine(2.0, 0, 0, 0, -2.0, 0)
    ps = dry_polygons(z, t, 2.0, 50.0)
    assert len(ps) == 1
    assert len(ps[0].interiors) == 0
    # Edges where 0 → 5 m crosses 2 m: 0.4 px outside the first centre: 40.4 × 60.4 m, corners cut.
    assert ps[0].bounds == (29.8, -70.2, 70.2, -9.8)
    assert 2400 < ps[0].area < 40.4 * 60.4
    assert dry_polygons(np.full((5, 5), np.nan), t, 2.0, 50.0) == []
