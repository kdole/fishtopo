"""USACE lidar grids: onto the lattice, boxes cut (ADR-053); in the merge they beat BlueTopo."""

import numpy as np
import rasterio
from affine import Affine

from fishtopo import merge
from fishtopo.sources import usace


def test_to_level_lattice_boxes_and_holes(tmp_path):
    d = 9e-6
    z = np.full((200, 200), -3.0, "float32")
    z[:, 100:] = 1.0
    z[:20] = -9999999.0  # not measured
    src = tmp_path / "a.tif"
    t = Affine(d, 0, -122.41, 0, -d, 37.30)
    with rasterio.open(src, "w", driver="GTiff", height=200, width=200, count=1,
                       dtype="float32", crs="EPSG:4269", transform=t, nodata=-9999999.0) as f:  # fmt: skip
        f.write(z, 1)
    # exclude the eastern quarter
    s = {"out_level": [2.0, 0.0], "exclude": [[-122.41 + 150 * d, 37.0, -122.0, 38.0]]}
    usace.to_level(src, tmp_path / "b.tif", s)
    with rasterio.open(tmp_path / "b.tif") as f:
        a = f.read(1)
        assert f.res == (2.0, 2.0) and f.transform.c % 2 == 0 and f.transform.f % 2 == 0
        assert f.crs.to_epsg() == 26910
    v = a[np.isfinite(a)]
    assert abs(v.min() + 3) < 1e-4 and abs(v.max() - 1) < 1e-4
    area = v.size * 4  # 180 rows x 150 columns of about 1.0 x 0.8 m
    assert 0.9 < area / (180 * 150 * 0.999 * 0.797) < 1.1
    s["areas"] = [[-122.41, 37.0, -122.41 + 50 * d, 38.0]]
    usace.to_level(src, tmp_path / "c.tif", s)
    with rasterio.open(tmp_path / "c.tif") as f:
        c = f.read(1)
    assert np.nanmax(c) < -2.9 and 0 < np.isfinite(c).sum() < v.size / 2


def test_measured_seabed_replaces_a_wave():
    low = np.full((30, 30), -2.0)
    low[14:16, 14:16] = 2.5  # wave crest taken as ground
    lidar = np.full((30, 30), np.nan)
    lidar[8:22, 8:22] = -2.6
    out, _ = merge.feather_merge([lidar, low], 5.0, 0.01)
    assert out.max() < -1.5
    assert merge.source_class("usace_2014") == 6
