"""Merge chosen 12 km squares of a region into a scratch folder, for timing and for trying a grid,
ladder or block size without touching data/work/ (ADR-051, ADR-056). Uses the source files of the
region's current build (no downloads). 12 km: blocks of 3, 4 and 6 km all fit.
Run it under `caffeinate -is`: a Mac that dozes off mid-run ruins the timing (time asleep is printed).

usage: uv run python notebooks/merge_trial.py OUT_DIR --areas 1,2 3,4 [--size 3000] [--workers 8]
       [--levels 2:0 4:2 16:8] [--region duxbury-pigeonpt] [--repeat N]
"""

import argparse
import json
import logging
import subprocess
import threading
import time
from pathlib import Path

from fishtopo import build
from fishtopo.config import dirs, load_config, region


def tree_rss_gb(root: int) -> tuple[float, float]:
    """(all of this process's children together, the biggest one), GB of resident memory."""
    out = subprocess.run(
        ["ps", "-axo", "pid=,ppid=,rss="], capture_output=True, text=True, check=False
    ).stdout
    rss = [int(r) for _, p, r in map(str.split, out.splitlines()) if int(p) == root]
    return sum(rss) / 1e6, max(rss, default=0) / 1e6


def asleep_s() -> float:
    """Seconds this Mac has slept since boot (only differences mean anything)."""
    awake = time.clock_gettime(getattr(time, "CLOCK_UPTIME_RAW", time.CLOCK_MONOTONIC))
    return time.time() - awake


def main():
    p = argparse.ArgumentParser()
    p.add_argument("out", type=Path)
    p.add_argument("--areas", nargs="+", required=True, help="row,col of 12 km squares")
    p.add_argument("--size", type=float)
    p.add_argument("--workers", type=int, default=8)
    p.add_argument("--levels", nargs="+")
    p.add_argument("--region", default="duxbury-pigeonpt")
    p.add_argument("--repeat", type=int, default=1)
    a = p.parse_args()
    logging.basicConfig(level=logging.WARNING)
    cfg = load_config()
    reg = region(cfg, a.region)
    d = dirs(cfg, reg.name)
    if a.levels:
        cfg["regions"][reg.name]["coarse_levels"] = [
            [float(v) for v in x.split(":")] for x in a.levels
        ]
    if a.size:
        cfg["blocks"]["size_m"] = a.size
    size = cfg["blocks"]["size_m"]
    areas = {tuple(int(v) for v in x.split(",")) for x in a.areas}

    used: dict[str, set] = {n: set() for n in reg.sources}
    for k in (d["work"] / "blocks/keys").glob("*.json"):
        for n, fs in json.loads(k.read_text())["inputs"]["inputs"].items():
            used[n] |= {f["path"] for f in fs if not f["path"].endswith(".aux.xml")}
    # the order of a source's files counts (NOAA grids: finest first): the config's, else the build's
    build.noaa_bag.fetch = lambda s, raw, r: [
        raw / f for g in s["grids"] for f in sorted(used["noaa_bag"]) if g in f
    ]
    build.bluetopo.fetch = lambda s, raw, q, c=None: [
        raw / f for f in sorted(used["bluetopo"])
    ]
    build.usace.fetch = lambda s, raw, q: [
        raw / f for f in sorted(used[f"usace_{s['year']}"])
    ]
    offsets = json.loads((d["work"] / "survey_offsets.json").read_text())
    from fishtopo import level

    level.survey_offsets = lambda *_: offsets
    every = build.region_blocks

    def chosen(*args):
        bl, _ = every(*args)
        n = round(12000 / size)
        keep = [b for b in bl if (b.row // n, b.col // n) in areas]
        return keep, len(bl) - len(keep)

    build.region_blocks = chosen
    a.out.mkdir(parents=True, exist_ok=True)
    marks: list[float] = []
    log = build.log
    log.setLevel(logging.INFO)

    class Watch(logging.Handler):
        def emit(self, r):
            if r.msg.startswith("%d blocks of"):
                marks.append(time.time())

    log.addHandler(Watch())
    log.propagate = False
    top = [0.0, 0.0]
    stop = threading.Event()

    def watch():
        import os

        while not stop.wait(0.5):
            s, m = tree_rss_gb(os.getpid())
            top[0], top[1] = max(top[0], s), max(top[1], m)

    threading.Thread(target=watch, daemon=True).start()
    for i in range(a.repeat):
        slept = asleep_s()
        build.run(cfg, reg, d["raw"], a.out, a.workers, force=True)
        wall = time.time() - marks[-1]
        st = [json.loads(k.read_text()) for k in (a.out / "blocks/keys").glob("*.json")]
        cpu = sum(k["stats"]["seconds"] for k in st)
        print(
            f"size {size:g} m, {a.workers} workers, run {i + 1}: {len(st)} blocks in {wall:.1f} s "
            f"(sum of blocks {cpu:.0f} s, slowest {max(k['stats']['seconds'] for k in st):.0f} s), "
            f"memory all {top[0]:.1f} GB, one worker {top[1]:.2f} GB"
            + (f"  INVALID: asleep {n:.0f} s" if (n := asleep_s() - slept) > 1 else ""),
            flush=True,
        )
    stop.set()


if __name__ == "__main__":
    main()
