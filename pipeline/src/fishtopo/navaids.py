"""Hazards and aids to navigation from NOAA ENCs (ADR-046) → `out/<region>/navaids.pmtiles`.

Per region: the ENC cells over it (bands ≥ `min_band`) → rocks, obstructions, wrecks, kelp, buoys,
beacons, lights and fog signals. Where cells of different bands overlap, only the most detailed band's
objects are kept (each band's `M_COVR` coverage minus that of finer bands). Lights and fog signals are
attached to the buoy or beacon they stand on; the rest stay as lights (lighthouses, lights on land).
S-57 codes are decoded here into plain-language text, so the app only displays it. Depths: S-57
`VALSOU` is metres below chart datum (MLLW for NOAA); stored as `elev_m` (positive up, ADR-005). Crowded
hazards get a zoom to appear at (`show_z`, ADR-074)."""

from __future__ import annotations

import json
import logging
import math
import subprocess
from pathlib import Path

from shapely import STRtree, union_all
from shapely.geometry import mapping, shape
from shapely.geometry.base import BaseGeometry

from .sources import noaa_enc

log = logging.getLogger(__name__)

HAZARDS = ("UWTROC", "OBSTRN", "WRECKS")
THIN_ORDER = ("wreck", "obstruction", "rock")  # who gets the room first (ADR-074)
THIN_PX = 20  # least distance between hazards drawn while zoomed out
THIN_ZOOMS = range(12, 16)  # hazards are drawn from z12, all of them from z16
BUOYS = ("BOYLAT", "BOYSAW", "BOYSPP", "BOYCAR", "BOYISD")
BEACONS = ("BCNLAT", "BCNSPP", "BCNCAR", "BCNISD", "BCNSAW")
STRUCTURES = (
    "LNDMRK",
    "BUISGL",
)  # not drawn: they only name the lights standing on them (lighthouses)
CLASSES = (
    *HAZARDS,
    "WEDKLP",
    *BUOYS,
    *BEACONS,
    "LIGHTS",
    "FOGSIG",
    *STRUCTURES,
    "M_COVR",
)

# S-57 attribute values (IHO S-57 Appendix A, Object Catalogue).
WATLEV = {
    1: "partly submerged at high water",
    2: "always dry",
    3: "always under water",
    4: "covers and uncovers",
    5: "awash",
    6: "subject to flooding",
    7: "floating",
}
CATOBS = {
    1: "snag / stump",
    2: "wellhead",
    3: "diffuser",
    4: "crib",
    5: "fish haven",
    6: "foul area",
    7: "foul ground",
    8: "ice boom",
    9: "ground tackle",
    10: "boom",
}
CATWRK = {
    1: "Wreck, not dangerous",
    2: "Wreck, dangerous",
    3: "Wreck remains",
    4: "Wreck, masts showing",
    5: "Wreck, hull showing",
}
COLOUR = {
    1: ("white", "W", "#ffffff"),
    2: ("black", "B", "#222222"),
    3: ("red", "R", "#d32f2f"),
    4: ("green", "G", "#2e7d32"),
    5: ("blue", "Bu", "#1565c0"),
    6: ("yellow", "Y", "#fbc02d"),
    7: ("grey", "Gy", "#9e9e9e"),
    8: ("brown", "Br", "#795548"),
    9: ("amber", "Am", "#ffb300"),
    10: ("violet", "Vi", "#7b1fa2"),
    11: ("orange", "Or", "#ef6c00"),
    12: ("magenta", "M", "#c2185b"),
    13: ("pink", "Pk", "#f48fb1"),
}
LITCHR = {
    1: "F",
    2: "Fl",
    3: "LFl",
    4: "Q",
    5: "VQ",
    6: "UQ",
    7: "Iso",
    8: "Oc",
    9: "IQ",
    10: "IVQ",
    11: "IUQ",
    12: "Mo",
    13: "FFl",
    14: "Fl+LFl",
    15: "Oc+Fl",
    16: "F+LFl",
    17: "Al.Oc",
    18: "Al.LFl",
    19: "Al.Fl",
    25: "Q+LFl",
    26: "VQ+LFl",
    27: "UQ+LFl",
    28: "Al",
    29: "Al.F+Fl",
}
BOYSHP = {
    1: "nun",
    2: "can",
    3: "spherical",
    4: "pillar",
    5: "spar",
    6: "barrel",
    7: "super",
    8: "ice",
}
BUOY_KIND = {
    "BOYLAT": "",
    "BOYSAW": "safe-water ",
    "BOYSPP": "special ",
    "BOYCAR": "cardinal ",
    "BOYISD": "isolated-danger ",
}
BEACON_KIND = {
    "BCNLAT": "",
    "BCNSAW": "safe-water ",
    "BCNSPP": "special ",
    "BCNCAR": "cardinal ",
    "BCNISD": "isolated-danger ",
}
FT_PER_M = 1 / 0.3048


def _codes(v) -> list[int]:
    """S-57 list attributes come back as ['3', '4'] or '3,4' or 3; → [3, 4]."""
    if v is None or v == "":
        return []
    if isinstance(v, list):
        return [int(x) for x in v if str(x).strip()]
    return [int(x) for x in str(v).split(",") if x.strip()]


def _code(v) -> int | None:
    c = _codes(v)
    return c[0] if c else None


def light_text(p: dict) -> str:
    """Chart-style light description, e.g. "Fl(2) W 15s 24M"."""
    parts = []
    chr_ = LITCHR.get(_code(p.get("LITCHR")) or 0, "")
    grp = (p.get("SIGGRP") or "").strip()
    if grp in ("()", "(1)"):
        grp = ""
    if chr_:
        parts.append(chr_ + grp)
    cols = "".join(COLOUR[c][1] for c in _codes(p.get("COLOUR")) if c in COLOUR)
    if cols:
        parts.append(cols)
    if p.get("SIGPER"):
        parts.append(f"{float(p['SIGPER']):g}s")
    if p.get("HEIGHT"):
        parts.append(f"{round(float(p['HEIGHT']) * FT_PER_M)}ft")
    if p.get("VALNMR"):
        parts.append(f"{float(p['VALNMR']):g}M")
    return " ".join(parts)


def _elev(p: dict) -> float | None:
    v = p.get("VALSOU")
    return None if v is None else round(-float(v), 2)


def describe(cls: str, p: dict) -> dict:
    """Display properties for one S-57 object: kind (map symbol family), sym, desc, name, elev_m, color."""
    name = p.get("OBJNAM") or None
    wl = WATLEV.get(_code(p.get("WATLEV")) or 0)
    out: dict = {
        "name": name,
        "elev_m": _elev(p),
        "year": (p.get("SORDAT") or "")[:4] or None,
    }
    if cls == "UWTROC":
        w = _code(p.get("WATLEV"))
        sym = {4: "rock-uncovers", 5: "rock-awash"}.get(w or 0, "rock")
        out |= {"kind": "rock", "sym": sym, "desc": "Rock" + (f", {wl}" if wl else "")}
    elif cls == "OBSTRN":
        cat = CATOBS.get(_code(p.get("CATOBS")) or 0)
        desc = "Obstruction" + (f" ({cat})" if cat else "") + (f", {wl}" if wl else "")
        out |= {"kind": "obstruction", "sym": "obstruction", "desc": desc}
    elif cls == "WRECKS":
        c = _code(p.get("CATWRK"))
        desc = CATWRK.get(c or 0, "Wreck") + (f", {wl}" if wl else "")
        out |= {
            "kind": "wreck",
            "sym": "wreck-dangerous" if c == 2 else "wreck",
            "desc": desc,
        }
    elif cls == "WEDKLP":
        out |= {"kind": "kelp", "sym": "kelp", "desc": "Kelp"}
    elif cls in BUOYS or cls in BEACONS:
        cols = [COLOUR[c] for c in _codes(p.get("COLOUR")) if c in COLOUR]
        colour = " and ".join(dict.fromkeys(c[0] for c in cols))
        if cls in BUOYS:
            shp = BOYSHP.get(_code(p.get("BOYSHP")) or 0, "")
            what = f"{BUOY_KIND[cls]}{shp + ' ' if shp else ''}buoy"
            kind = "buoy"
        else:
            what = f"{BEACON_KIND[cls]}beacon"
            kind = "beacon"
        desc = (f"{colour} {what}" if colour else what).strip()
        out |= {
            "kind": kind,
            "sym": kind,
            "desc": desc[0].upper() + desc[1:],
            "color": cols[0][2] if cols else "#9e9e9e",
            "color2": cols[1][2] if len(cols) > 1 else None,
        }
    elif cls == "LIGHTS":
        cols = [COLOUR[c] for c in _codes(p.get("COLOUR")) if c in COLOUR]
        out |= {
            "kind": "light",
            "sym": "light",
            "desc": "Light",
            "light": light_text(p),
            "color": cols[0][2] if cols else "#c2185b",
        }
    elif cls == "FOGSIG":
        out |= {"kind": "fog", "sym": "fog", "desc": "Fog signal"}
    elif cls in STRUCTURES:
        out |= {"kind": "structure"}
    return {k: v for k, v in out.items() if v is not None}


def own_coverage(covr: list[tuple[int, BaseGeometry]]) -> dict[int, BaseGeometry]:
    """Per band, its cells' coverage minus that of every finer band: where that band is the best."""
    by_band: dict[int, BaseGeometry] = {}
    for band, g in covr:
        by_band[band] = by_band[band].union(g) if band in by_band else g
    out = {}
    for b, g in by_band.items():
        finer = [h for k, h in by_band.items() if k > b]
        out[b] = g.difference(union_all(finer)) if finer else g
    return out


def keep_best(
    feats: list[tuple[int, str, dict, BaseGeometry]], own: dict[int, BaseGeometry]
):
    """Features of the band that is the best where they lie: points by position; lines and areas cut
    to their band's own coverage."""
    out = []
    for band, cls, p, g in feats:
        mine = own.get(band)
        if mine is None:
            continue
        if g.geom_type == "Point":
            if mine.intersects(g):
                out.append((band, cls, p, g))
        else:
            cut = g.intersection(mine)
            if not cut.is_empty:
                out.append((band, cls, p, cut))
    return out


def _near(feats: list[dict], max_m: float):
    """A function giving, for a point geometry, the features of `feats` within `max_m` (nearest first)."""
    geoms = [shape(f["geometry"]) for f in feats]
    tree = STRtree(geoms) if geoms else None

    def find(g) -> list[dict]:
        if tree is None:
            return []
        cos = max(math.cos(math.radians(g.y)), 0.1)
        dist = {
            int(i): math.hypot((geoms[i].x - g.x) * cos, geoms[i].y - g.y) * 111_000
            for i in tree.query(g.buffer(max_m / 111_000 / cos))
        }
        return [
            feats[i]
            for i, d in sorted(dist.items(), key=lambda kv: kv[1])
            if d <= max_m
        ]

    return find


def attach_lights(
    points: list[dict], max_m: float = 5.0, structure_m: float = 10.0
) -> list[dict]:
    """Lights and fog signals on a buoy or beacon (within `max_m`) become its `light` / `fog`
    properties; other lights are kept (named after a landmark or building within `structure_m`:
    lighthouses), fog signals without a buoy or beacon dropped. Structures themselves are dropped."""
    kind = lambda f: f["properties"]["kind"]
    on_aid = _near([f for f in points if kind(f) in ("buoy", "beacon")], max_m)
    on_structure = _near(
        [f for f in points if kind(f) == "structure" and f["properties"].get("name")],
        structure_m,
    )
    others = [f for f in points if kind(f) not in ("light", "fog", "structure")]
    lone_lights = []
    for f in points:
        p = f["properties"]
        if p["kind"] not in ("light", "fog"):
            continue
        g = shape(f["geometry"])
        near = on_aid(g)
        if not near:
            if p["kind"] == "light":
                if "name" not in p and (s := on_structure(g)):
                    p["name"] = s[0]["properties"]["name"]
                lone_lights.append(f)
            continue
        aid = near[0]["properties"]
        if p["kind"] == "fog":
            aid["fog"] = True
        elif p.get("light"):
            lights = [t for t in aid.get("light", "").split("; ") if t]
            if p["light"] not in lights:
                aid["light"] = "; ".join([*lights, p["light"]])
    # sector lights on one lighthouse: one feature, all characteristics
    merged: dict[tuple, dict] = {}
    for f in lone_lights:
        key = tuple(round(c, 5) for c in f["geometry"]["coordinates"])
        if key in merged:
            m = merged[key]["properties"]
            if f["properties"].get("light") and f["properties"]["light"] not in m.get(
                "light", ""
            ):
                m["light"] = "; ".join(
                    t for t in (m.get("light"), f["properties"]["light"]) if t
                )
        else:
            merged[key] = f
    return others + list(merged.values())


def thin(
    feats: list[dict], px: float = THIN_PX, zooms: range = THIN_ZOOMS
) -> list[dict]:
    """Gives each hazard point `show_z`, the first map zoom it is drawn at (ADR-074), so that at
    every zoom in `zooms` those drawn are at least `px` screen pixels apart; past them all are. A
    hazard still hidden always has a drawn one within `px`, so none on its own is ever left out.
    Wrecks first, then obstructions, then rocks; the highest charted first within each."""
    pts = [
        f
        for f in feats
        if f["geometry"]["type"] == "Point" and f["properties"]["kind"] in THIN_ORDER
    ]
    xy = []  # Web Mercator as a fraction of the world's width
    for f in pts:
        lon, lat = f["geometry"]["coordinates"]
        xy.append((lon / 360, math.asinh(math.tan(math.radians(lat))) / (2 * math.pi)))

    def rank(i: int):
        p = pts[i]["properties"]
        return THIN_ORDER.index(p["kind"]), -p.get("elev_m", -math.inf), xy[i]

    order = sorted(range(len(pts)), key=rank)
    shown: dict[int, int] = {}
    for z in zooms:
        d = px / (512 * 2**z)  # MapLibre's zoom: a world 512 px wide at z0
        cells: dict[tuple[int, int], list[int]] = {}
        # those of the zooms before stay, then as many more as fit
        for i in [*shown, *(i for i in order if i not in shown)]:
            cx, cy = int(xy[i][0] // d), int(xy[i][1] // d)
            if i not in shown:
                near = (
                    j
                    for a in (-1, 0, 1)
                    for b in (-1, 0, 1)
                    for j in cells.get((cx + a, cy + b), ())
                )
                if any(math.dist(xy[i], xy[j]) < d for j in near):
                    continue
                shown[i] = z
            cells.setdefault((cx, cy), []).append(i)
    for i, f in enumerate(pts):
        f["properties"]["show_z"] = shown.get(i, zooms.stop)
    return feats


def _rounded(geo: dict, nd: int = 7) -> dict:
    def r(c):
        return (
            [round(v, nd) for v in c]
            if isinstance(c[0], (int, float))
            else [r(x) for x in c]
        )

    return {"type": geo["type"], "coordinates": r(list(geo["coordinates"]))}


def features(cells: list[tuple[noaa_enc.Cell, Path]], area: BaseGeometry) -> list[dict]:
    """The region's hazards and aids as GeoJSON features with display properties."""
    raw, covr = [], []
    for cell, zp in cells:
        for cls, fs in noaa_enc.read_cell(zp, cell.name, CLASSES).items():
            for f in fs:
                g = shape(f["geometry"])
                if cls == "M_COVR":
                    if f["properties"].get("CATCOV") == 1:
                        covr.append((cell.band, g))
                else:
                    raw.append((cell.band, cls, f["properties"], g))
    best = keep_best(raw, own_coverage(covr))
    out = []
    for band, cls, p, g in best:
        g = g if g.geom_type == "Point" else g.intersection(area)
        if g.is_empty or (g.geom_type == "Point" and not area.intersects(g)):
            continue
        props = describe(cls, p) | {"band": band}
        out.append(
            {"type": "Feature", "properties": props, "geometry": _rounded(mapping(g))}
        )
    pts = [f for f in out if f["geometry"]["type"] == "Point"]
    rest = [
        f
        for f in out
        if f["geometry"]["type"] != "Point" and f["properties"]["kind"] != "structure"
    ]
    return thin(attach_lights(pts)) + rest


def build(ecfg: dict, raw: Path, work: Path, area: BaseGeometry, dest: Path) -> int:
    """Fetches the cells, writes `work/navaids.geojson` and `dest` (vector PMTiles, layer `navaids`)."""
    cells = noaa_enc.fetch(ecfg, raw, area)
    feats = features(cells, area)
    work.mkdir(parents=True, exist_ok=True)
    gj = work / "navaids.geojson"
    gj.write_text(json.dumps({"type": "FeatureCollection", "features": feats}))
    counts: dict[str, int] = {}
    for f in feats:
        counts[f["properties"]["kind"]] = counts.get(f["properties"]["kind"], 0) + 1
    log.info("navaids: %s", ", ".join(f"{k} {v}" for k, v in sorted(counts.items())))
    dest.unlink(missing_ok=True)
    subprocess.run(
        [
            "tippecanoe",
            "-q",
            "-o",
            str(dest),
            "-l",
            "navaids",
            "-Z",
            str(ecfg["min_zoom"]),
            "-z",
            str(ecfg["max_zoom"]),
            "-r1",  # keep every point at every zoom; the app decides what shows when
            "--no-feature-limit",
            "--no-tile-size-limit",
            "--force",
            str(gj),
        ],
        check=True,
    )
    log.info("navaids → %s (%.0f kB)", dest.name, dest.stat().st_size / 1e3)
    return len(feats)
