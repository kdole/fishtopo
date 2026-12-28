"""NOAA BlueTopo tiles + contributor classes (data-sources.md §BlueTopo, ADR-010)."""

from __future__ import annotations

import re
import sqlite3
import xml.etree.ElementTree as ET
from dataclasses import dataclass
from pathlib import Path

import httpx
from shapely import box, wkb

from .http import USER_AGENT, download

# Contributor classes (ADR-010). Values written to the source-class raster are defined in merge.py.
MODERN, CHART, OLD = "modern", "chart", "old"


def _latest_scheme_key(bucket_url: str, prefix: str) -> str:
    r = httpx.get(
        f"{bucket_url}/?list-type=2&prefix={prefix}",
        headers={"User-Agent": USER_AGENT},
        timeout=60,
    )
    r.raise_for_status()
    keys = re.findall(r"<Key>([^<]+\.gpkg)</Key>", r.text)
    if not keys:
        raise RuntimeError("no BlueTopo tile scheme found")
    return max(keys)


def _gpkg_geom(blob: bytes):
    flags = blob[3]
    env_len = {0: 0, 1: 32, 2: 48, 3: 48, 4: 64}[(flags >> 1) & 0b111]
    return wkb.loads(bytes(blob[8 + env_len :]))


def tiles_for_bbox(gpkg: Path, bbox) -> list[dict]:
    """Tile records whose footprint meets `bbox` (lon/lat W S E N, or a lon/lat shapely geometry:
    a region polygon, ADR-020)."""
    q = bbox if hasattr(bbox, "intersects") else box(*bbox)
    con = sqlite3.connect(gpkg)
    try:
        table = con.execute(
            "select table_name from gpkg_contents where data_type='features'"
        ).fetchone()[0]
        gcol = con.execute("select column_name from gpkg_geometry_columns").fetchone()[
            0
        ]
        cols = [r[1] for r in con.execute(f'pragma table_info("{table}")')]
        out = []
        for row in con.execute(f'select * from "{table}"'):
            rec = dict(zip(cols, row))
            if rec.get("GeoTIFF_Link") and _gpkg_geom(rec[gcol]).intersects(q):
                out.append({k: v for k, v in rec.items() if k != gcol})
        return out
    finally:
        con.close()


def fetch(
    src_cfg: dict, raw_dir: Path, bbox, checksums: dict[Path, str] | None = None
) -> list[Path]:
    """Tiles (and their attribute tables) under `bbox` (or a lon/lat geometry); their published SHA-256s go into `checksums`."""
    d = raw_dir / "bluetopo"
    checksums = {} if checksums is None else checksums
    if pin := src_cfg.get("scheme"):  # one release, not the newest (ADR-093)
        key = src_cfg["scheme_prefix"] + pin
    else:
        key = _latest_scheme_key(src_cfg["bucket_url"], src_cfg["scheme_prefix"])
    gpkg = download(f"{src_cfg['bucket_url']}/{key}", d / "scheme" / Path(key).name)
    paths = []
    for t in tiles_for_bbox(gpkg, bbox):
        name = Path(t["GeoTIFF_Link"]).name
        tif = download(t["GeoTIFF_Link"], d / name, t["GeoTIFF_SHA256_Checksum"])
        rat = download(t["RAT_Link"], d / (name + ".aux.xml"), t["RAT_SHA256_Checksum"])
        checksums[tif], checksums[rat] = (
            t["GeoTIFF_SHA256_Checksum"],
            t["RAT_SHA256_Checksum"],
        )
        paths.append(tif)
    return paths


def surveys(tif: Path) -> set[str]:
    """The surveys (`survey_name`) in a tile's attribute table."""
    rat = ET.parse(str(tif) + ".aux.xml").getroot().find(".//GDALRasterAttributeTable")
    i = [f.find("Name").text for f in rat.findall("FieldDefn")].index(
        "source_survey_id"
    )
    return {survey_name(r.findall("F")[i].text) for r in rat.findall("Row")}


@dataclass(frozen=True)
class Contributor:
    """One row of a tile's raster attribute table, as the merge uses it."""

    cls: str  # MODERN, CHART or OLD (ADR-010)
    year: int  # survey start year
    survey: str  # the survey it comes from (`survey_name`)
    h_uncert_m: float  # horizontal_uncert_fixed: how far a sounding may be from where it's drawn
    topo_only: bool = (
        False  # lidar with no seabed: its water is the sea surface (ADR-041)
    )


def survey_name(source_survey_id: str) -> str:
    """The survey a contributor comes from: BlueTopo lists a survey's soundings and its gridded or
    interpolated parts as separate contributors (`H05395`, `H05395.interpolated`)."""
    return re.sub(r"\.(interpolated|upsampled)$", "", source_survey_id or "")


def contributor_table(
    aux_xml: Path,
    modern_min_year: int,
    max_h_uncert_m: float | None = None,
    topo_only: tuple[str, ...] | list[str] = (),
) -> dict[int, Contributor]:
    """Contributor id → `Contributor` from the tile's raster attribute table (ADR-010, ADR-040).
    Chart-derived, pre-`modern_min_year` and interpolated contributors are low-confidence; so are
    those whose horizontal uncertainty is above `max_h_uncert_m` (compilations such as GMRT's 61 m
    grid, enlarged onto BlueTopo's cells by repeating values), as CHART. Contributors whose survey id
    starts with one of `topo_only` are marked `topo_only` (ADR-041)."""
    rat = ET.parse(aux_xml).getroot().find(".//GDALRasterAttributeTable")
    names = [f.find("Name").text for f in rat.findall("FieldDefn")]
    out = {}
    for row in rat.findall("Row"):
        v = dict(zip(names, [f.text for f in row.findall("F")]))
        sid = v.get("source_survey_id") or ""
        year = int((v.get("survey_date_start") or "0")[:4] or 0)
        try:
            hu = float(v.get("horizontal_uncert_fixed") or "nan")
        except ValueError:
            hu = float("nan")
        if "Chart" in sid or "Generalization" in sid:
            c = CHART
        elif year < modern_min_year or sid.endswith(".interpolated"):
            c = OLD
        elif max_h_uncert_m is not None and hu > max_h_uncert_m:
            c = CHART
        else:
            c = MODERN
        topo = any(sid.startswith(t) for t in topo_only)
        out[int(v["value"])] = Contributor(c, year, survey_name(sid), hu, topo)
    return out
