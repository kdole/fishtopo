import numpy as np

from fishtopo.fill import biharmonic, harmonic


def test_harmonic_is_linear_between_two_edges():
    v = np.full((5, 12), np.nan)
    v[:, 0] = 2.0
    v[:, 11] = 0.0
    known = ~np.isnan(v)
    out = harmonic(v, known, ~known)
    assert np.allclose(out[2], np.linspace(2, 0, 12))


def test_free_boundary_and_isolated_areas():
    v = np.full((6, 10), np.nan)
    v[:, :2] = 1.0
    unknown = np.zeros(v.shape, bool)
    unknown[:, 2:6] = True  # touches known on the left only, free on the right
    unknown[0, 8] = True  # no known neighbour: stays NaN
    out = harmonic(v, ~np.isnan(v), unknown)
    assert np.allclose(out[:, 2:6], 1.0)
    assert np.isnan(out[0, 8])


def test_biharmonic_reproduces_a_plane_and_fills_a_hole():
    y, x = np.mgrid[:30, :30].astype(float)
    plane = 0.3 * x - 0.1 * y + 5
    v = plane.copy()
    hole = (x - 15) ** 2 + (y - 15) ** 2 < 64
    v[hole] = 99.0  # must be ignored
    out = biharmonic(v, ~hole, hole)
    assert np.allclose(out, plane, atol=1e-8)


def test_biharmonic_continues_slope_across_boundary():
    # A curved slope (parabola) with a band-shaped hole: the fill should continue it without kinks.
    _, x = np.mgrid[:20, :40].astype(float)
    z = 0.05 * x**2 / 40
    hole = (x >= 15) & (x < 25)
    out = biharmonic(z, ~hole, hole)
    row = out[10]
    d2 = np.diff(row, 2)
    assert np.abs(d2).max() < 0.02  # no kink at the hole's edges
