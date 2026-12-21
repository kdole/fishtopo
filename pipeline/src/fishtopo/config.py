"""Load pipeline/config.yaml and describe a region's working grid."""

from __future__ import annotations

from dataclasses import dataclass, replace
from pathlib import Path

import numpy as np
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
    polygon: tuple[tuple[float, float], ...] | None = (
        None  # lon/lat ring (ADR-020); None = the bbox
    )
    final: tuple[tuple[float, float], ...] | None = (
        None  # the polygon it will grow to (ADR-057); None = it won't
    )

    @property
    def shape(self) -> tuple[int, int]:
        return self.height, self.width

    @property
    def extent(self) -> tuple[float, float, float, float]:
        """Lon/lat W S E N of what is built: the polygon's bounds (the bbox can be far wider: a grid
        fixed for later growth, ADR-057), or the bbox."""
        return self.area_lonlat().bounds if self.polygon else self.bbox

    def final_lonlat(self):
        """The area the region will grow to (ADR-057), at least its present one."""
        from shapely.geometry import Polygon

        now = self.area_lonlat()
        return now.union(Polygon(self.final).buffer(0)) if self.final else now

    def area_lonlat(self):
        """The region's extent in lon/lat: its polygon, or its bbox (shapely)."""
        from shapely.geometry import Polygon, box

        return Polygon(self.polygon).buffer(0) if self.polygon else box(*self.bbox)

    def area_work(self):
        """`area_lonlat` in the working CRS (edges densified first, so they follow the projection)."""
        from shapely import ops, segmentize

        t = Transformer.from_crs("EPSG:4326", self.crs, always_xy=True)
        return ops.transform(t.transform, segmentize(self.area_lonlat(), 0.002))


def region(cfg: dict, name: str) -> Region:
    r = cfg["regions"][name]
    poly = None
    if r.get("polygon"):
        # A region polygon (ADR-020): lon/lat vertices; the grid covers its bounding box unless a
        # bbox is given (which must contain it).
        poly = tuple((float(x), float(y)) for x, y in r["polygon"])
        if poly[0] != poly[-1]:
            poly = (*poly, poly[0])
        if len(poly) < 4:
            raise ValueError(f"region {name}: polygon needs at least 3 vertices")
        xs_, ys_ = zip(*poly)
        pb = (min(xs_), min(ys_), max(xs_), max(ys_))
        if "bbox" not in r:
            r = {**r, "bbox": list(pb)}
        else:
            bw, bs, be, bn = r["bbox"]
            if pb[0] < bw or pb[1] < bs or pb[2] > be or pb[3] > bn:
                raise ValueError(f"region {name}: polygon reaches outside its bbox")
    w, s, e, n = r["bbox"]
    res = float(r["resolution_m"])
    t = Transformer.from_crs("EPSG:4326", cfg["work_crs"], always_xy=True)
    # Project the bbox edges densely so the projected box contains the whole lon/lat box.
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
        polygon=poly,
        final=tuple((float(x), float(y)) for x, y in r["final_polygon"])
        if r.get("final_polygon")
        else None,
    )


def edge_offset(v: float, res: float) -> float:
    """Pixel-edge coordinate `v` modulo the cell size, to the mm (a value just under `res` is 0)."""
    m = round(v % res, 3)
    return 0.0 if m >= round(res, 3) else m


def lattice(g: Region) -> tuple[float, float]:
    """(cell size, pixel-edge offset) of a grid: its pixel edges lie at offset + k·res in x and y."""
    return g.res, edge_offset(g.transform.c, g.res)


def grid_on(g: Region, res: float, off: float) -> Region:
    """A grid with pixel edges at off + k·res that covers grid `g` (snapped outward)."""
    left, top = g.transform.c, g.transform.f
    right, bottom = left + g.width * g.res, top - g.height * g.res

    def lo(v):
        return np.floor(round((v - off) / res, 6)) * res + off

    def hi(v):
        return np.ceil(round((v - off) / res, 6)) * res + off

    x0, x1, y0, y1 = lo(left), hi(right), lo(bottom), hi(top)
    return replace(
        g,
        res=res,
        transform=Affine(res, 0, x0, 0, -res, y1),
        width=round((x1 - x0) / res),
        height=round((y1 - y0) / res),
    )


def levels(cfg: dict, name: str) -> list[tuple[float, float]]:
    """The region's resolution ladder (ADR-031), fine → coarse: (cell size, pixel-edge offset) per
    level. The first is the region grid; `coarse_levels` adds coarser ones (each nesting in the one
    before, except 2 m in 1 m at x.5). Every block merges on the last; finer ones only near data
    that needs them."""
    r = cfg["regions"][name]
    out = [(float(r["resolution_m"]), float(r.get("grid_offset_m", 0.0)))]
    out += [(float(a), float(b)) for a, b in r.get("coarse_levels", [])]
    return out


def need_level(res, off, lv: list[tuple[float, float]]):
    """Coarsest level that takes cells of size `res` with edges at `off` (arrays or numbers; NaN res →
    inf): one finer than the cells, or the same size on the same lattice. Cells finer than every
    level, or the finest level's size on another lattice, need the finest level."""
    res = np.asarray(res, dtype="float64")
    off = np.broadcast_to(np.asarray(off, dtype="float64"), res.shape)
    out = np.full(res.shape, lv[0][0])
    with np.errstate(invalid="ignore"):
        for L, o in reversed(lv[1:]):  # coarse → fine: the first that fits wins
            same = (np.abs(res - L) < 1e-6) & (np.abs(off - o) < 1e-3)
            ok = ((res > L + 1e-6) | same) & (out == lv[0][0]) & ~np.isnan(res)
            out = np.where(ok, L, out)
    out = np.where(np.isnan(res), np.inf, out)
    return out if out.ndim else float(out)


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
