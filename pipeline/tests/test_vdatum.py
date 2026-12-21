"""VDatum inside a bay, the stations' field outside (ADR-058); per-block cuts of both (ADR-057)."""

import zipfile
from dataclasses import replace

import numpy as np
import pytest
import shapely
from affine import Affine
from pyproj import Transformer

from fishtopo import datum
from fishtopo.build import clip
from fishtopo.config import region

LAT0, LON0, STEP, N = 37.5, -122.5, 0.001, 200
GEOID = 0.8  # what `tss` is off by


def _gtx(a):
    return (
        np.array([LAT0, LON0 + 360, STEP, STEP], ">f8").tobytes()
        + np.array(a.shape, ">i4").tobytes()
        + np.where(np.isnan(a), -88.8888, a).astype(">f4").tobytes()
        + b"\0\0\0\0"
    )


@pytest.fixture
def field(tmp_path):
    """MLLW − NAVD88 falling 0.5 m from north to south in the package's box, 0 in `base`."""
    truth = np.repeat(np.linspace(-0.5, 0.0, N)[:, None], N, axis=1)
    tss = np.full((N, N), -0.2)
    mllw = truth - GEOID + tss
    mllw[:, 150:] = np.nan  # not covered: the eastern quarter
    p = tmp_path / "x.zip"
    with zipfile.ZipFile(p, "w") as z:
        z.writestr("x/x_mllw.gtx", _gtx(mllw))
        z.writestr("x/x_tss.gtx", _gtx(tss))
    st = [
        {"lat": LAT0 + r * STEP, "lon": LON0 + 50 * STEP, "mllw_minus_navd88_m": truth[r, 0] + e}
        for r, e in ((20, 0.02), (100, -0.02), (180, 0.0))
    ]  # fmt: skip
    base = datum.OffsetGrid(
        np.zeros((200, 200)), Affine(250, 0, 520000, 0, -250, 4190000), "EPSG:26910"
    )
    base.inner = datum.vdatum_offset(p, st, base, 100, 2000)
    return base


def _grid(lon, lat, n=8, res=10.0):
    cfg = {
        "work_crs": "EPSG:26910",
        "regions": {"t": {"bbox": [lon, lat, lon + 0.001, lat + 0.001], "resolution_m": res,
                          "min_zoom": 1, "max_zoom": 1, "sources": []}},
    }  # fmt: skip
    return replace(region(cfg, "t"), width=n, height=n)


def test_vdatum_counts_in_the_bay_and_fades_out(field):
    mid = field.on(_grid(LON0 + 0.05, LAT0 + 0.05))
    assert np.allclose(mid, -0.5 + 0.5 * 50 / (N - 1), atol=0.01)
    just_out = field.on(
        _grid(LON0 + 0.161, LAT0 + 0.05)
    ).mean()  # ~900 m past its cells
    assert -0.375 * 0.7 < just_out < -0.375 * 0.3
    assert np.allclose(field.on(_grid(LON0 + 0.19, LAT0 + 0.05)), 0.0, atol=1e-3)


def test_a_block_cut_of_the_field_gives_the_same_values(field):
    for lon in (0.05, 0.149, 0.161, 0.19, 0.25):
        g = _grid(LON0 + lon, LAT0 + 0.05, n=40)
        x, y = g.transform.c, g.transform.f
        part = field.clip((x - 100, y - 500, x + 500, y + 100))
        np.testing.assert_allclose(part.on(g), field.on(g), atol=1e-12)
        assert part.values.size < field.values.size


def test_clip_is_the_intersection():
    ring = shapely.Point(0, 0).buffer(100).difference(shapely.Point(0, 0).buffer(40))
    shapely.prepare(ring)
    for b in ((-10, -10, 10, 10), (60, -5, 70, 5), (30, -5, 50, 5), (200, 0, 210, 5)):
        got = clip(ring, b)
        assert got.symmetric_difference(ring.intersection(shapely.box(*b))).area < 1e-9


def test_gtx_longitudes_wrap():
    a, lat0, lon0, dlat, dlon = datum.read_gtx(_gtx(np.zeros((3, 4))))
    assert a.shape == (3, 4)
    assert (lat0, round(lon0, 6), dlat, dlon) == (LAT0, LON0, STEP, STEP)
    x, _ = Transformer.from_crs("EPSG:4326", "EPSG:26910", always_xy=True).transform(
        lon0, lat0
    )
    assert 540000 < x < 550000
