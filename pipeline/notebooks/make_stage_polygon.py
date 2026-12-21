"""Outlines for the region `norcal` (ADR-057): the area to build now (`polygon`: open coast between two
latitudes out to 20 nm, 3 nm past the Farallones and
Cordell Bank's groundfish closure, and SF Bay to the Carquinez Strait) and the one it
grows to (`final_polygon`: Cape Mendocino to Point Sur, 105 nm out). Grown 500 m inland, simplified
150 m (final: 1 km). Prints YAML; writes a preview PNG.

Run: uv run python notebooks/make_stage_polygon.py OUT.png [--south 37.15] [--north 38.34] [--no-bay]
"""

import argparse
import json
import sys

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt
import shapely
from pyproj import Transformer
from shapely import LineString, Point, box, ops
from shapely.geometry.polygon import orient

from fishtopo import mpa
from fishtopo.config import dirs, load_config
from fishtopo.sources import land

ap = argparse.ArgumentParser()
ap.add_argument("out")
ap.add_argument("--south", type=float, default=37.15)
ap.add_argument("--north", type=float, default=38.34)
ap.add_argument("--no-bay", action="store_true")
args = ap.parse_args()
NM = 1852.0
GATES = [  # lines across narrow water to cut off (lon/lat, each end on land)
    [(-122.687, 37.9085), (-122.678, 37.9085)],  # Bolinas Lagoon inlet
    [
        (-122.1235, 38.010),
        (-122.1235, 38.075),
    ],  # Benicia bridge: end of the Carquinez Strait
]
# Unsurveyed water, left out whole (mouth, a point inside): BlueTopo carries the hills' heights across
# Drakes Estero, which drew 860 ha of it as land (ADR-058)
UNSURVEYED = [([(-122.9345, 38.031), (-122.9255, 38.031)], (-122.942, 38.05))]
if args.no_bay:
    GATES.append([(-122.4775, 37.808), (-122.4795, 37.830)])  # Golden Gate Bridge

cfg = load_config()
W, S, E, N = cfg["regions"]["norcal"]["bbox"]
to_u = Transformer.from_crs("EPSG:4326", "EPSG:26910", always_xy=True).transform
to_ll = Transformer.from_crs("EPSG:26910", "EPSG:4326", always_xy=True).transform


def band(s, n):
    return ops.transform(to_u, shapely.segmentize(box(W, s, E, n), 0.002))


L = land.land_polygon(
    dirs(cfg, "norcal")["raw"] / "osm/coastline_norcal.json", (W, S, E, N), 0.03
)
Lu = ops.transform(to_u, L)
parts = sorted(Lu.geoms, key=lambda g: -g.area)
mainland = parts[0]
faral = shapely.union_all(
    [g for g in parts if Point(to_u(-123.03, 37.72)).distance(g) < 8000]
)

cordell = ops.transform(  # whole, or anglers see only part of the closure (Krishna, 2026-12-21)
    to_u,
    next(
        shapely.Polygon(a["points"])
        for a in json.loads(mpa.FEDERAL.read_text())["areas"]
        if a["label"].startswith("Cordell")
    ),
)


def outline(s, n, reach_nm, simplify, gates, unsurveyed=()):
    b = band(s, n)
    sea = b.difference(Lu)
    for gl in [*gates, *(m for m, _ in unsurveyed)]:
        sea = sea.difference(ops.transform(to_u, LineString(gl)).buffer(3))
    ocean = next(g for g in sea.geoms if g.contains(Point(to_u(-123.2, 37.5))))
    reach = mainland.intersection(b).simplify(200).buffer(reach_nm * NM, 32)
    if reach_nm < 50:
        reach = reach.union(faral.buffer(3 * NM, 64))
        if n > 37.95:
            reach = reach.union(cordell.buffer(3 * NM, 64))
    west = reach.convex_hull if reach_nm < 50 else reach
    area = max(shapely.get_parts(ocean.intersection(west)), key=lambda g: g.area)
    grown = area.simplify(30).buffer(500, join_style="mitre").intersection(b)
    simp = grown.simplify(simplify)
    simp = max(shapely.get_parts(simp), key=lambda g: g.area)
    simp = shapely.Polygon(simp.exterior).buffer(0)
    for _, inside in unsurveyed:
        water = next(g for g in sea.geoms if g.contains(Point(to_u(*inside))))
        cut = simp.difference(shapely.Polygon(water.exterior).simplify(20))
        simp = max(shapely.get_parts(cut), key=lambda g: g.area)
        simp = shapely.Polygon(simp.exterior)
    print(
        f"sea {area.area / 1e6:.0f} km², outline {simp.area / 1e6:.0f} km², "
        f"{len(simp.exterior.coords)} vertices, "
        f"sea left out {area.difference(simp).area / 1e6:.2f} km²",
        file=sys.stderr,
    )
    return orient(ops.transform(to_ll, simp), sign=-1.0)


now = outline(args.south, args.north, 20, 150, GATES, UNSURVEYED)
final = outline(36.28, 40.46, 105, 1000, [])
print("final bounds", final.bounds, "inside the bbox:", box(W, S, E, N).contains(final),
      "holds the stage:", final.buffer(0.012).contains(now), file=sys.stderr)  # fmt: skip
for key, g in (("polygon", now), ("final_polygon", final)):
    print(f"    {key}:")
    row = [f"[{x:.4f}, {y:.4f}]" for x, y in list(g.exterior.coords)[:-1]]
    lines = [", ".join(row[i : i + 6]) for i in range(0, len(row), 6)]
    print("      [" + ",\n       ".join(lines) + "]")

fig, axs = plt.subplots(1, 2, figsize=(16, 9))
for ax, g in zip(axs, (now, final)):
    for p in L.geoms:
        ax.fill(*p.exterior.xy, color="tan", lw=0)
    ax.plot(*g.exterior.xy, "r-", lw=1)
    x0, y0, x1, y1 = g.bounds
    ax.set_xlim(x0 - 0.1, x1 + 0.1)
    ax.set_ylim(y0 - 0.1, y1 + 0.1)
    ax.set_aspect(1.27)
fig.tight_layout()
fig.savefig(args.out, dpi=70)
