"""Compare two merge outputs (dem_mllw_full, dem_mllw, source_class, cell_m; .vrt or .tif in each directory),

e.g. a saved whole-region build against a block-wise one (ADR-027).

usage: uv run python notebooks/compare_dem.py REF_DIR NEW_DIR [block_size_m]
"""

import sys
from pathlib import Path

import numpy as np
import rasterio

ref, work = Path(sys.argv[1]), Path(sys.argv[2])
block_m = float(sys.argv[3]) if len(sys.argv) > 3 else None


def find(d: Path, stem: str) -> Path:
    for ext in (".vrt", ".tif"):
        if (d / f"{stem}{ext}").exists():
            return d / f"{stem}{ext}"
    raise SystemExit(f"no {stem}.vrt/.tif in {d}")


def read(p):
    with rasterio.open(p) as d:
        return d.read(1), d.transform, d.res[0]


for name in ("dem_mllw_full", "dem_mllw", "source_class", "cell_m"):
    a, ta, res = read(find(ref, name))
    b, tb, _ = read(find(work, name))
    assert a.shape == b.shape and ta == tb, (name, a.shape, b.shape, ta, tb)
    if name == "source_class":
        n = int((a != b).sum())
        print(f"{name}: {n} px differ ({n / a.size:.2e})")
        continue
    na, nb = np.isnan(a), np.isnan(b)
    both = ~na & ~nb
    d = np.abs(a.astype("float64") - b)[both]
    print(
        f"{name}: nan mismatch {int((na != nb).sum())} px; "
        f"max |diff| {d.max() if d.size else 0:.4f} m; "
        f">1 mm {int((d > 1e-3).sum())}; >1 cm {int((d > 1e-2).sum())}; >10 cm {int((d > 0.1).sum())} "
        f"of {int(both.sum())}"
    )
    if name == "dem_mllw_full" and block_m and d.size and d.max() > 1e-3:
        # distance of differing pixels from the nearest block edge
        bp = round(block_m / res)
        ys, xs = np.nonzero(both & (np.abs(np.nan_to_num(a - b)) > 1e-3))
        dist = (
            np.minimum(
                np.minimum(ys % bp, bp - ys % bp), np.minimum(xs % bp, bp - xs % bp)
            )
            * res
        )
        print(
            "   diff > 1 mm: distance to nearest block edge (m) "
            f"p50 {np.median(dist):.0f}, p90 {np.percentile(dist, 90):.0f}, max {dist.max():.0f}"
        )
