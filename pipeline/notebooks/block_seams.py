"""Steps in the merged depths along block edges (ADR-058): at each edge, the jump between the two cells
beside it that the slopes on both sides don't explain, against the same measure 8 cells away. A true
seam stands out over tens of metres of one edge. Prints the worst stretches.

usage: uv run python notebooks/block_seams.py REGION [--res 4] [--min-step 0.3] [--top 25]
"""

import argparse
import multiprocessing
from concurrent.futures import ProcessPoolExecutor

import numpy as np
from affine import Affine
from pyproj import Transformer

from fishtopo import stack
from fishtopo.config import dirs, load_config, region

STRETCH = 10  # cells along the edge judged together


def job(a):
    work, crs, x, y, size, res, down = a
    n = round(size / res)
    k = 16
    # a strip across the edge: `down` = the edge runs along x (between two rows)
    if down:
        t, shp = Affine(res, 0, x, 0, -res, y + k * res), (2 * k, n)
    else:
        t, shp = Affine(res, 0, x - k * res, 0, -res, y), (n, 2 * k)
    z = stack.read(work, "dem_full", crs, t, shp)
    wet = ~np.isnan(stack.read(work, "cell", crs, t, shp))
    if not down:
        z, wet = z.T, wet.T

    def jump(i):  # between rows i-1 and i
        s = z[i] - z[i - 1] - 0.5 * ((z[i - 1] - z[i - 2]) + (z[i + 1] - z[i]))
        return np.where(wet[i - 2 : i + 2].all(axis=0), s, np.nan)

    m = n // STRETCH
    here, away = (
        np.median(np.reshape(j[: m * STRETCH], (m, STRETCH)), axis=1)
        for j in (jump(k), np.fmax(np.abs(jump(k - 8)), np.abs(jump(k + 8))))
    )
    out = []
    for i in np.nonzero(np.isfinite(here) & (np.abs(here) > 0))[0]:
        o = (i + 0.5) * STRETCH * res
        p = (x + o, y) if down else (x, y - o)
        out.append((abs(here[i]), away[i], *p, z[k, i * STRETCH]))
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("region")
    ap.add_argument("--res", type=float, default=4.0)
    ap.add_argument("--min-step", type=float, default=0.3)
    ap.add_argument("--top", type=int, default=25)
    a = ap.parse_args()
    cfg = load_config()
    reg = region(cfg, a.region)
    work, size = dirs(cfg, reg.name)["work"], cfg["blocks"]["size_m"]
    left, top = reg.transform.c, reg.transform.f
    jobs = []
    for f in (work / "blocks/keys").glob("*.json"):
        r, c = map(int, f.stem.split("_"))
        x, y = left + c * size, top - r * size
        jobs += [(work, reg.crs, x, y, size, a.res, d) for d in (True, False)]
    with ProcessPoolExecutor(8, mp_context=multiprocessing.get_context("spawn")) as ex:
        got = [s for part in ex.map(job, jobs, chunksize=16) for s in part]
    v = np.array(got)
    print(f"{len(v)} stretches of {STRETCH * a.res:g} m; |step| at the edge p50/99/99.9: "
          f"{np.percentile(v[:, 0], [50, 99, 99.9]).round(3)}, 8 cells away "
          f"{np.nanpercentile(v[:, 1], [50, 99, 99.9]).round(3)} m")  # fmt: skip
    bad = v[(v[:, 0] > a.min_step) & (v[:, 0] > 3 * np.nan_to_num(v[:, 1]))]
    print(f"{len(bad)} above {a.min_step} m and 3 × their surroundings")
    ll = Transformer.from_crs(reg.crs, "EPSG:4326", always_xy=True)
    for s, o, x, y, z in bad[np.argsort(-bad[:, 0])][: a.top]:
        lon, lat = ll.transform(x, y)
        print(
            f"  {s:5.2f} m (near {o:.2f})  depth {z:7.1f}  {lat:.5f}, {lon:.5f}  ({x:.0f}, {y:.0f})"
        )


if __name__ == "__main__":
    main()
