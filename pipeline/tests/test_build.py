import numpy as np

from fishtopo import build
from fishtopo.build import absorb_fragments


def test_isolated_pixels_join_surrounding_class():
    cls = np.full((10, 10), "chart", dtype=object)  # labels can be any hashable
    cls[5, 5] = "old"  # isolated sounding pixel
    cls[:, :3] = "modern"
    cls[0:4, 0:3] = "old"  # 12 px block stays when min_px <= 12
    out = absorb_fragments(cls, ("modern", "chart", "old"), min_px=5)
    assert out[5, 5] == "chart"
    assert (out[0:4, 0:3] == "old").all()


def _bluetopo_beside(entry, other, bt, cls):
    ordered = [other.copy(), bt.copy()]
    prio = [{"source": "new", **entry}, {"source": "bluetopo"}]
    trend = np.where(np.isnan(bt), -112.0, np.nan)
    layers = {
        ("bluetopo_class", None, 0, 0): cls,
        ("bluetopo_trend", None, 0, 0): trend,
    }
    build.tidy_bluetopo(prio, ordered, layers, 2.0)
    # nothing is left without either a survey or a fill
    got = ordered[0], ordered[1], layers[("bluetopo_trend", None, 0, 0)]
    assert not np.isnan(got).all(axis=0).any()
    assert np.array_equal(ordered[0], other, equal_nan=True)
    return ordered[1]


def test_bluetopo_edge_beside_low_confidence_goes_only_where_the_other_source_has_data():
    bt = np.full((10, 20), np.nan)
    bt[:, :10] = -10
    cls = np.where(np.isnan(bt), 3.0, 2.0)
    other = np.full(bt.shape, np.nan)
    other[:5] = -10.5
    out = _bluetopo_beside({"clean_edge_px": 2}, other, bt, cls)
    assert np.isnan(out[:5, 8:10]).all() and (out[:5, :8] == -10).all()
    assert (out[5:, :10] == -10).all()
    assert np.array_equal(_bluetopo_beside({}, other, bt, cls), bt, equal_nan=True)


def test_bluetopo_scraps_go_only_when_small_and_near_the_new_survey():
    bt = np.full((40, 60), np.nan)
    bt[5:8, 15:18] = -118  # 36 m², 10 m away
    bt[5:8, 50:53] = -118  # as small, too far
    bt[20:40, 15:30] = -118  # 1,200 m²
    other = np.full(bt.shape, np.nan)
    other[:, :10] = -112
    out = _bluetopo_beside(
        {"drop_scraps": {"max_m2": 100, "within_m": 40}},
        other,
        bt,
        np.full(bt.shape, 2.0),
    )
    assert np.isnan(out[5:8, 15:18]).all()
    assert (out[5:8, 50:53] == -118).all() and (out[20:40, 15:30] == -118).all()
