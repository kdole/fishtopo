"""Compare two merge outputs (dem_mllw_full, dem_mllw, source_class, cell_m), e.g. a saved build
against a new one. Each directory is a work/<region>/ copy: per-level files read with the levels
stacked onto the region grid (ADR-031), or the older single .vrt / .tif per output. dem_mllw (water
only) is no longer written: there, dem_mllw_full masked by the directory's land.geojson.

usage: uv run python notebooks/compare_dem.py REF_DIR NEW_DIR [block_size_m] [--region=NAME]
"""

import json
import sys
from pathlib import Path

import numpy as np
import rasterio
from pyproj import Transformer
from rasterio.features import rasterize
from shapely import ops
from shapely.geometry import shape

from fishtopo import stack
from fishtopo.config import load_config, region

args = [a for a in sys.argv[1:] if not a.startswith("--")]
ref, work = Path(args[0]), Path(args[1])
block_m = float(args[2]) if len(args) > 2 else None
cfg = load_config()
# the region: --region=NAME, else whichever directory is named after a configured region
name = next((a.split("=", 1)[1] for a in sys.argv if a.startswith("--region=")), None)
name = name or next((d.name for d in (work, ref) if d.name in cfg["regions"]), None)
if name is None:
    raise SystemExit("pass --region=NAME")
reg = region(cfg, name)

KEYS = {"dem_mllw_full": "dem_full", "source_class": "class", "cell_m": "cell"}


def read(d: Path, stem: str) -> np.ndarray:
    if stem == "dem_mllw":
        if not any((d / f"dem_mllw{e}").exists() for e in (".vrt", ".tif")):
            z = read(d, "dem_mllw_full")
            poly = shape(json.loads((d / "land.geojson").read_text())["geometry"])
            tr = Transformer.from_crs("EPSG:4326", reg.crs, always_xy=True)
            land = rasterize(
                [(ops.transform(tr.transform, poly), 1)],
                out_shape=z.shape,
                transform=reg.transform,
                fill=0,
                dtype="uint8",
            )
            return np.where(land.astype(bool), np.nan, z)
    elif stack.exists(d):
        out = np.full(reg.shape, np.nan, dtype="float32")
        rows = 2000
        for r0 in range(0, reg.height, rows):
            h = min(rows, reg.height - r0)
            t = reg.transform * rasterio.Affine.translation(0, r0)
            out[r0 : r0 + h] = stack.read(d, KEYS[stem], reg.crs, t, (h, reg.width))
        if stem == "source_class":
            return np.nan_to_num(out, nan=0).astype("uint8")
        return out
    for ext in (".vrt", ".tif"):
        p = d / f"{stem}{ext}"
        if p.exists():
            with rasterio.open(p) as src:
                assert src.transform == reg.transform and src.shape == reg.shape, (
                    p,
                    src.shape,
                )
                return src.read(1)
    raise SystemExit(f"no {stem} in {d}")


for stem in ("dem_mllw_full", "dem_mllw", "source_class", "cell_m"):
    a, b = read(ref, stem), read(work, stem)
    if stem == "source_class":
        n = int((a != b).sum())
        print(f"{stem}: {n} px differ ({n / a.size:.2e})")
        continue
    na, nb = np.isnan(a), np.isnan(b)
    both = ~na & ~nb
    d = np.abs(a.astype("float64") - b)[both]
    print(
        f"{stem}: nan mismatch {int((na != nb).sum())} px; "
        f"max |diff| {d.max() if d.size else 0:.4f} m; "
        f">1 mm {int((d > 1e-3).sum())}; >1 cm {int((d > 1e-2).sum())}; >10 cm {int((d > 0.1).sum())} "
        f"of {int(both.sum())}"
    )
    if stem == "dem_mllw_full" and block_m and d.size and d.max() > 1e-3:
        # distance of differing pixels from the nearest block edge
        bp = round(block_m / reg.res)
        ys, xs = np.nonzero(both & (np.abs(np.nan_to_num(a - b)) > 1e-3))
        dist = (
            np.minimum(
                np.minimum(ys % bp, bp - ys % bp), np.minimum(xs % bp, bp - xs % bp)
            )
            * reg.res
        )
        print(
            "   diff > 1 mm: distance to nearest block edge (m) "
            f"p50 {np.median(dist):.0f}, p90 {np.percentile(dist, 90):.0f}, max {dist.max():.0f}"
        )
