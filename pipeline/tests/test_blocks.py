import numpy as np
from scipy.ndimage import gaussian_filter

from fishtopo.config import blocks, region


def _reg(res=2.0):
    cfg = {
        "work_crs": "EPSG:26910",
        "regions": {
            "t": {
                "bbox": [-122.54, 37.58, -122.52, 37.595],
                "resolution_m": res,
                "min_zoom": 10,
                "max_zoom": 16,
                "sources": [],
            }
        },
    }
    return region(cfg, "t")


def test_cores_partition_region_and_grids_line_up():
    reg = _reg()
    bl = blocks(reg, size_m=500, margin_m=60)
    seen = np.zeros(reg.shape, int)
    for b in bl:
        seen[b.core] += 1
        g = b.grid
        # the block grid is the region grid shifted by whole pixels
        assert g.res == reg.res and g.crs == reg.crs
        r0, c0 = b.core[0].start - b.inner[0].start, b.core[1].start - b.inner[1].start
        assert g.transform == reg.transform @ reg.transform.translation(c0, r0)
        assert 0 <= r0 and r0 + g.height <= reg.height
        assert 0 <= c0 and c0 + g.width <= reg.width
        # margin of 30 px on every side that isn't the region's edge
        assert b.inner[0].start == min(30, b.core[0].start)
        assert g.height - b.inner[0].stop == min(30, reg.height - b.core[0].stop)
    assert (seen == 1).all()


def test_one_block_is_the_whole_region():
    reg = _reg()
    (b,) = blocks(reg, size_m=1e6, margin_m=100)
    assert b.grid == reg
    assert b.core == b.inner == (slice(0, reg.height), slice(0, reg.width))


def test_local_operation_stitches_without_seams():
    """A neighbourhood operation run per block, cut back to the cores, equals the whole-array result
    when the margin is wider than its reach."""
    reg = _reg()
    rng = np.random.default_rng(0)
    z = rng.normal(size=reg.shape)
    whole = gaussian_filter(z, 3, truncate=4)  # reach 12 px
    out = np.full(reg.shape, np.nan)
    for b in blocks(reg, size_m=300, margin_m=2 * 13):
        rows = slice(b.core[0].start - b.inner[0].start, None)
        cols = slice(b.core[1].start - b.inner[1].start, None)
        sub = z[rows, cols][: b.grid.height, : b.grid.width]
        out[b.core] = gaussian_filter(sub, 3, truncate=4)[b.inner]
    # region edges: the block also ends there, so even the reflected border matches
    np.testing.assert_allclose(out, whole, atol=1e-12)
