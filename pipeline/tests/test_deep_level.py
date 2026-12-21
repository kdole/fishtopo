"""The 16 m level (ADR-056): fills at the data's own level, cell size per pixel, data edges."""

from dataclasses import replace

import numpy as np
import pytest
from affine import Affine

from fishtopo import build, contours, stack
from fishtopo.config import load_config, region


@pytest.fixture
def cfg():
    c = load_config()
    c["regions"]["pedro-point"]["coarse_levels"] = [[2.0, 0.0], [4.0, 2.0], [16.0, 8.0]]
    c["regions"]["pedro-point"]["sources"] = ["bluetopo"]
    return c


def _grid(cfg, res, off, n=40):
    reg = region(cfg, "pedro-point")
    t = Affine(res, 0, 544000 + off, 0, -res, 4162000 + off)
    return replace(reg, res=res, width=n, height=n, transform=t)


def _fill(cfg, monkeypatch, res, off, data_res, data_off):
    """`merge_block` of low-confidence water only: trend −10 m with a shoal at −3, over a coarser
    result that lost the shoal."""
    g = _grid(cfg, res, off)
    trend = np.full(g.shape, -10.0)
    trend[20, 20] = -3.0
    layers = {
        ("bluetopo", None, 0, 0): np.full(g.shape, np.nan),
        ("bluetopo_trend", None, 0, 0): trend,
        ("bluetopo_class", None, 0, 0): np.full(g.shape, 3.0),
    }

    def normalize(c, reg, fetched, offsets, *_):
        offsets["bluetopo"] = np.full(g.shape, data_off)
        return layers, {"bluetopo": np.full(g.shape, data_res)}

    monkeypatch.setattr(build, "normalize", normalize)
    return build.merge_block(cfg, g, {}, 0.0, prior=np.full(g.shape, -10.0))


def test_shoal_in_4m_data_survives_a_16m_base(cfg, monkeypatch):
    r = _fill(cfg, monkeypatch, 4.0, 2.0, 4.0, 2.0)
    assert r["dem_full"][20, 20] == pytest.approx(-3.0)
    assert (r["need"] == 4.0).all() and (r["cell"] == 4.0).all()


def test_levels_finer_than_the_data_start_from_the_coarser_result(cfg, monkeypatch):
    r = _fill(cfg, monkeypatch, 2.0, 0.0, 4.0, 2.0)
    assert r["dem_full"][20, 20] == pytest.approx(-10.0)
    r = _fill(cfg, monkeypatch, 4.0, 2.0, 16.0, 8.0)
    assert r["dem_full"][20, 20] == pytest.approx(-10.0)
    assert (r["need"] == 16.0).all()


def test_cell_size_follows_each_pixels_tile(cfg, tmp_path, monkeypatch):
    """A 4 m tile beside a 16 m one, whatever their order."""
    g = _grid(cfg, 4.0, 2.0)
    paths = []
    for name, res, off, x0 in (("deep", 16.0, 8.0, 0), ("fine", 4.0, 2.0, 80)):
        n = int(80 / res) + (2 if res == 16 else 0)
        t = Affine(res, 0, 544000 + off + x0, 0, -res, 4162016 + off)
        tg = replace(g, res=res, transform=t, width=n, height=int(240 / res))
        p = tmp_path / f"{name}.tif"
        build.write_tif(p, tg, np.full(tg.shape, -50.0 - res))
        paths.append(p)
    warp = build._warp
    monkeypatch.setattr(
        build,
        "_warp",
        lambda p, band, *a: warp(p, 1, *a) * (1 if band == 1 else 0) + (band == 3),
    )
    monkeypatch.setattr(build.bluetopo, "contributor_table", lambda *_: {})
    for order in (paths, paths[::-1]):
        z, *_, tile = build._bluetopo_on(cfg, g, order)
        deep = tile == order.index(paths[0])
        fine = tile == order.index(paths[1])
        assert deep[:, 5].all() and fine[:, 25].all()
        assert (z[fine] == -54).all() and (z[deep] == -66).all()


def test_reader_keeps_a_finer_level_that_has_nothing_below(tmp_path):
    cfg = load_config()
    g = _grid(cfg, 4.0, 2.0, 30)
    a = np.full(g.shape, -7.0)
    a[:, 20:] = np.nan
    build.write_tif(tmp_path / "blocks/4m/dem_mllw_full/000_000.tif", g, a)
    c = replace(_grid(cfg, 16.0, 8.0, 10))
    z = np.full(c.shape, -9.0)
    z[:, 3:] = np.nan  # ends before the finer level does
    build.write_tif(tmp_path / "blocks/16m/dem_mllw_full/000_000.tif", c, z)
    build.mosaic(tmp_path, [(4.0, 2.0), (16.0, 8.0)])
    t = Affine(6, 0, g.transform.c, 0, -6, g.transform.f - 24)
    r = stack.read(tmp_path, "dem_full", g.crs, t, (4, 20))
    assert (r[:, :13] == -7).all()
    assert r[0, 13] == -7  # partly covered (78–84 m of 80), nothing under it
    assert np.isnan(r[:, 14:]).all()


def test_contour_ends_pair_within_four_cells_of_the_coarser_block():
    cfg = load_config()
    reg = region(cfg, "pedro-point")
    b = build.blocks(reg, 1000, 100)
    row = [x for x in b if x.row == 0][:3]
    res = {(0, 0): 1.0, (0, 1): 4.0, (0, 2): 16.0}
    assert [e[4] for e in contours.level_edges(reg, row, res)] == [16.0, 64.0]
