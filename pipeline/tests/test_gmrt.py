import numpy as np
import rasterio
from affine import Affine
from shapely.geometry import box

from fishtopo.sources import gmrt


def test_squares_cover_only_the_area():
    assert gmrt.squares(box(-122.5, 36.4, -121.9, 36.9)) == [(-123, 36), (-122, 36)]


def test_on_lattice_keeps_only_deep_water(tmp_path):
    n = 200
    lon = np.linspace(0, 1, n)
    z = np.tile(-1000 * lon, (n, 1)).astype("float32")  # 0 → -1000 m, west → east
    z[:, -20:] = np.nan  # not measured
    src = tmp_path / "a.tif"
    with rasterio.open(
        src, "w", driver="GTiff", width=n, height=n, count=1, dtype="float32",
        crs="EPSG:4326", transform=Affine(0.0005, 0, -122.5, 0, -0.0005, 36.6),
    ) as d:  # fmt: skip
        d.write(z, 1)
    with rasterio.open(gmrt.on_lattice(src, tmp_path / "b.tif", 16.0, 8.0, 200.0)) as d:
        a, t = d.read(1), d.transform
    assert (t.c % 16, t.f % 16, t.a) == (8, 8, 16)
    ok = np.isfinite(a)
    assert ok.any() and a[ok].max() < -200 and a[ok].min() > -905
