"""USGS DS 781 / CSMP map-area bathymetry (data-sources.md §CSMP)."""

from __future__ import annotations

import zipfile
from pathlib import Path

from .http import download


def fetch(src_cfg: dict, raw_dir: Path) -> Path:
    d = raw_dir / "csmp"
    tif = d / src_cfg["tif"]
    if not tif.exists():
        z = download(src_cfg["url"], d / Path(src_cfg["url"]).name)
        with zipfile.ZipFile(z) as zf:
            root = d.resolve()
            for m in zf.infolist():  # refuse entries that would land outside d
                if not (d / m.filename).resolve().is_relative_to(root):
                    raise ValueError(f"unsafe path in zip: {m.filename}")
            zf.extractall(d / Path(src_cfg["tif"]).parts[0])
    return tif
