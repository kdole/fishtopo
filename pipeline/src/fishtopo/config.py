"""Load pipeline/config.yaml and describe a region's working grid."""

from __future__ import annotations

from dataclasses import dataclass, replace
from pathlib import Path

import yaml
from affine import Affine
from pyproj import Transformer

PIPELINE_DIR = Path(__file__).resolve().parents[2]
REPO_DIR = PIPELINE_DIR.parent


def load_config(path: Path | None = None) -> dict:
    return yaml.safe_load((path or PIPELINE_DIR / "config.yaml").read_text())


@dataclass(frozen=True)
class Region:
    name: str
    bbox: tuple[float, float, float, float]  # lon/lat W S E N
    crs: str
    res: float
    transform: Affine
    width: int
    height: int
    min_zoom: int
    max_zoom: int
    relief_max_zoom: int
    sources: tuple[str, ...]

    @property
    def shape(self) -> tuple[int, int]:
        return self.height, self.width


def region(cfg: dict, name: str) -> Region:
    r = cfg["regions"][name]
    w, s, e, n = r["bbox"]
    res = float(r["resolution_m"])
    t = Transformer.from_crs("EPSG:4326", cfg["work_crs"], always_xy=True)
    # Project the bbox edges densely so the projected box contains the whole lon/lat box.
    import numpy as np

    lons = np.concatenate(
        [np.linspace(w, e, 50), np.full(50, e), np.linspace(e, w, 50), np.full(50, w)]
    )
    lats = np.concatenate(
        [np.full(50, s), np.linspace(s, n, 50), np.full(50, n), np.linspace(n, s, 50)]
    )
    xs, ys = t.transform(lons, lats)
    # Snap outward to whole pixels on a grid with edges at off + k·res, so a source on the same grid is
    # copied cell for cell (a half-cell offset would average 2×2 cells: ADR-024).
    off = float(r.get("grid_offset_m", 0.0))
    left = np.floor((xs.min() - off) / res) * res + off
    right = np.ceil((xs.max() - off) / res) * res + off
    bottom = np.floor((ys.min() - off) / res) * res + off
    top = np.ceil((ys.max() - off) / res) * res + off
    return Region(
        name=name,
        bbox=(w, s, e, n),
        crs=cfg["work_crs"],
        res=res,
        transform=Affine(res, 0, left, 0, -res, top),
        width=round((right - left) / res),
        height=round((top - bottom) / res),
        min_zoom=int(r["min_zoom"]),
        max_zoom=int(r["max_zoom"]),
        relief_max_zoom=int(r.get("relief_max_zoom", r["max_zoom"])),
        sources=tuple(r["sources"]),
    )


def dirs(cfg: dict, region_name: str) -> dict[str, Path]:
    base = PIPELINE_DIR / cfg["data_dir"]
    out = {
        "raw": base / "raw",
        "work": base / "work" / region_name,
        "out": base / "out" / region_name,
    }
    for p in out.values():
        p.mkdir(parents=True, exist_ok=True)
    return out


@dataclass(frozen=True)
class Block:
    """A processing block (ADR-020, ADR-027): `core` is the block's own part of the region grid (region
    pixel slices; the cores partition the region); `grid` is the core plus a margin on each side,
    clipped to the region, as a grid of its own; `inner` is the core within `grid`'s arrays."""

    row: int
    col: int
    core: tuple[slice, slice]
    inner: tuple[slice, slice]
    grid: Region
    core_grid: Region


def blocks(reg: Region, size_m: float, margin_m: float) -> list[Block]:
    """Cut the region grid into blocks of `size_m` (whole pixels; the last row/column is smaller)
    with a `margin_m` overlap, row by row from the north-west corner."""
    size = max(round(size_m / reg.res), 1)
    m = round(margin_m / reg.res)
    out = []
    for row, r0 in enumerate(range(0, reg.height, size)):
        r1 = min(r0 + size, reg.height)
        for col, c0 in enumerate(range(0, reg.width, size)):
            c1 = min(c0 + size, reg.width)
            gr0, gc0 = max(r0 - m, 0), max(c0 - m, 0)
            gr1, gc1 = min(r1 + m, reg.height), min(c1 + m, reg.width)

            def sub(y0, y1, x0, x1):
                return replace(
                    reg,
                    transform=reg.transform @ Affine.translation(x0, y0),
                    width=x1 - x0,
                    height=y1 - y0,
                )

            out.append(
                Block(
                    row=row,
                    col=col,
                    core=(slice(r0, r1), slice(c0, c1)),
                    inner=(slice(r0 - gr0, r1 - gr0), slice(c0 - gc0, c1 - gc0)),
                    grid=sub(gr0, gr1, gc0, gc1),
                    core_grid=sub(r0, r1, c0, c1),
                )
            )
    return out
