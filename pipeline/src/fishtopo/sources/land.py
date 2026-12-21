"""Land polygons from OSM coastline ways via Overpass (ADR-011)."""

from __future__ import annotations

import json
from pathlib import Path

import httpx
from shapely import LineString, Polygon, box, ops, unary_union
from shapely.geometry import Point

from .http import USER_AGENT


def fetch(land_cfg: dict, raw_dir: Path, region_name: str, bbox) -> Path:
    dest = raw_dir / "osm" / f"coastline_{region_name}.json"
    if dest.exists():
        return dest
    w, s, e, n = bbox
    p = land_cfg["pad_deg"]
    q = f'[out:json][timeout:300];way["natural"="coastline"]({s - p},{w - p},{n + p},{e + p});out geom;'
    r = httpx.post(
        land_cfg["overpass_url"],
        data={"data": q},
        headers={"User-Agent": USER_AGENT},
        timeout=400,
    )
    r.raise_for_status()
    dest.parent.mkdir(parents=True, exist_ok=True)
    dest.write_text(r.text)
    return dest


def land_polygon(coastline_json: Path, bbox, pad_deg: float):
    """Land within the padded bbox, in lon/lat.

    OSM coastline ways have land on their left. Closed ways are islands/rocks; open ways are merged
    and used to split the padded box, keeping the pieces that lie to the left of the line.
    """
    w, s, e, n = bbox
    frame = box(
        w - pad_deg * 0.9, s - pad_deg * 0.9, e + pad_deg * 0.9, n + pad_deg * 0.9
    )
    ways = json.loads(coastline_json.read_text())["elements"]
    islands, lines = [], []
    for way in ways:
        coords = [(g["lon"], g["lat"]) for g in way["geometry"]]
        if len(coords) >= 4 and coords[0] == coords[-1]:
            islands.append(Polygon(coords).buffer(0))
        else:
            lines.append(LineString(coords))
    land = []
    if lines:
        merged = ops.linemerge(lines)
        clipped = merged.intersection(frame)
        pieces = ops.split(frame, clipped) if not clipped.is_empty else [frame]
        segs = list(getattr(clipped, "geoms", [clipped]))
        for piece in getattr(pieces, "geoms", pieces):
            if _left_of_coast(piece, segs):
                land.append(piece)
    return unary_union(land + islands).intersection(frame)


def _left_of_coast(piece, segs) -> bool:
    """Is this polygon on the land (left) side of the coastline segment nearest its interior?"""
    rp = piece.representative_point()
    seg = min(segs, key=lambda g: g.distance(rp))
    d = seg.project(rp)
    a = seg.interpolate(max(d - 1e-6, 0))
    b = seg.interpolate(min(d + 1e-6, seg.length))
    c = seg.interpolate(d)
    # Probe a point just left of the line (relative to its direction) and test which side we're on.
    dx, dy = b.x - a.x, b.y - a.y
    norm = (dx * dx + dy * dy) ** 0.5 or 1.0
    probe = Point(c.x - dy / norm * 1e-5, c.y + dx / norm * 1e-5)
    return piece.buffer(1e-9).contains(probe)
