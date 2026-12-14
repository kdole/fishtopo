import numpy as np

from fishtopo.build import absorb_fragments


def test_isolated_pixels_join_surrounding_class():
    cls = np.full((10, 10), "chart", dtype=object)  # labels can be any hashable
    cls[5, 5] = "old"  # isolated sounding pixel
    cls[:, :3] = "modern"
    cls[0:4, 0:3] = "old"  # 12 px block stays when min_px <= 12
    out = absorb_fragments(cls, ("modern", "chart", "old"), min_px=5)
    assert out[5, 5] == "chart"
    assert (out[0:4, 0:3] == "old").all()
