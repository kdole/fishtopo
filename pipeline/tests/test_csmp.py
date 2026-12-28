"""CSMP georeferencing override (ADR-036)."""

import numpy as np
import rasterio
from rasterio.transform import from_origin

from fishtopo.build import _lattice
from fishtopo.sources import csmp
from fishtopo.sources.csmp import fix_georef


def test_fix_georef_moves_grid_and_keeps_values(tmp_path):
    tif = tmp_path / "g.tif"
    z = np.arange(12, dtype="float32").reshape(3, 4)
    with rasterio.open(
        tif,
        "w",
        driver="GTiff",
        width=4,
        height=3,
        count=1,
        dtype="float32",
        crs="EPSG:32610",
        transform=from_origin(543674.53, 4138427.74, 2.0, 2.0),
    ) as d:
        d.write(z, 1)
    vrt = fix_georef(tif, "EPSG:26910", [543672.0, 4138432.0])
    with rasterio.open(vrt) as v:
        assert v.crs.to_epsg() == 26910
        assert v.transform.almost_equals(from_origin(543672.0, 4138432.0, 2.0, 2.0))
        np.testing.assert_array_equal(v.read(1), z)
    assert _lattice(vrt) == (2.0, 0.0)  # now on the even-metre CSMP lattice
    m = vrt.stat().st_mtime_ns
    fix_georef(tif, "EPSG:26910", [543672.0, 4138432.0])
    # unchanged content: file left alone (it's a block cache input)
    assert vrt.stat().st_mtime_ns == m


def test_box_kernel_sums_to_one_with_fractional_ends():
    from fishtopo.sources.csmp import box_kernel

    k = box_kernel(12.5)
    assert len(k) == 13 and abs(k.sum() - 1) < 1e-12
    assert abs(k[0] / k[1] - 0.75) < 1e-12


def test_smooth_cells_is_linear_between_cell_centres_whatever_the_phase():
    from fishtopo.sources.csmp import smooth_cells

    # 1-D ramp of 5 px cells (values = cell index), enlarged by nearest neighbour, two phases
    for phase in (0, 3):
        cells = np.arange(20, dtype="float64")
        row = np.repeat(cells, 5)[phase : phase + 80]
        z = np.tile(row, (40, 1))
        sm = smooth_cells(z, 5.0)
        mid = sm[20, 10:-10]
        # a linear ramp of slope 1/5 per px, away from the edges
        np.testing.assert_allclose(np.diff(mid), 0.2, atol=1e-9)


def test_split_upsampled_separates_enlarged_part(tmp_path):
    from fishtopo.sources.csmp import split_upsampled

    rng = np.random.default_rng(0)
    h, w = 300, 200
    z = rng.normal(-30, 0.3, (h, w))  # true 2 m texture
    coarse = rng.normal(-30, 1, (h // 10 + 1, w // 10 + 1))
    z[:150] = np.repeat(np.repeat(coarse, 10, 0), 10, 1)[
        :150, :w
    ]  # north half: 20 m cells enlarged
    tif = tmp_path / "s.tif"
    with rasterio.open(
        tif,
        "w",
        driver="GTiff",
        width=w,
        height=h,
        count=1,
        dtype="float32",
        crs="EPSG:26910",
        transform=from_origin(500000.0, 4100000.0, 2.0, 2.0),
    ) as d:
        d.write(z.astype("float32"), 1)
    fine, crs_ = split_upsampled(tif, 20.0, (4.0, 2.0), min_area_m2=1e4)
    with rasterio.open(fine) as f:
        a = f.read(1)
    assert np.isnan(a[20:130]).all() and not np.isnan(a[170:280]).any()
    with rasterio.open(crs_) as c:
        assert c.res == (4.0, 4.0)
        assert _lattice(crs_) == (4.0, 2.0)
        b = c.read(1)
    north = b[: 130 * 2 // 4]
    assert np.isfinite(north[5:-5, 5:-5]).all()
    assert np.isnan(b[90:]).all()  # nothing from the true-resolution south half


def test_adjusted_inside_a_polygon(tmp_path):
    import rasterio
    from rasterio.transform import Affine
    from rasterio.warp import transform

    src = tmp_path / "a.tif"
    with rasterio.open(src, "w", driver="GTiff", width=50, height=50, count=1, dtype="float32",
                       crs="EPSG:26910", transform=Affine(2, 0, 500000, 0, -2, 4200000), nodata=-9999) as d:  # fmt: skip
        d.write(np.full((50, 50), -7, "float32"), 1)
    x, y = [499990, 500050, 500050, 499990], [4200010, 4200010, 4199890, 4199890]
    ring = [list(p) for p in zip(*transform("EPSG:26910", "EPSG:4326", x, y))]
    with rasterio.open(csmp.adjusted(src, [{"area": ring}])) as d:
        a = d.read(1)
    assert np.isnan(a[:, :24]).all() and (a[:, 26:] == -7).all()
    with rasterio.open(csmp.adjusted(src, [{"area": ring, "add_m": 1.7}])) as d:
        a = d.read(1)
    assert np.allclose(a[:, :24], -5.3) and (a[:, 26:] == -7).all()
