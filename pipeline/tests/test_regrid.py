import numpy as np
import rasterio
from pyproj import Transformer
from rasterio.transform import Affine

from fishtopo.sources import regrid
from fishtopo.sources.csmp import restored
from fishtopo.sources.regrid import fill_holes, original_cells, restore

VIA = "+proj=pipeline +step +inv +proj=utm +zone=10 +ellps=GRS80 +step +proj=webmerc +ellps=WGS84"
HOW = {"via": VIA, "via_m": 2.0, "via_at": [0.95, 0.935], "cells_at": [0.81, 0.36]}
CORNER = (593501.0, 4047001.0)


def sea(n):
    y, x = np.mgrid[:n, :n]
    return -20 - 0.08 * y - 0.03 * x + 0.3 * np.sin(x / 9) * np.cos(y / 11)


def published(z):
    """`z` resampled by nearest neighbour to 2 m web Mercator and back, as the survey was."""
    n = len(z)
    y, x = np.mgrid[:n, :n] + 0.5
    col, row, _ = original_cells(
        CORNER[0] + 2 * x, CORNER[1] - 2 * y, CORNER, 2.0,
        Transformer.from_pipeline(VIA), 2.0, HOW["via_at"], HOW["cells_at"], 0,
    )  # fmt: skip
    ok = (row >= 0) & (row < n) & (col >= 0) & (col < n)
    return np.where(ok, z[row.clip(0, n - 1), col.clip(0, n - 1)], np.nan).astype("float32")  # fmt: skip


def test_values_go_back_to_their_cells():
    z = sea(300)
    bad = published(z)
    assert (np.diff(bad, axis=0) == 0).mean() > 0.2  # rows stored twice
    out = restore(bad, CORNER, 2.0, **HOW)
    m = np.s_[5:-5, 5:-5]
    assert np.nanstd((bad - z)[m]) > 0.03
    assert np.abs(out - z)[m].max() < 0.01
    assert (np.abs(out - z)[m] < 1e-5).mean() > 0.6  # true values, not smoothed


def test_tiles_leave_no_seam(monkeypatch):
    bad = published(sea(300))
    whole = restore(bad, CORNER, 2.0, **HOW)
    monkeypatch.setattr(regrid, "TILE", 100)
    np.testing.assert_allclose(restore(bad, CORNER, 2.0, **HOW), whole, atol=1e-3)


def test_gaps_in_the_survey_stay_empty():
    bad = published(sea(200))
    bad[60:120, 70:130] = np.nan
    out = restore(bad, CORNER, 2.0, **HOW)
    assert np.isnan(out[64:116, 74:126]).all()
    assert np.isfinite(out[10:50, 10:190]).all()


def test_fill_keeps_a_slope():
    y, x = np.mgrid[:60, :60]
    z = (0.5 * y - 0.2 * x).astype("float32")
    q = z.copy()
    q[::4] = np.nan
    q[:, ::9] = np.nan
    out = fill_holes(q, np.ones(z.shape, bool))
    assert np.abs(out - z)[4:-4, 4:-4].max() < 0.02


def test_restored_file_lies_on_whole_cells(tmp_path):
    src = tmp_path / "a.tif"
    z = published(sea(128))
    with rasterio.open(
        src, "w", driver="GTiff", width=128, height=128, count=1, dtype="float32",
        crs="EPSG:26910", transform=Affine(2, 0, CORNER[0], 0, -2, CORNER[1]), nodata=-3.4028235e38,
    ) as d:  # fmt: skip
        d.write(np.where(np.isnan(z), -3.4028235e38, z).astype("float32"), 1)
    out = restored(src, HOW)
    with rasterio.open(out) as s:
        assert (s.transform.c % 2, s.transform.f % 2) == (0, 0)
        assert abs(s.transform.c - (CORNER[0] + 1.62)) <= 1
        assert abs(s.transform.f - (CORNER[1] - 0.72)) <= 1
    assert restored(src, HOW) == out
