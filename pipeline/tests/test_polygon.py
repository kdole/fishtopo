"""Polygon regions (ADR-020): the region's grid, which blocks build, outputs cut to the polygon, tiles
over it."""

import numpy as np
import pytest
from pyproj import Transformer
from shapely import ops
from shapely.geometry import box

from fishtopo import build, tiles
from fishtopo.config import blocks, region

# ~2.2 × 1.8 km box; the polygon is its south-west triangle.
W, S, E, N = -122.54, 37.58, -122.515, 37.596
TRI = [[W, S], [E, S], [W, N]]


def _cfg(**r):
    base = {"resolution_m": 2.0, "min_zoom": 10, "max_zoom": 16, "sources": []}
    return {
        "work_crs": "EPSG:26910",
        "regions": {"t": {**base, **r}},
        "blocks": {"size_m": 500, "margin_m": 60, "skip_pad_m": 50},
    }


def test_polygon_gives_the_bbox_and_closes_the_ring():
    reg = region(_cfg(polygon=TRI), "t")
    assert reg.bbox == (W, S, E, N)
    assert reg.polygon[0] == reg.polygon[-1] and len(reg.polygon) == 4
    # same grid as the box region over the polygon's bounds
    boxed = region(_cfg(bbox=[W, S, E, N]), "t")
    assert (reg.transform, reg.shape) == (boxed.transform, boxed.shape)
    assert reg.area_lonlat().area == pytest.approx(box(W, S, E, N).area / 2)


def test_polygon_must_lie_in_a_given_bbox():
    with pytest.raises(ValueError):
        region(_cfg(polygon=TRI, bbox=[W, S, E - 0.01, N]), "t")


def _land_east():
    """Land east of the box's middle, in lon/lat."""
    mid = (W + E) / 2
    return box(mid, S - 0.01, E + 0.01, N + 0.01)


def _block_boxes(reg, bl):
    t = Transformer.from_crs(reg.crs, "EPSG:4326", always_xy=True)
    out = []
    for b in bl:
        g = b.core_grid
        x0, y1 = g.transform.c, g.transform.f
        out.append(
            ops.transform(
                t.transform, box(x0, y1 - g.height * g.res, x0 + g.width * g.res, y1)
            )
        )
    return out


def test_blocks_outside_the_polygon_or_on_land_are_skipped():
    cfg = _cfg(polygon=TRI)
    reg = region(cfg, "t")
    land = _land_east()
    kept, skipped = build.region_blocks(cfg, reg, land)

    all_ = blocks(reg, 500, 60)
    assert len(kept) + skipped == len(all_) and 0 < len(kept) < len(all_)
    sea = reg.area_lonlat().difference(land)
    names = {(b.row, b.col) for b in kept}
    for b, bx in zip(all_, _block_boxes(reg, all_)):
        # a block is kept iff the sea in the polygon comes within the pad (50 m ≈ 0.0006°) of its core
        d = bx.distance(sea)
        if d == 0:
            assert (b.row, b.col) in names
        elif d > 0.001:
            assert (b.row, b.col) not in names
    # a box region keeps the blocks with sea, skips the all-land ones
    cfgb = _cfg(bbox=[W, S, E, N])
    regb = region(cfgb, "t")
    kb, sb = build.region_blocks(cfgb, regb, land)
    assert sb > 0 and len(kb) > len(kept)


def test_outputs_are_cut_to_the_polygon():
    cfg = _cfg(polygon=TRI)
    reg = region(cfg, "t")
    (b,) = blocks(reg, 1e6, 0)
    t = Transformer.from_crs("EPSG:4326", reg.crs, always_xy=True)
    land_work = ops.transform(
        t.transform, box(W - 1, N + 1, W - 0.9, N + 1.1)
    )  # none here

    def merge_at(g, prior):
        z = np.full(g.shape, -10.0)
        return {
            "dem_full": z,
            "class": np.full(g.shape, 1, "uint8"),
            "cell": np.full(g.shape, 2.0),
            "filled": np.zeros(g.shape, bool),
            "need": np.full(g.shape, 2.0),
        }

    (out,), fin = build.block_outputs(
        cfg, reg, b, [b.grid], merge_at, land_work, reg.area_work()
    )
    g, arrs = out
    inside = ~build.water_mask(reg.area_work(), g)
    assert 0.4 < inside.mean() < 0.6
    assert np.isnan(arrs["dem_full"][~inside]).all()
    assert (arrs["dem_full"][inside] == -10).all()
    assert (arrs["class"][~inside] == 0).all() and (arrs["class"][inside] == 1).all()
    assert np.isnan(arrs["cell"][~inside]).all()
    assert (fin["water"] == inside).all()
    # without a polygon nothing is cut
    (out2,), _ = build.block_outputs(cfg, reg, b, [b.grid], merge_at, land_work)
    assert not np.isnan(out2[1]["dem_full"]).any()


def test_tiles_touching_the_polygon():
    reg = region(_cfg(polygon=TRI), "t")
    z = 16
    x0, y0, x1, y1 = tiles.tile_range(reg.bbox, z)
    got = tiles.tiles_touching(reg.area_lonlat(), reg.bbox, z)
    every = {(x, y) for x in range(x0, x1 + 1) for y in range(y0, y1 + 1)}
    assert got <= every and len(every) / 2 <= len(got) < len(every)
    assert (x0, y1) in got  # south-west corner
    assert (x1, y0) not in got  # north-east corner


def test_contours_and_relief_alpha_are_cut_at_the_polygon():
    from shapely.geometry import LineString

    from fishtopo import contours

    area = box(0, 0, 10, 10)
    lines = [
        (10.0, LineString([(-5, 5), (15, 5)])),
        (20.0, LineString([(1, 1), (2, 2)])),
    ]
    lines.append((30.0, LineString([(20, 20), (30, 30)])))  # outside: dropped
    got = contours.clip_lines(lines, area)
    assert [d for d, _ in got] == [10.0, 20.0]
    assert got[0][1].length == pytest.approx(10) and got[1][1] is lines[1][1]

    # alpha: zero outside the polygon, unchanged well inside it, in between along the edge
    reg = region(_cfg(polygon=TRI), "t")
    tr, shape, _, _ = tiles.zoom_grid(reg.bbox, 14, 64)
    a = tiles.inside_alpha(
        tiles.to_mercator(reg.area_lonlat(), True), np.full(shape, 255, "uint8"), tr
    )
    t = Transformer.from_crs("EPSG:4326", "EPSG:3857", always_xy=True)

    def px(lon, lat):
        c, r = ~tr * t.transform(lon, lat)
        return int(r), int(c)

    assert a[px(W + 0.003, S + 0.003)] == 255 and a[px(E - 0.003, N - 0.003)] == 0
    assert ((a > 0) & (a < 255)).any()
