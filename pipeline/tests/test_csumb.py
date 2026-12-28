import zipfile

import numpy as np
import rasterio
from affine import Affine

from fishtopo.sources import csumb


def test_grid_moves_onto_the_lattice_unresampled(tmp_path):
    z = np.arange(12, dtype="float32").reshape(3, 4) - 50
    z[0, 0] = -9999
    with rasterio.open(
        tmp_path / "g.tif", "w", driver="GTiff", width=4, height=3, count=1, dtype="float32",
        crs="EPSG:32610", transform=Affine(2, 0, 1001.9, 0, -2, 5000.04), nodata=-9999,
    ) as d:  # fmt: skip
        d.write(z, 1)
    with zipfile.ZipFile(tmp_path / "g.zip", "w") as f:
        f.write(tmp_path / "g.tif", "Grids/g.tif")
    out = csumb.to_lattice(tmp_path / "g.zip", "Grids/g.tif", tmp_path / "o.tif")
    with rasterio.open(out) as d:
        assert (d.transform.c, d.transform.f, d.crs.to_epsg()) == (1002, 5000, 26910)
        got = d.read(1)
    assert np.isnan(got[0, 0]) and np.array_equal(got.ravel()[1:], z.ravel()[1:])


def grid(path, z, t):
    with rasterio.open(
        path / "g.tif", "w", driver="GTiff", width=z.shape[1], height=z.shape[0], count=1,
        dtype="float32", crs="EPSG:32610", transform=t, nodata=-9999,
    ) as d:  # fmt: skip
        d.write(z.astype("float32"), 1)
    with zipfile.ZipFile(path / "g.zip", "w") as f:
        f.write(path / "g.tif", "g.tif")
    return path / "g.zip"


def test_edge_offset_puts_it_on_a_levels_lattice(tmp_path):
    z = np.full((3, 4), -5.0)
    src = grid(tmp_path, z, Affine(4, 0, 1001.0, 0, -4, 5001.3))
    with rasterio.open(csumb.to_lattice(src, "g.tif", tmp_path / "o.tif", 2)) as d:
        assert (d.transform.c, d.transform.f) == (1002, 5002) and d.shape == (3, 4)


def test_cells_not_whole_metres_dont_drift(tmp_path):
    """Point Cabrillo's cells are 0.9995 m: taken as 1 m the far end would be metres off."""
    r, n = 0.9995, 4000
    x = 1000.3 + (np.arange(n) + 0.5) * r
    z = np.tile(-x / 100, (8, 1))  # depth = easting
    src = grid(tmp_path, z, Affine(r, 0, 1000.3, 0, -r, 5000))
    with rasterio.open(csumb.to_lattice(src, "g.tif", tmp_path / "o.tif", 0.5)) as d:
        assert d.res == (1, 1) and d.transform.c % 1 == 0.5
        got = d.read(1)[3]
        at = d.transform.c + np.arange(d.width) + 0.5
    ok = np.isfinite(got)
    assert ok.sum() > 3990 and np.abs(got[ok] + at[ok] / 100).max() < 0.002


def test_only_small_enclosed_holes_are_filled():
    z = np.full((40, 40), -50, "float32")
    z[:, 20:] = -60
    z[5:7, 5:7] = np.nan  # small, enclosed
    z[20:30, 5:15] = np.nan  # too big
    z[0:2, 30] = np.nan  # open to the outside
    out = csumb.fill_holes(z, 9)
    assert np.allclose(out[5:7, 5:7], -50, atol=0.5)
    assert np.isnan(out[20:30, 5:15]).all() and np.isnan(out[0:2, 30]).all()
    data = ~np.isnan(z)
    assert np.array_equal(out[data], z[data])
