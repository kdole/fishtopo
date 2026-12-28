"""NOAA's merged topobathy tiles (ADR-090): read from the mosaic file, averaged, land and specks out."""

import numpy as np
import pytest
import rasterio
from affine import Affine

from fishtopo import merge
from fishtopo.sources import noaa_topobathy as nt

VRT = """<VRTDataset><GeoTransform> 3.69e+05, 1.0000000000000679e+00, 0, 4.6515e+06, 0, -1.0000000000000888e+00</GeoTransform>
<ComplexSource><SourceFilename relativeToVRT="1">./a/b/T1.tif</SourceFilename><SrcRect xOff="0" yOff="0" xSize="1500" ySize="1500" />
<DstRect xOff="1500" yOff="3000" xSize="1500" ySize="1500" /></ComplexSource></VRTDataset>"""
S = {"out_level": [2.0, 0.0], "max_elev_m": -1.5, "min_area_m2": 40}


def test_tiles_from_the_mosaic_file():
    assert nt.tiles(VRT) == {"a/b/T1.tif": (370500, 4647000, 372000, 4648500)}


def tile(path, z, x=600000):
    with rasterio.open(path, "w", driver="GTiff", height=z.shape[0], width=z.shape[1],
                       count=1, dtype="float32", crs="EPSG:26910",
                       transform=Affine(1, 0, x, 0, -1, 4000000), nodata=-9999) as f:  # fmt: skip
        f.write(z.astype("float32"), 1)


def test_to_level(tmp_path):
    z = np.full((40, 40), -9999.0)
    z[:20, :20] = -10
    z[0, 0] = -14
    z[4:8, 4:8] = 3  # a rock above water: a hole
    z[30:32, 30:32] = -10  # 4 m2 speck inside the tile
    z[38:, 38:] = -10  # as small, but at the edge: may go on next door
    tile(tmp_path / "a.tif", z)
    nt.to_level(tmp_path / "a.tif", tmp_path / "b.tif", S)
    with rasterio.open(tmp_path / "b.tif") as f:
        a = f.read(1)
        assert f.res == (2, 2) and (f.transform.c, f.transform.f) == (600000, 4000000)
    assert a.shape == (20, 20) and a[0, 0] == -11 and a[0, 1] == -10
    assert np.isnan(a[2:4, 2:4]).all() and np.isnan(a[15, 15]) and a[19, 19] == -10
    assert np.isfinite(a).sum() == 100 - 4 + 1


def test_off_lattice_refused(tmp_path):
    tile(tmp_path / "a.tif", np.zeros((40, 40)), x=600001)
    with pytest.raises(ValueError, match="lattice"):
        nt.to_level(tmp_path / "a.tif", tmp_path / "b.tif", S)


def test_class_codes():
    assert merge.source_class("usgs_sfbay") == 7
    assert (
        merge.source_class("usgs_tomales") == merge.source_class("noaa_topobathy") == 1
    )
    assert merge.source_class("noaa_bag") == 5
