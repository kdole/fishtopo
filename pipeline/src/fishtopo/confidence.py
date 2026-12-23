"""Where the depths come from chart soundings or old surveys (ADR-073): polygons from the merge's
class output, for the app's hatching and its note on tap.

Two kinds of feature: `all`, every such area (the note), and `shallow`, its part up to `hatch_ft`
deep (the hatching: past ~100 ft half the water would carry it)."""

from __future__ import annotations

import json
import logging
import subprocess
from pathlib import Path

import numpy as np
import rasterio
import shapely
from affine import Affine
from pyproj import Transformer
from rasterio.features import shapes
from scipy.ndimage import binary_closing, binary_opening
from shapely.geometry import box, mapping, shape

from . import contours, pool, stack
from .config import Region, blocks, grid_on

LOW = (3, 4)  # class codes (`build.merge_level`): BlueTopo chart-derived, old
KINDS = ("all", "shallow")
SMOOTH = 1  # cells: gaps and slivers narrower than twice this go
SIGMA = 2.0  # cells: smoothing of the depth before it is cut at hatch_ft
GROUP = 4  # blocks a side traced at once
PAD = 12  # cells read past a window: more than the two above reach
log = logging.getLogger("fishtopo")


def masks(
    cls: np.ndarray, z: np.ndarray | None, hatch_ft: float
) -> dict[str, np.ndarray]:
    """Kind → pixels, from the class (NaN = no water data) and the elevation (m MLLW; None where all
    of it is deeper than `hatch_ft`)."""
    low = np.isin(cls, LOW)
    if not low.any():
        return {k: low for k in KINDS}
    kernel = np.ones((3, 3), bool)
    # Outside the array counts as whatever the edge has: only PAD cells that get cut off see it.
    p = 2 * SMOOTH
    low = np.pad(low, p, mode="edge")
    low = binary_closing(low, kernel, iterations=SMOOTH)
    low = binary_opening(low, kernel, iterations=SMOOTH)[p:-p, p:-p]
    low &= np.isfinite(cls)
    if z is None:
        return {"all": low, "shallow": np.zeros_like(low)}
    feet = contours.smoothed_feet(z, SIGMA)
    return {"all": low, "shallow": low & (feet <= hatch_ft)}


def scan(job) -> list[tuple[tuple[int, int], float, bool, float]]:
    """Per block (row, col): its finest cell size, whether it has any low-confidence cell, and its
    highest elevation, from its own files (`files`: cell size → path of its class file)."""
    out = []
    for key, files in job:
        low, top = False, -np.inf
        for p in files.values():
            with rasterio.open(p) as d:
                low |= bool(np.isin(d.read(1), LOW).any())
            with rasterio.open(
                p.parents[1] / stack.OUTPUTS["dem_full"][0] / p.name
            ) as d:
                z = d.read(1)
            if np.isfinite(z).any():
                top = max(top, float(np.nanmax(z)))
        out.append((key, min(files), low, top))
    return out


def areas(
    work: Path, g: Region, cell: float, hatch_ft: float, shallow: bool = True
) -> dict[str, list]:
    """Kind → polygons (working CRS) on the part `g` of the region grid. `shallow`: whether any of
    it, or of its surroundings, is near `hatch_ft` or shallower."""
    on = grid_on(g, cell, 0.0)
    t = on.transform * Affine.translation(-PAD, -PAD)
    shp = (on.height + 2 * PAD, on.width + 2 * PAD)
    cls = stack.read(work, "class", g.crs, t, shp)
    if not np.isin(cls, LOW).any():
        return {}
    x0, y1 = g.transform.c, g.transform.f
    core = box(x0, y1 - g.height * g.res, x0 + g.width * g.res, y1)
    out = {}
    z = stack.read(work, "dem_full", g.crs, t, shp) if shallow else None
    for kind, m in masks(cls, z, hatch_ft).items():
        polys = (shape(s) for s, _ in shapes(m.astype("uint8"), mask=m, transform=t))
        cut = (p.intersection(core) for p in polys)
        out[kind] = [q for p in cut for q in shapely.get_parts(p) if q.area > 0]
    return out


def _job(job) -> tuple[tuple[int, int], dict[str, list]]:
    key, *rest = job
    return key, areas(*rest)


def join(pieces: list, area, cell: float, min_area: float) -> list:
    """The windows' pieces as one set of outlines: joined across their edges, pixel steps smoothed,
    small ones and small holes dropped, cut to the region."""
    out = []
    for p in shapely.get_parts(shapely.union_all(pieces)):
        if p.geom_type != "Polygon" or p.area < min_area:
            continue
        holes = [r for r in p.interiors if shapely.Polygon(r).area >= min_area]
        p = shapely.Polygon(p.exterior, holes).simplify(cell)
        if not area.contains(p):
            p = shapely.make_valid(p).intersection(area)
        out += [q for q in shapely.get_parts(p) if q.geom_type == "Polygon"]
    return out


def build(cfg: dict, reg: Region, work: Path, dest: Path, workers: int) -> dict:
    """Write `dest` (PMTiles, layer `confidence`); returns km² per kind."""
    ccfg = cfg["confidence"]
    if not stack.exists(work, "class"):
        raise SystemExit("no merged levels in work/: run the merge step first")
    stem = stack.OUTPUTS["class"][0]
    fine, coarse = float(ccfg["cell_m"]), float(ccfg["deep_cell_m"])
    hatch_ft = float(ccfg["hatch_ft"])
    files: dict[tuple[int, int], dict[float, Path]] = {}
    for p in sorted((work / "blocks").glob(f"*m/{stem}/*.tif")):
        r, c = (int(v) for v in p.stem.split("_"))
        files.setdefault((r, c), {})[float(p.parts[-3][:-1])] = p
    todo = sorted(files.items())
    parts = [todo[i : i + 64] for i in range(0, len(todo), 64)]
    info = {k: v for part in pool.run(scan, parts, workers) for k, *v in part}
    # Windows of GROUP × GROUP blocks: opening the region's mosaics takes longer than reading them.
    jobs = []
    for b in blocks(reg, GROUP * cfg["blocks"]["size_m"], 0):
        r0, c0 = b.row * GROUP, b.col * GROUP
        near = {
            (r, c): info[r, c]
            for r in range(r0 - 1, r0 + GROUP + 1)
            for c in range(c0 - 1, c0 + GROUP + 1)
            if (r, c) in info
        }
        if any(low for _, low, _ in near.values()):
            finest = min(cell for cell, *_ in near.values())
            top = max(top for *_, top in near.values())
            jobs.append(
                (
                    (b.row, b.col),
                    work,
                    b.core_grid,
                    fine if finest <= fine else coarse,
                    hatch_ft,
                    top > -1.2 * hatch_ft * 0.3048,
                )
            )
    log.info("low confidence: tracing %d windows", len(jobs))
    got = dict(pool.run(_job, jobs, workers))
    area = reg.area_work()
    shapely.prepare(area)
    inv = Transformer.from_crs(reg.crs, "EPSG:4326", always_xy=True)
    km2, n = {}, 0
    gj = work / "confidence.geojsonl"
    with gj.open("w") as f:
        for kind in KINDS:
            pieces = [q for k in sorted(got) for q in got[k].get(kind, [])]
            polys = join(pieces, area, fine, float(ccfg["min_area_m2"]))
            km2[kind] = sum(p.area for p in polys) / 1e6
            for p in polys:
                ll = shapely.transform(p, inv.transform, interleaved=False)
                feat = {
                    "type": "Feature",
                    "properties": {"kind": kind},
                    "geometry": mapping(ll),
                }
                if kind == "shallow":
                    feat["tippecanoe"] = {"minzoom": ccfg["hatch_min_zoom"]}
                f.write(json.dumps(feat) + "\n")
                n += 1
    dest.unlink(missing_ok=True)
    if n:
        subprocess.run(
            [
                "tippecanoe",
                "-q",
                "-P",
                "-o",
                str(dest),
                "-l",
                "confidence",
                "-Z",
                str(ccfg["min_zoom"]),
                "-z",
                str(ccfg["max_zoom"]),
                "--no-feature-limit",
                "--no-tile-size-limit",
                "--force",
                str(gj),
            ],
            check=True,
        )
    log.info(
        "low confidence: %.0f km², %.0f km² of it hatched (to %g ft); %d areas → %s",
        km2["all"],
        km2["shallow"],
        ccfg["hatch_ft"],
        n,
        f"{dest.stat().st_size / 1e6:.1f} MB" if n else "no file",
    )
    return km2
