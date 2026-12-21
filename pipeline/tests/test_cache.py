import json
import os
import shutil

import numpy as np
import pytest
import rasterio
from shapely import LineString, MultiLineString, Point, box

from fishtopo import cache, contours
from fishtopo.build import block_inputs, block_key
from fishtopo.config import blocks, region


def _cfg(res=2.0):
    return {
        "work_crs": "EPSG:26910",
        "regions": {
            "t": {
                "bbox": [-122.54, 37.58, -122.52, 37.595],
                "resolution_m": res,
                "min_zoom": 10,
                "max_zoom": 16,
                "sources": ["csmp_a"],
            }
        },
        "priority": [{"source": "csmp_a"}, {"source": "other"}],
        "sources": {"csmp_a": {"vertical_datum": "NAVD88"}, "other": {"x": 1}},
        "feather_m": 60,
        "fill_tension_per_m2": 0.01,
        "fill_fade_m": 200,
        "min_class_fragment_m2": 200,
        "datum": {"method": "station_offset", "stations": []},
        "blocks": {"size_m": 500, "margin_m": 60, "workers": 4},
    }


def test_merge_config_only_what_the_merge_reads():
    cfg = _cfg()
    reg = region(cfg, "t")
    mc = cache.merge_config(cfg, reg)
    assert mc["priority"] == [
        {"source": "csmp_a"}
    ]  # other regions' sources don't count
    assert "other" not in mc["sources"]
    assert mc["blocks"] == {"size_m": 500, "margin_m": 60}  # workers: scheduling only
    cfg2 = _cfg()
    cfg2["blocks"]["workers"] = 1
    cfg2["sources"]["other"]["x"] = 2
    assert cache.digest(cache.merge_config(cfg2, reg)) == cache.digest(mc)


def test_changed_names_config_entries():
    a = {"code": "1", "config": {"feather_m": 60, "datum": {}}, "land": "x"}
    b = {"code": "1", "config": {"feather_m": 61, "datum": {}}, "land": "y"}
    assert cache.changed(a, b) == ["config.feather_m", "land"]
    assert cache.changed(None, b) == ["(no key)"]
    assert cache.changed(b, b) == []


def test_block_key_follows_inputs(tmp_path):
    cfg = _cfg()
    reg = region(cfg, "t")
    bl = blocks(reg, cfg["blocks"]["size_m"], cfg["blocks"]["margin_m"])
    f = tmp_path / "a.tif"
    f.write_bytes(b"x")
    land = box(0, 0, 1, 1)  # nowhere near: empty clip

    def key(b, files, checksums=None):
        return cache.digest(
            block_key(
                cfg, reg, b, {"csmp_a": files}, land, 0.01, tmp_path, checksums or {}
            )
        )

    k0 = key(bl[0], [f])
    assert key(bl[0], [f]) == k0  # stable
    assert key(bl[1], [f]) != k0  # another grid
    os.utime(f, ns=(1, 1))
    assert key(bl[0], [f]) != k0  # file touched
    # with a published checksum, mtime no longer matters
    k1 = key(bl[0], [f], {f: "abc"})
    os.utime(f, ns=(2, 2))
    assert key(bl[0], [f], {f: "abc"}) == k1


def test_block_inputs_keep_only_files_that_reach_the_block():
    reg = region(_cfg(), "t")
    bl = blocks(reg, 500, 60)
    g = bl[0].grid  # north-west block
    left, top = g.transform.c, g.transform.f
    near, far, unknown = "near", "far", "unknown"
    bounds = {
        near: (left - 1000, top - 100, left + 10, top + 1000),  # overlaps the corner
        far: (left + 5000, top - 9000, left + 6000, top - 8000),
        unknown: None,  # bounds couldn't be read: always kept
    }
    got = block_inputs({"s": [near, far, unknown], "coastline": ["c"]}, bounds, g)
    assert got == {"s": [near, unknown]}


def test_join_pieces_rejoins_lines_cut_at_a_block_edge():
    a = [(0.0, 0.0), (1.0, 0.3), (2.0, 0.5 + 1e-10)]
    b = [(2.0, 0.5), (3.0, 0.4)]
    c = [(9.0, 9.0), (10.0, 9.0)]
    out = contours.join_pieces([(10.0, a), (10.0, b), (10.0, c), (20.0, b)])
    lines = sorted((d, len(g.coords)) for d, g in out)
    assert lines == [(10.0, 2), (10.0, 4), (20.0, 2)]


@pytest.mark.skipif(shutil.which("gdal_contour") is None, reason="needs gdal_contour")
def test_block_contours_match_whole_region(tmp_path):
    """Contours traced per block (core + margin, clipped, joined) = contours of the whole grid."""
    reg = region(_cfg(), "t")
    yy, xx = np.mgrid[: reg.height, : reg.width]
    rng = np.random.default_rng(1)
    z = -5 - 0.02 * xx - 0.01 * yy + 1.5 * np.sin(xx / 17) * np.cos(yy / 23)
    z += 0.2 * rng.normal(size=z.shape)
    z[:40, :60] = np.nan  # some land
    dem = tmp_path / "dem.tif"
    with rasterio.open(
        dem, "w", driver="GTiff", width=reg.width, height=reg.height, count=1,
        dtype="float64", crs=reg.crs, transform=reg.transform, nodata=np.nan,
    ) as d:  # fmt: skip
        d.write(z, 1)
    sigma, interval = 4.0, 3.0

    # whole region, as the build did before ADR-028
    (whole,) = blocks(reg, 1e6, 0)
    ref = contours.block_lines(dem, reg, whole, sigma, interval, tmp_path / "w")
    ref = contours.join_pieces(ref)

    pieces = []
    bl = blocks(reg, 500, 60)
    assert len(bl) > 4
    for b in bl:
        pieces += contours.block_lines(dem, reg, b, sigma, interval, tmp_path / "b")
    got = contours.join_pieces(json.loads(json.dumps(pieces)))  # as stored on disk

    assert len(pieces) > len(got)  # some lines did cross block edges
    assert sorted(d for d, _ in got) == sorted(d for d, _ in ref)
    for d in {d for d, _ in ref}:
        r = MultiLineString([g for dd, g in ref if dd == d])
        g_ = MultiLineString([g for dd, g in got if dd == d])
        assert abs(r.length - g_.length) < 1e-3
        for line in g_.geoms:
            assert max(r.distance(Point(p)) for p in line.coords) < 2e-3
    assert all(isinstance(g, LineString) for _, g in got)


def test_key_ignores_sources_that_do_not_reach_the_block(tmp_path):
    """A source added for a new stage leaves the blocks already built alone (ADR-057)."""
    cfg = _cfg()
    reg = region(cfg, "t")
    b = blocks(reg, 500, 60)[0]
    f = tmp_path / "a.tif"
    f.write_bytes(b"x")

    def key(cfg, inputs):
        return cache.digest(
            block_key(
                cfg, region(cfg, "t"), b, inputs, box(0, 0, 1, 1), 0.01, tmp_path, {}
            )
        )

    grown = _cfg()
    grown["regions"]["t"]["sources"] = ["csmp_a", "other"]
    k = key(cfg, {"csmp_a": [f]})
    assert key(grown, {"csmp_a": [f], "other": []}) == k
    assert key(grown, {"csmp_a": [f], "other": [f]}) != k
