"""Mosaic one zoom level of a raster PMTiles file into a PNG (over a checkerboard for transparency).

Run: uv run python notebooks/preview.py data/out/pedro-point/bathy-relief.pmtiles 15 OUT.png [--dem]
"""

import io
import sys

import numpy as np
from PIL import Image
from pmtiles.reader import MmapSource, Reader, all_tiles

path, z, out = sys.argv[1], int(sys.argv[2]), sys.argv[3]
with open(path, "rb") as f:
    r = Reader(MmapSource(f))
    tiles = {
        (x, y): Image.open(io.BytesIO(d)).convert("RGBA")
        for (tz, x, y), d in all_tiles(r.get_bytes)
        if tz == z
    }
xs = [x for x, _ in tiles]
ys = [y for _, y in tiles]
size = next(iter(tiles.values())).size[0]
W, H = (max(xs) - min(xs) + 1) * size, (max(ys) - min(ys) + 1) * size
canvas = Image.new("RGBA", (W, H), (0, 0, 0, 0))
for (x, y), im in tiles.items():
    canvas.paste(im, ((x - min(xs)) * size, (y - min(ys)) * size))
if "--dem" in sys.argv:
    a = np.asarray(canvas).astype("float64")
    elev = a[..., 0] * 256 + a[..., 1] + a[..., 2] / 256 - 32768
    print("elev range", elev.min(), elev.max())
    v = np.clip((elev + 30) / 60, 0, 1)
    canvas = Image.fromarray((np.dstack([v, v, v]) * 255).astype("uint8"))
check = Image.new("RGBA", (W, H), (255, 255, 255, 255))
c = np.asarray(check).copy()
yy, xx = np.mgrid[:H, :W]
c[((yy // 16 + xx // 16) % 2) == 0] = (225, 225, 225, 255)
bg = Image.fromarray(c)
bg.alpha_composite(canvas.convert("RGBA"))
bg.convert("RGB").save(out)
print(out, W, H)
