"""NOAA ENC cells (S-57) for a region (ADR-046): pick them from NOAA's product catalogue, download the
zips, read object classes with GDAL's S57 driver (weekly updates applied, straight from the zip)."""

from __future__ import annotations

import json
import logging
import os
import subprocess
import time
import xml.etree.ElementTree as ET
from dataclasses import dataclass
from pathlib import Path

import httpx
from shapely import union_all
from shapely.geometry import Polygon
from shapely.geometry.base import BaseGeometry

from .http import USER_AGENT, download

log = logging.getLogger(__name__)

# SPLIT_MULTIPOINT: one feature per sounding; LNAM_REFS / RETURN_LINKAGES off: plain attribute tables.
S57_OPTIONS = "UPDATES=APPLY,SPLIT_MULTIPOINT=ON,LNAM_REFS=OFF,RETURN_LINKAGES=OFF"


@dataclass(frozen=True)
class Cell:
    name: str  # e.g. US4CA1AJ; the third character is the usage band (1 overview … 6 berthing)
    band: int
    edition: int
    update: int
    zip_url: str
    coverage: BaseGeometry  # lon/lat, from the catalogue's panels

    @property
    def version(self) -> str:
        return f"{self.name}_e{self.edition}u{self.update}"


def catalogue(ecfg: dict, raw: Path) -> Path:
    """NOAA's ENC product catalogue (~10 MB XML), refetched when older than `catalog_max_age_h`;
    offline, the cached copy."""
    dest = raw / "noaa_enc" / "ENCProdCat.xml"
    fresh = (
        dest.exists()
        and time.time() - dest.stat().st_mtime < ecfg["catalog_max_age_h"] * 3600
    )
    if fresh:
        return dest
    try:
        r = httpx.get(
            ecfg["catalog_url"], headers={"User-Agent": USER_AGENT}, timeout=120
        )
        r.raise_for_status()
    except httpx.HTTPError as e:
        if dest.exists():
            log.warning("ENC catalogue unreachable (%s): using the cached copy", e)
            return dest
        raise
    dest.parent.mkdir(parents=True, exist_ok=True)
    dest.write_bytes(r.content)
    return dest


def parse_catalogue(xml: Path) -> list[Cell]:
    """Active cells with their coverage (panels of type E)."""
    cells = []
    for c in ET.parse(xml).getroot().iter("cell"):
        if c.findtext("status") != "Active":
            continue
        panels = []
        for p in c.iter("panel"):
            if p.findtext("type") != "E":
                continue
            pts = [
                (float(v.findtext("long")), float(v.findtext("lat")))
                for v in p.iter("vertex")
            ]
            if len(pts) >= 3:
                panels.append(Polygon(pts).buffer(0))
        if not panels:
            continue
        name = c.findtext("name")
        cells.append(
            Cell(
                name=name,
                band=int(name[2]),
                edition=int(c.findtext("edtn")),
                update=int(c.findtext("updn")),
                zip_url=c.findtext("zipfile_location"),
                coverage=union_all(panels),
            )
        )
    return cells


def select(cells: list[Cell], area: BaseGeometry, min_band: int) -> list[Cell]:
    """Cells of band ≥ `min_band` whose coverage meets `area`."""
    return [c for c in cells if c.band >= min_band and c.coverage.intersects(area)]


def fetch(ecfg: dict, raw: Path, area: BaseGeometry) -> list[tuple[Cell, Path]]:
    """The region's cells, each as (cell, zip). A zip is named by edition and update, so a new NOAA
    release is downloaded and the older one removed."""
    cells = select(parse_catalogue(catalogue(ecfg, raw)), area, ecfg["min_band"])
    out = []
    for c in cells:
        dest = raw / "noaa_enc" / f"{c.version}.zip"
        if not dest.exists():
            download(c.zip_url, dest)
            for old in dest.parent.glob(f"{c.name}_e*.zip"):
                if old != dest:
                    old.unlink()
        out.append((c, dest))
    log.info("ENC: %d cells (bands %s)", len(out), sorted({c.band for c, _ in out}))
    return out


def read_cell(zip_path: Path, cell: str, classes) -> dict[str, list[dict]]:
    """GeoJSON features of the given S-57 object classes, per class (absent classes: empty). One
    `ogrinfo -json -features` run per cell (naming a class the cell lacks would fail the run)."""
    src = f"/vsizip/{zip_path}/ENC_ROOT/{cell}/{cell}.000"
    r = subprocess.run(
        ["ogrinfo", "-ro", "-json", "-features", src],
        capture_output=True,
        text=True,
        check=True,
        env={**os.environ, "OGR_S57_OPTIONS": S57_OPTIONS},
    )
    layers = {
        lyr["name"]: lyr.get("features", []) for lyr in json.loads(r.stdout)["layers"]
    }
    return {c: [f for f in layers.get(c, []) if f.get("geometry")] for c in classes}
