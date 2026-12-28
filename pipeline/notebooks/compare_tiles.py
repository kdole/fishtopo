"""Compare two tilesets (PMTiles) tile by tile: which tiles exist, how many are byte-identical, and by
how much the pixels of the others differ (0–255; for Terrarium depth tiles, metres).

usage: uv run python notebooks/compare_tiles.py OLD.pmtiles NEW.pmtiles [--dem]
"""

import io
import sys
from collections import defaultdict

import numpy as np
from PIL import Image
from pmtiles.reader import MmapSource, Reader, all_tiles

dem = "--dem" in sys.argv
old, new = [a for a in sys.argv[1:] if not a.startswith("--")]


def pixels(data):
    im = Image.open(io.BytesIO(data))
    # an opaque tile is stored without alpha: give it one, so it compares with one that has some
    a = np.asarray(im if dem else im.convert("RGBA")).astype("float64")
    if dem:
        return (a[..., 0] * 256 + a[..., 1] + a[..., 2] / 256 - 32768)[..., None]
    if a.shape[2] == 4:  # colour under transparent pixels doesn't show
        a[..., :3] *= a[..., 3:] / 255
    return a


with open(old, "rb") as f, open(new, "rb") as g:
    a, b = dict(all_tiles(MmapSource(f))), dict(all_tiles(MmapSource(g)))
    meta = Reader(MmapSource(f)).metadata() == Reader(MmapSource(g)).metadata()
print("metadata equal:", meta)
rows = defaultdict(lambda: [0, 0, 0, 0, 0.0, [], []])
for k in sorted(set(a) | set(b)):
    r = rows[k[0]]
    r[0] += k in a
    r[1] += k in b
    if k not in a or k not in b:
        continue
    if a[k] == b[k]:
        r[2] += 1
        continue
    d = np.abs(pixels(a[k]) - pixels(b[k])).max(axis=2)
    r[3] += 1
    r[4] = max(r[4], d.max())
    r[5].append(d.mean())
    r[6].append(np.percentile(d, 99))
for z, (na, nb, same, diff, mx, mean, p99) in sorted(rows.items()):
    s = f"z{z}: {na} old, {nb} new, {same} identical"
    if diff:
        s += f", {diff} differ: mean {np.mean(mean):.3f}, worst tile p99 {max(p99):.3f}, max {mx:.3f}"
    print(s)
