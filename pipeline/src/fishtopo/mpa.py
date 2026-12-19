"""California marine protected areas (CDFW ds582, ADR-045): boundaries cut to the region, plus one label
point per area, as GeoJSON for the app (`out/<region>/mpa.geojson`).

The statewide layer is small (~2 MB, ~155 areas), so it is fetched whole from CDFW's feature service and
cached in `raw/cdfw_mpa/`, keyed by the service's data edit date: a build refetches only when CDFW has
edited the layer. Offline, the newest cached copy is used."""

from __future__ import annotations

import json
import logging
from pathlib import Path

import httpx
from shapely import get_parts, make_valid
from shapely.geometry import MultiPolygon, mapping, shape
from shapely.geometry.base import BaseGeometry
from shapely.ops import polylabel

from .sources.http import USER_AGENT

log = logging.getLogger(__name__)

# Attributes kept for the app, renamed: CDFW field → ours.
FIELDS = {
    "FULLNAME": "name",
    "NAME": "label",
    "Type": "type",
    "CCR": "ccr",
    "Study_Regi": "study_region",
}


def fetch(mcfg: dict, raw: Path) -> Path:
    """The statewide layer as GeoJSON (lon/lat), cached per CDFW data edit date."""
    cache = raw / "cdfw_mpa"
    url = mcfg["service_url"].rstrip("/")
    try:
        info = _get_json(url, {"f": "json"})
        edited = info["editingInfo"]["dataLastEditDate"]
    except (httpx.HTTPError, KeyError, ValueError) as e:
        cached = sorted(cache.glob("ds582_*.geojson"))
        if not cached:
            raise
        log.warning("CDFW MPA service unreachable (%s): using %s", e, cached[-1].name)
        return cached[-1]
    dest = cache / f"ds582_{edited}.geojson"
    if dest.exists():
        return dest
    feats, offset = [], 0
    while (
        True
    ):  # ~155 features fit in one page today (maxRecordCount 2000); page anyway
        page = _get_json(
            f"{url}/query",
            {
                "where": "1=1",
                "outFields": ",".join(FIELDS),
                "outSR": "4326",
                "geometryPrecision": "6",  # ~0.1 m
                "resultOffset": str(offset),
                "f": "geojson",
            },
        )
        feats += page["features"]
        offset += len(page["features"])
        more = page.get("exceededTransferLimit") or page.get("properties", {}).get(
            "exceededTransferLimit"
        )
        if not more or not page["features"]:
            break
    log.info("CDFW MPAs: %d areas (edited %s)", len(feats), edited)
    cache.mkdir(parents=True, exist_ok=True)
    tmp = dest.with_suffix(".part")
    tmp.write_text(json.dumps({"type": "FeatureCollection", "features": feats}))
    tmp.rename(dest)
    return dest


def _get_json(url: str, params: dict) -> dict:
    r = httpx.get(url, params=params, headers={"User-Agent": USER_AGENT}, timeout=120)
    r.raise_for_status()
    d = r.json()
    if "error" in d:  # ArcGIS reports errors with HTTP 200
        raise ValueError(f"{url}: {d['error']}")
    return d


def clip(features: list[dict], area: BaseGeometry) -> list[dict]:
    """Areas cut to `area` (lon/lat), each followed by a Point feature to label it (on its largest
    piece, at the point farthest inside: labels stay inside thin or curved areas)."""
    out = []
    for f in features:
        g = make_valid(shape(f["geometry"])).intersection(area)
        polys = [p for p in get_parts(g) if p.geom_type == "Polygon" and not p.is_empty]
        if not polys:
            continue
        geom = polys[0] if len(polys) == 1 else MultiPolygon(polys)
        props = {ours: f["properties"].get(theirs) for theirs, ours in FIELDS.items()}
        biggest = max(polys, key=lambda p: p.area)
        at = polylabel(biggest, tolerance=biggest.length * 1e-3)
        out.append(
            {
                "type": "Feature",
                "properties": props,
                "geometry": _rounded(mapping(geom)),
            }
        )
        out.append(
            {"type": "Feature", "properties": props, "geometry": _rounded(mapping(at))}
        )
    return out


def _rounded(geo: dict, nd: int = 6) -> dict:
    def r(c):
        return (
            [round(v, nd) for v in c] if isinstance(c[0], float) else [r(x) for x in c]
        )

    return {"type": geo["type"], "coordinates": r(list(geo["coordinates"]))}


def build(mcfg: dict, raw: Path, area: BaseGeometry, dest: Path) -> int:
    """Writes the region's MPAs to `dest`; returns how many areas."""
    src = fetch(mcfg, raw)
    feats = clip(json.loads(src.read_text())["features"], area)
    dest.write_text(
        json.dumps(
            {"type": "FeatureCollection", "features": feats}, separators=(",", ":")
        )
    )
    n = len(feats) // 2
    log.info(
        "MPAs: %d areas in the region → %s (%.0f kB)",
        n,
        dest.name,
        dest.stat().st_size / 1e3,
    )
    return n
