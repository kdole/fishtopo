"""Where a new merge differs from a saved one, block by block, and before / after / difference pictures of
every area with major changes (ADR-090). Blocks whose files are the same byte for byte are
unchanged; the others are compared at 8 m.

usage: uv run --with matplotlib python notebooks/changes.py OLD_WORK NEW_WORK OUT_DIR
         [--min 0.5] [--km2 0.05] [--only-new]
  --min: a cell counts as changed from this many metres; --km2: blocks with less changed area than this
  are only counted; --only-new: leave out blocks NEW doesn't have (a trial merge of a few squares)
Prints the counts and one line per area; writes OUT_DIR/areas.json and OUT_DIR/NN.png.
"""

import argparse
import json
import re
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np
from pyproj import Transformer
from rasterio.transform import from_origin
from scipy.ndimage import label

from fishtopo import stack
from fishtopo.config import load_config, region

CRS = "EPSG:26910"
CELL = 8.0  # m, for comparing
BLOCK = re.compile(r"(\d+)_(\d+)\.tif$")


def names(work: Path) -> dict[str, dict[str, Path]]:
    """Block → its merge files, by path below blocks/."""
    out: dict[str, dict[str, Path]] = {}
    for p in (work / "blocks").glob("*m/*/*.tif"):
        if BLOCK.search(p.name):
            out.setdefault(p.stem, {})[str(p.relative_to(work / "blocks"))] = p
    return out


def same(job) -> bool:
    a, b = job
    if a.keys() != b.keys():
        return False
    return all(
        a[k].stat().st_size == b[k].stat().st_size
        and a[k].read_bytes() == b[k].read_bytes()
        for k in a
    )


def bounds(block: str, origin, size: float):
    r, c = map(int, block.split("_"))
    x, y = origin[0] + c * size, origin[1] - r * size
    return x, y - size, x + size, y


def grid(work: Path, key: str, b, cell: float) -> np.ndarray:
    shape = (round((b[3] - b[1]) / cell), round((b[2] - b[0]) / cell))
    return np.asarray(
        stack.read(work, key, CRS, from_origin(b[0], b[3], cell, cell), shape),
        dtype="float64",
    )


def differ(job) -> dict:
    old, new, name, b, limit = job
    z0, z1 = (grid(w, "dem_full", b, CELL) for w in (old, new))
    d = z1 - z0
    wet = (np.fmin(z0, z1) < 0) & np.isfinite(d)
    k = CELL**2 / 1e6
    return {
        "block": name,
        "bounds": b,
        "changed_km2": float((wet & (np.abs(d) >= limit)).sum() * k),
        "lost_km2": float((np.isfinite(z0) & np.isnan(z1) & (z0 < 0)).sum() * k),
        "gained_km2": float((np.isnan(z0) & np.isfinite(z1) & (z1 < 0)).sum() * k),
        "median_m": float(np.median(d[wet])) if wet.any() else 0.0,
        "max_m": float(np.abs(d[wet]).max()) if wet.any() else 0.0,
    }


def shade(z, cell):
    gy, gx = np.gradient(z * 3, cell)
    return np.clip((0.707 - 0.5 * gx + 0.5 * gy) / np.sqrt(gx**2 + gy**2 + 1), 0, 1)


def picture(job) -> str:
    old, new, out, b, title = job
    cell = max(2.0, round(max(b[2] - b[0], b[3] - b[1]) / 1100))
    z = [grid(w, "dem_full", b, cell) for w in (old, new)]
    z = [np.where(a < 0, a, np.nan) for a in z]
    lo, hi = np.nanpercentile(np.concatenate([a[np.isfinite(a)] for a in z]), [2, 98])
    w, h = b[2] - b[0], b[3] - b[1]
    f, ax = plt.subplots(1, 3, figsize=(21, 7 * h / w + 0.8))
    e = (b[0], b[2], b[1], b[3])
    for a, zz, t in zip(ax, z, ("Before", "After"), strict=False):
        a.set_facecolor("#ddd")
        a.imshow(zz, cmap="viridis", vmin=lo, vmax=hi, extent=e)
        s = np.ma.masked_invalid(shade(zz, cell))
        a.imshow(s, cmap="gray", alpha=0.65, vmin=0.2, vmax=1, extent=e)
        a.set_title(t)
    i = ax[2].imshow(z[1] - z[0], cmap="RdBu", vmin=-5, vmax=5, extent=e)
    ax[2].set_title("Change, m (blue: shallower, red: deeper)")
    f.colorbar(i, ax=ax[2], shrink=0.6)
    for a in ax:
        a.set_xticks([]), a.set_yticks([])
    f.suptitle(title)
    f.tight_layout()
    f.savefig(out, dpi=85)
    plt.close(f)
    return str(out)


def main():
    p = argparse.ArgumentParser()
    p.add_argument("old", type=Path)
    p.add_argument("new", type=Path)
    p.add_argument("out", type=Path)
    p.add_argument("--region", default="norcal")
    p.add_argument("--min", type=float, default=0.5)
    p.add_argument("--km2", type=float, default=0.05)
    p.add_argument("--only-new", action="store_true")
    a = p.parse_args()
    a.out.mkdir(parents=True, exist_ok=True)
    cfg = load_config()
    reg = region(cfg, a.region)
    origin, size = (reg.transform.c, reg.transform.f), float(cfg["blocks"]["size_m"])
    o, n = names(a.old), names(a.new)
    every = sorted(n if a.only_new else {*o, *n})
    with ProcessPoolExecutor(6) as ex:
        eq = list(ex.map(same, [(o.get(k, {}), n.get(k, {})) for k in every], chunksize=32))  # fmt: skip
        todo = [k for k, s in zip(every, eq, strict=True) if not s]
        print(f"{len(every)} blocks: {sum(eq)} identical, {len(todo)} differ; "
              f"only in old {len(set(o) - set(n))}, only in new {len(set(n) - set(o))}")  # fmt: skip
        jobs = [(a.old, a.new, k, bounds(k, origin, size), a.min) for k in todo]
        ds = list(ex.map(differ, jobs, chunksize=4))
        big = [d for d in ds if max(d["changed_km2"], d["lost_km2"], d["gained_km2"]) >= a.km2]  # fmt: skip
        rest = [d for d in ds if d not in big]
        print(f"{len(big)} blocks with ≥ {a.km2} km² changed by ≥ {a.min} m; the other "
              f"{len(rest)}: largest change {max((d['max_m'] for d in rest), default=0):.2f} m")  # fmt: skip
        if not big:
            return
        rc = np.array([list(map(int, d["block"].split("_"))) for d in big])
        r0 = rc.min(0)
        m = np.zeros(rc.max(0) - r0 + 1, dtype=int)
        m[tuple((rc - r0).T)] = 1
        lab, k = label(m, np.ones((3, 3)))
        T = Transformer.from_crs(CRS, "EPSG:4326", always_xy=True)
        areas, pics = [], []
        for i in range(1, k + 1):
            g = [d for d, x in zip(big, rc - r0, strict=True) if lab[tuple(x)] == i]
            bb = np.array([d["bounds"] for d in g])
            # big groups: pieces of at most 4 x 4 blocks, so the detail shows
            step = 4 * size
            for y in np.arange(bb[:, 3].max(), bb[:, 1].min(), -step):
                for x in np.arange(bb[:, 0].min(), bb[:, 2].max(), step):
                    q = [d for d, c in zip(g, bb, strict=True)
                         if x <= c[0] < x + step and y - step < c[3] <= y]  # fmt: skip
                    if not q:
                        continue
                    qb = np.array([d["bounds"] for d in q])
                    b = (*qb[:, :2].min(0), *qb[:, 2:].max(0))
                    lon, lat = T.transform((b[0] + b[2]) / 2, (b[1] + b[3]) / 2)
                    s = {c: round(sum(d[c] for d in q), 2) for c in ("changed_km2", "lost_km2", "gained_km2")}  # fmt: skip
                    s |= {"n": len(areas) + 1, "group": i, "lon": lon, "lat": lat, "bounds": b}  # fmt: skip
                    s["max_m"] = max(d["max_m"] for d in q)
                    s["blocks"] = [d["block"] for d in q]
                    areas.append(s)
                    t = f"{s['n']}: {lat:.3f} N {-lon:.3f} W, {s['changed_km2']} km² changed by {a.min} m or more"
                    pics.append((a.old, a.new, a.out / f"{s['n']:02d}.png", b, t))
                    print(f"{s['n']:3d} group {i} {lat:.3f},{lon:.3f} changed {s['changed_km2']} km² "
                          f"lost {s['lost_km2']} gained {s['gained_km2']} max {s['max_m']:.1f} m")  # fmt: skip
        (a.out / "areas.json").write_text(json.dumps(areas, indent=1, default=float))
        list(ex.map(picture, pics))


if __name__ == "__main__":
    main()
