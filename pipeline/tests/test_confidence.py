import numpy as np
from shapely.geometry import box

from fishtopo.confidence import LOW, PAD, SMOOTH, join, masks


def test_masks_take_chart_and_old_surveys_and_split_them_by_depth():
    assert LOW == (3, 4)
    cls = np.full((60, 100), 2.0)
    cls[:, 30:70] = 3
    cls[:, 70:] = 4
    z = np.tile(-np.arange(100) * 0.6, (60, 1))  # 100 ft = 30.48 m at column 50.8
    m = masks(cls, z, 100.0)
    assert not m["all"][:, :30].any() and m["all"][:, 30:].all()
    assert m["shallow"][:, 30:50].all() and not m["shallow"][:, 53:].any()


def test_masks_drop_slivers_fill_pinholes_and_leave_dry_or_empty_cells():
    cls = np.full((60, 60), 2.0)
    cls[10:40, 10:40] = 4
    cls[25, 25] = 2  # a stray modern cell
    cls[:, 55] = 3  # a one-cell sliver along a survey edge
    z = np.full((60, 60), -5.0)
    cls[10:12, 10:40] = np.nan  # land
    for deep in (z, None):
        assert (masks(cls, deep, 100.0)["all"] == masks(cls, z, 100.0)["all"]).all()
    m = masks(cls, z, 100.0)["all"]
    assert m[25, 25] and not m[:, 50:].any()
    assert m[12:40, 10:40].all() and not m[10:12].any()


def test_masks_near_a_block_edge_match_the_whole_grid():
    # What a block sees past its core reaches further than the smoothing.
    rng = np.random.default_rng(1)
    noise = rng.random((25, 25)) > 0.5
    cls = np.where(np.kron(noise, np.ones((5, 5))) > 0, 3.0, 2.0)
    cls[rng.random(cls.shape) > 0.9] = 2.0
    z = -30.0 + np.cumsum(rng.normal(0, 0.05, cls.shape), axis=1)
    whole = masks(cls, z, 100.0)
    c0, c1 = 40, 80
    win = (slice(c0 - PAD, c1 + PAD),) * 2
    part = masks(cls[win], z[win], 100.0)
    for k in whole:
        assert (part[k][PAD:-PAD, PAD:-PAD] == whole[k][c0:c1, c0:c1]).all(), k
    assert PAD > 2 * 2 * SMOOTH


def test_join_merges_across_blocks_and_drops_small_parts():
    left = (
        box(0, 0, 100, 100)
        .difference(box(40, 40, 48, 48))
        .difference(box(10, 10, 50, 39))
    )
    pieces = [left, box(100, 0, 200, 100), box(300, 0, 310, 10)]
    (p,) = join(pieces, box(-10, -10, 150, 200), 4.0, 1000.0)
    assert p.bounds == (0, 0, 150, 100)
    assert len(p.interiors) == 1  # the 64 m² hole is gone, the 1160 m² one stays
