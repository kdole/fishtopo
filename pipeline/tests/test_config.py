from fishtopo.config import region


def _cfg(**extra):
    r = {
        "bbox": [-122.54, 37.58, -122.49, 37.62],
        "resolution_m": 1.0,
        "min_zoom": 10,
        "max_zoom": 16,
        **extra,
    }
    return {"work_crs": "EPSG:26910", "regions": {"t": r | {"sources": []}}}


def test_grid_edges_follow_offset():
    """Pixel edges at x.5 m match the NOAA 1 m grids cell for cell (ADR-024)."""
    for off in (0.0, 0.5):
        reg = region(_cfg(grid_offset_m=off), "t")
        t = reg.transform
        assert t.c % 1.0 == off and t.f % 1.0 == off
        # still covers the bbox: same size give or take one pixel per side
        base = region(_cfg(), "t")
        assert abs(reg.width - base.width) <= 1 and abs(reg.height - base.height) <= 1
