"""Per-block cache keys (ADR-028): a block's merge reruns only when something it reads has changed.

A key is the SHA-256 of a JSON description of everything that goes into one block: its grid, the
config sections the merge reads, the source files under it (SHA-256 where the source publishes one,
else path + size + mtime), the land polygon inside it, the datum offset, and a code version (the merge
modules' source and the numerical libraries' versions). The description is stored next to the key so
the build can say what changed."""

from __future__ import annotations

import hashlib
import json
import os
from functools import cache
from pathlib import Path

from .config import PIPELINE_DIR, Region

# Modules whose code decides a block's merge result (relative to src/fishtopo/).
MERGE_CODE = (
    "build.py",
    "merge.py",
    "fill.py",
    "datum.py",
    "config.py",
    "chart_rocks.py",
    "deep.py",
    "sources/*.py",
)
# Libraries whose numerics the merge depends on.
LIBS = ("numpy", "scipy", "rasterio", "shapely", "pyproj")


def sha256_bytes(b: bytes) -> str:
    return hashlib.sha256(b).hexdigest()


def digest(obj) -> str:
    """Stable hash of a JSON-able object (key order doesn't matter)."""
    return sha256_bytes(json.dumps(obj, sort_keys=True, default=str).encode())


@cache
def code_version(files: tuple[str, ...] = MERGE_CODE) -> str:
    import importlib.metadata as md

    import rasterio

    src = PIPELINE_DIR / "src" / "fishtopo"
    h = hashlib.sha256()
    for pat in files:
        for p in sorted(src.glob(pat)):
            h.update(str(p.relative_to(src)).encode())
            h.update(p.read_bytes())
    libs = {k: md.version(k) for k in LIBS}
    libs["gdal"] = rasterio.__gdal_version__
    h.update(json.dumps(libs, sort_keys=True).encode())
    return h.hexdigest()


def file_id(path: Path, root: Path, checksums: dict[Path, str]) -> dict:
    """How a source file enters a key: its published SHA-256 if known, else size and mtime."""
    rel = str(path.relative_to(root)) if path.is_relative_to(root) else str(path)
    if path in checksums:
        return {"path": rel, "sha256": checksums[path]}
    st = os.stat(path)
    return {"path": rel, "size": st.st_size, "mtime_ns": st.st_mtime_ns}


def merge_config(cfg: dict, reg: Region, used: set[str] | None = None) -> dict:
    """The config the merge reads, for this region's sources only, or with `used` only those with a
    file under the block: a source added elsewhere in a growing region leaves it alone (ADR-057).
    `blocks.workers` is left out (it changes how blocks are scheduled, not what they contain), and so
    are `blocks.skip_pad_m` and the datum's settings (the key holds the offsets they give)."""
    names = [n for n in reg.sources if used is None or n in used]
    return {
        "priority": [p for p in cfg["priority"] if p["source"] in names],
        # `files`: which files there are; the key lists the ones under the block
        "sources": {
            n: {k: v for k, v in cfg["sources"][n].items() if k != "files"}
            for n in names
        },
        "feather_m": cfg["feather_m"],
        "fine_blend_m": cfg.get("fine_blend_m"),
        "fill_tension_per_m2": cfg["fill_tension_per_m2"],
        "fill_land_cap_m": cfg.get("fill_land_cap_m"),
        "fill_fade_m": cfg.get("fill_fade_m"),
        "fill_land_fade_m": cfg.get("fill_land_fade_m"),
        "fill_min_survey_m2": cfg.get("fill_min_survey_m2"),
        "chart_rocks": cfg.get("chart_rocks"),
        "min_class_fragment_m2": cfg["min_class_fragment_m2"],
        # workers: scheduling; skip_pad_m: which blocks build, not what they hold
        "blocks": {
            k: v for k, v in cfg["blocks"].items() if k not in ("workers", "skip_pad_m")
        },
    }


def grid_id(g: Region) -> dict:
    return {
        "crs": g.crs,
        "transform": list(g.transform)[:6],
        "width": g.width,
        "height": g.height,
    }


def changed(old: dict | None, new: dict, prefix: str = "") -> list[str]:
    """Dotted names of the top-level and config entries that differ between two key descriptions."""
    if old is None:
        return ["(no key)"]
    out = []
    for k in sorted(set(old) | set(new)):
        a, b = old.get(k), new.get(k)
        if a == b:
            continue
        if isinstance(a, dict) and isinstance(b, dict) and k == "config":
            out += changed(a, b, f"{prefix}{k}.")
        else:
            out.append(f"{prefix}{k}")
    return out


def read(path: Path) -> dict | None:
    try:
        return json.loads(path.read_text())
    except (FileNotFoundError, json.JSONDecodeError):
        return None


def write(path: Path, obj: dict, indent: int | None = 1) -> None:
    """Write atomically, so a crash mid-write never leaves a key that looks valid."""
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(json.dumps(obj, indent=indent, sort_keys=True, default=str))
    tmp.replace(path)
