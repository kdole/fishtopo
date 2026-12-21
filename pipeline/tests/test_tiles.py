"""Blocked tile rendering (ADR-020): same tiles as rendering each zoom whole."""

import numpy as np
from pmtiles.reader import MmapSource, all_tiles
from scipy.ndimage import uniform_filter

from fishtopo import tiles


def _render(z, tr, shape, px):
    # Pattern from absolute map coordinates, then a 5×5 neighbourhood filter (like hillshade):
    # block edges would show unless the margin covers the filter.
    rows, cols = np.mgrid[0 : shape[0], 0 : shape[1]]
    x, y = tr @ (cols + 0.5, rows + 0.5)
    v = np.sin(x / 37.0) * np.cos(y / 23.0) * 100 + 128
    v = uniform_filter(v, 5, mode="nearest")
    g = np.clip(v, 0, 255).astype("uint8")
    return np.dstack([g, g, g])


def _read(path):
    with path.open("rb") as f:
        return dict(all_tiles(MmapSource(f)))


def test_blocks_match_whole_zoom(tmp_path):
    bbox = (-122.53, 37.58, -122.49, 37.62)  # several tiles at z15
    kw = {
        "zooms": range(14, 16),
        "size": 64,
        "render": _render,
        "fmt": "png",
        "quality": 0,
        "metadata": {},
    }
    whole, blocked = tmp_path / "whole.pmtiles", tmp_path / "blocked.pmtiles"
    tiles.write_pyramid(whole, bbox, block_tiles=1000, margin_px=8, **kw)
    tiles.write_pyramid(blocked, bbox, block_tiles=2, margin_px=8, **kw)
    a, b = _read(whole), _read(blocked)
    assert len(a) > 4 and a.keys() == b.keys()
    assert all(a[k] == b[k] for k in a)


def test_want_writes_only_picked_tiles(tmp_path):
    bbox = (-122.53, 37.58, -122.49, 37.62)
    kw = {
        "zooms": range(15, 16),
        "size": 64,
        "render": _render,
        "fmt": "png",
        "quality": 0,
        "metadata": {},
    }
    full, part = tmp_path / "full.pmtiles", tmp_path / "part.pmtiles"
    tiles.write_pyramid(full, bbox, block_tiles=2, **kw)
    a = _read(full)
    picked = set(sorted(a)[::3])
    tiles.write_pyramid(
        part, bbox, block_tiles=2, want=lambda z, x, y: (z, x, y) in picked, **kw
    )
    b = _read(part)
    assert b.keys() == picked and all(a[k] == b[k] for k in b)


def test_tile_fractions(tmp_path):
    import rasterio
    from affine import Affine

    # Web-Mercator raster covering exactly the 2×2 tiles at z1 x0..1, y0..1 = whole world; left half 1.
    p = tmp_path / "c.tif"
    v = np.full((64, 64), 2.0)
    v[:, :32] = 1.0
    v[:8, :8] = np.nan
    prof = {
        "driver": "GTiff",
        "width": 64,
        "height": 64,
        "count": 1,
        "dtype": "float64",
        "crs": "EPSG:3857",
        "transform": Affine(
            2 * tiles.HALF / 64, 0, -tiles.HALF, 0, -2 * tiles.HALF / 64, tiles.HALF
        ),
    }
    with rasterio.open(p, "w", **prof) as d:
        d.write(v, 1)
    f = tiles.tile_fractions(
        p, (-179.9, -85, 179.9, 85), 1, lambda c: c <= 1.0, samples=16
    )
    assert f[(1, 0)] == 0 and f[(1, 1)] == 0
    assert f[(0, 1)] == 1
    assert (
        abs(f[(0, 0)] - (1 - 1 / 16)) < 1e-9
    )  # NaN corner (8×8 of 32×32) counts as false


def test_tile_fractions_in_blocks_and_only_wanted_tiles():
    # A source that is a function of position: block-wise sampling must give the same shares.
    def source(tr, shape):
        r, c = np.mgrid[: shape[0], : shape[1]]
        x, y = tr * (c + 0.5, r + 0.5)
        return np.sin(x / 3e3) + np.cos(y / 5e3)

    bbox = (-122.6, 37.5, -122.4, 37.7)
    z = 14
    whole = tiles.tile_fractions(
        source, bbox, z, lambda v: v > 0.3, 8, block_tiles=10**6
    )
    blocked = tiles.tile_fractions(source, bbox, z, lambda v: v > 0.3, 8, block_tiles=3)
    assert whole == blocked and 0 < np.mean(list(whole.values())) < 1
    want = set(list(whole)[::5])
    calls = []

    def counted(tr, shape):
        calls.append(shape)
        return source(tr, shape)

    some = tiles.tile_fractions(counted, bbox, z, lambda v: v > 0.3, 8, want, 3)
    assert some == {k: whole[k] for k in want}
    assert all(s[0] <= 3 * 8 and s[1] <= 3 * 8 for s in calls)  # one block at a time
    calls.clear()
    assert tiles.tile_fractions(counted, bbox, z, lambda v: v > 0.3, 8, set(), 3) == {}
    assert not calls  # nothing wanted: nothing sampled


def test_workers_write_the_same_file(tmp_path):
    bbox = (-122.53, 37.58, -122.49, 37.62)
    one, two = tmp_path / "one.pmtiles", tmp_path / "two.pmtiles"
    args = (bbox, range(13, 16), 64, _render, "png", 0, {})
    a = tiles.write_pyramid(one, *args, block_tiles=2)
    b = tiles.write_pyramid(two, *args, block_tiles=2, workers=2)
    assert a == b and a[15][0] > 4
    assert one.read_bytes() == two.read_bytes()


def test_low_zoom_blocks_are_limited_by_their_width():
    bbox = (-123.0, 37.0, -122.0, 38.0)
    tile_m = 2 * tiles.HALF / 2**12
    fits = [b for b in tiles.tile_blocks(bbox, 12, 64, 2)]
    assert max(b.nx for b in fits) == 2 and tile_m < 10_000
