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
