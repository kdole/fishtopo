"""Levelling low-confidence surveys and their uncertainty-scaled trend (ADR-040)."""

import numpy as np

from fishtopo.build import low_confidence_sigma_m, low_confidence_trend, smooth_masked
from fishtopo.level import boundary_steps, solve_offsets


def _slope(h=40, w=60):
    y, x = np.mgrid[0:h, 0:w].astype(float)
    return 0.3 * x - 0.2 * y  # steep: 0.3 m per pixel across the boundary


def test_boundary_step_is_measured_without_the_slope():
    z = _slope()
    lab = np.ones(z.shape, dtype="int64")
    lab[:, 30:] = 2
    z[:, 30:] += 3.0
    lab[:, :2] = 0  # no survey: ignored
    d = boundary_steps(z, lab)
    assert list(d) == [(1, 2)]
    assert np.allclose(d[(1, 2)], 3.0)
    # the other way round: key stays (low, high), sign follows
    d2 = boundary_steps(z[:, ::-1], lab[:, ::-1])
    assert np.allclose(d2[(1, 2)], 3.0)


def test_offsets_level_old_surveys_to_modern():
    # modern M | old A (2 m too shallow) | old B (3.5 m too deep); C isolated
    z = _slope(40, 90)
    lab = np.full(z.shape, 1, dtype="int64")
    lab[:, 30:60] = 2
    lab[:, 60:] = 3
    z[:, 30:60] += 2.0
    z[:, 60:] -= 3.5
    names = {1: "M", 2: "A", 3: "B"}
    steps = {(names[a], names[b]): v for (a, b), v in boundary_steps(z, lab).items()}
    off = solve_offsets(steps, {"A", "B", "C"}, min_px=10, ridge=0.01, max_m=10)
    assert abs(off["A"] + 2.0) < 0.01
    assert abs(off["B"] - 3.5) < 0.01
    assert off["C"] == 0.0
    # clipping
    off = solve_offsets(steps, {"A", "B"}, min_px=10, ridge=0.01, max_m=3.0)
    assert off["B"] == 3.0
    # boundaries shorter than min_px don't count
    assert solve_offsets(steps, {"A", "B"}, min_px=10_000, ridge=0.01, max_m=10) == {
        "A": 0.0,
        "B": 0.0,
    }


def test_sigma_follows_uncertainty_within_limits():
    s = {
        "low_confidence_sigma_m": 20,
        "low_confidence_sigma_max_m": 100,
        "low_confidence_sigma_per_uncert": 0.2,
    }
    assert low_confidence_sigma_m(s, 500) == 100
    assert low_confidence_sigma_m(s, 5000) == 100
    assert low_confidence_sigma_m(s, 50) == 20
    assert low_confidence_sigma_m(s, 250) == 50
    assert low_confidence_sigma_m(s, float("nan")) == 20


def test_trend_one_sigma_is_the_plain_smoothing():
    rng = np.random.default_rng(1)
    z = rng.normal(size=(50, 50))
    low = np.ones(z.shape, bool)
    low[:10, :10] = False
    sig = np.where(low, 3.0, np.nan)
    assert np.allclose(
        low_confidence_trend(z, low, sig, 2.0),
        smooth_masked(np.where(low, z, np.nan), 3.0),
        equal_nan=True,
    )


def test_trend_mixed_sigmas_has_no_step_and_keeps_a_plane():
    z = _slope(80, 120)
    low = np.ones(z.shape, bool)
    sig = np.where(np.arange(120)[None, :] < 60, 2.0, 8.0) * np.ones(z.shape)
    t = low_confidence_trend(z, low, sig, 4.0)
    inner = np.s_[
        35:45, 35:85
    ]  # ≥ 4σ from the array's edges in y? the plane survives anyway inside
    assert np.allclose(t[inner], z[inner], atol=1e-6)
    # TIN-like facets: a sharp kink at a column smooths into a gentle bend in the wide-σ zone
    zk = np.abs(np.arange(120) - 90.0)[None, :] * np.ones((80, 1))
    tk = low_confidence_trend(zk, low, sig, 4.0)
    curv = np.abs(np.diff(tk[40], 2))
    assert curv[85:92].max() < 0.2 * np.abs(np.diff(zk[40], 2)).max()


def test_trend_in_a_padded_window_matches_the_whole_grid():
    rng = np.random.default_rng(2)
    z = np.cumsum(rng.normal(size=(160, 160)), axis=1)
    low = rng.random(z.shape) > 0.1
    sig = np.where(np.arange(160)[None, :] < 80, 2.0, 6.0) * np.ones(z.shape)
    sig[~low] = np.nan
    whole = low_confidence_trend(z, low, sig, 3.0)
    pad = int(4 * 6.0) + 1
    win = np.s_[50:110, 50:110]
    big = np.s_[50 - pad : 110 + pad, 50 - pad : 110 + pad]
    part = low_confidence_trend(z[big], low[big], sig[big], 3.0)[pad:-pad, pad:-pad]
    assert np.allclose(part, whole[win], atol=1e-6, equal_nan=True)


def test_seam_between_low_confidence_surveys_becomes_a_slope():
    z = np.zeros((60, 120))
    z[:, 60:] = 1.0  # what levelling left of a step
    low = np.ones(z.shape, bool)
    survey = np.where(np.arange(120)[None, :] < 60, 1, 2) * np.ones(z.shape, "int64")
    sig = np.where(np.arange(120)[None, :] < 60, 1.0, 6.0) * np.ones(z.shape)
    plain = low_confidence_trend(z, low, sig, 2.0)
    seamed = low_confidence_trend(z, low, sig, 2.0, survey, 20.0)
    assert np.abs(np.diff(seamed[30])).max() < 0.5 * np.abs(np.diff(plain[30])).max()
    # far from the seam nothing changes
    assert np.allclose(seamed[30, :30], plain[30, :30])
    # a padded window still matches the whole grid
    pad = int(4 * 6.0 + 20) + 1
    whole = low_confidence_trend(z, low, sig, 2.0, survey, 20.0)
    big = np.s_[:, 60 - pad : 60 + pad]
    part = low_confidence_trend(z[big], low[big], sig[big], 2.0, survey[big], 20.0)
    assert np.allclose(part[:, pad - 5 : pad + 5], whole[:, 55:65], atol=1e-9)


def test_coarse_compilations_count_as_low_confidence(tmp_path):
    from fishtopo.sources import bluetopo

    cols = ["value", "horizontal_uncert_fixed", "source_survey_id", "survey_date_start"]
    rows = [
        ["1", "5", "W00443_4m_MLLW_Xof4.upsampled", "2017-05-13"],
        ["2", "500", "GMRT_61m_BC24R26X", "2026-06-24"],
        ["3", "50", "B00018.interpolated", "1985-01-01"],
        ["4", "500", "H05395", "1934-01-01"],
    ]
    xml = "<PAMDataset><PAMRasterBand band='3'><GDALRasterAttributeTable>"
    xml += "".join(f"<FieldDefn><Name>{c}</Name></FieldDefn>" for c in cols)
    xml += "".join("<Row>" + "".join(f"<F>{v}</F>" for v in r) + "</Row>" for r in rows)
    xml += "</GDALRasterAttributeTable></PAMRasterBand></PAMDataset>"
    p = tmp_path / "t.aux.xml"
    p.write_text(xml)
    t = bluetopo.contributor_table(p, 1990, 100)
    assert [t[k].cls for k in (1, 2, 3, 4)] == [
        bluetopo.MODERN,
        bluetopo.CHART,
        bluetopo.OLD,
        bluetopo.OLD,
    ]
    assert t[1].survey == "W00443_4m_MLLW_Xof4" and t[3].survey == "B00018"
    assert t[2].h_uncert_m == 500
    assert bluetopo.contributor_table(p, 1990)[2].cls == bluetopo.MODERN


def test_topo_only_lidar_is_flagged(tmp_path):
    from fishtopo.sources import bluetopo

    cols = ["value", "horizontal_uncert_fixed", "source_survey_id", "survey_date_start"]
    rows = [
        ["1", "5", "west_coast_2016_el_nino_dem_J1337041tR46_C15", "2016-04-28"],
        ["2", "5", "ca2014_usace_ncmp_ca_dem_J1392745tR3_C0", "2014-06-01"],
    ]
    xml = "<PAMDataset><PAMRasterBand band='3'><GDALRasterAttributeTable>"
    xml += "".join(f"<FieldDefn><Name>{c}</Name></FieldDefn>" for c in cols)
    xml += "".join("<Row>" + "".join(f"<F>{v}</F>" for v in r) + "</Row>" for r in rows)
    xml += "</GDALRasterAttributeTable></PAMRasterBand></PAMDataset>"
    p = tmp_path / "t.aux.xml"
    p.write_text(xml)
    t = bluetopo.contributor_table(p, 1990, 100, ["west_coast_2016_el_nino"])
    assert t[1].topo_only and not t[2].topo_only
    assert t[1].cls == bluetopo.MODERN  # still modern on dry ground
    assert not bluetopo.contributor_table(p, 1990, 100)[1].topo_only


def test_topo_only_sea_surface_is_replaced():
    from fishtopo import build
    from fishtopo.sources import bluetopo

    # columns: 0–3 cliff (lidar, +20 m), 4–9 the lidar's flat sea surface (+0.5 m), 10–15 seabed
    # sloping from −2 to −7 m (another survey)
    z = np.zeros((5, 16))
    z[:, :4] = 20.0
    z[:, 4:10] = 0.5
    z[:, 10:] = -2.0 - np.arange(6)
    cid = np.where(np.arange(16) < 10, 1, 2)[None, :].repeat(5, 0)
    info = {
        1: bluetopo.Contributor(bluetopo.MODERN, 2016, "elnino", 5.0, True),
        2: bluetopo.Contributor(bluetopo.MODERN, 2019, "mb", 5.0),
    }
    cfg = {"sources": {"bluetopo": {"topo_only_below_m": 2.0}}}
    wet = build.topo_only_wet(cfg, z, cid, info)
    assert wet[:, 4:10].all() and not wet[:, :4].any() and not wet[:, 10:].any()
    out = build.topo_only_inpaint(z, wet, 2.0)
    row = out[2]
    # land seen as +2 m, so the strip runs from +2 down to −2 m, monotonic, no sheet
    assert np.all(np.diff(row[3:11]) < 0)
    assert row[4] < 2.0 and row[9] > -2.0
    np.testing.assert_array_equal(out[:, :4], z[:, :4])
    np.testing.assert_array_equal(out[:, 10:], z[:, 10:])
    # nothing flagged without the setting
    assert not build.topo_only_wet({"sources": {"bluetopo": {}}}, z, cid, info).any()


def test_rocks_next_to_the_sea_surface_stay():
    from fishtopo import build

    valid = np.ones((9, 9), dtype=bool)
    low = np.zeros((9, 9), dtype=bool)
    low[:, :3] = True  # an old survey
    wet = np.zeros((9, 9), dtype=bool)
    wet[:, 6:] = True  # topo-only lidar's sea surface
    low |= wet
    ext = build.low_confidence_extent(valid, low, wet)
    assert (
        ext[:, :5].all() and not ext[:, 5].any()
    )  # 2 px past the old survey, none past the sheet
    assert ext[:, 6:].all()


def test_steps_in_parts_are_the_same_steps():
    """Large regions are read in parts (ADR-057): no run of cells is lost or counted twice."""
    import numpy as np

    from fishtopo.level import boundary_steps, steps_in_parts

    rng = np.random.default_rng(1)
    lab = np.kron(rng.integers(0, 4, (9, 11)), np.ones((7, 6), int))
    z = rng.normal(size=lab.shape)
    a, b = boundary_steps(z, lab), steps_in_parts(z, lab, size=16)
    assert a.keys() == b.keys()
    for k in a:
        np.testing.assert_allclose(np.sort(a[k]), np.sort(b[k]))
