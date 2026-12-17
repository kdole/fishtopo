"""Region polygon for an open-coast region (ADR-020): open ocean between two latitudes (SF Bay cut at the
Golden Gate Bridge, Bolinas Lagoon at its inlet), out to 20 nm from the mainland or 3 nm past the
Farallones, grown 500 m inland, simplified 150 m. Prints the YAML vertex list; writes a preview PNG.

Run: uv run python notebooks/make_polygon.py COASTLINE.json OUT.png [--south 37.15] [--north 37.935]
     [--bbox W S E N]   (defaults: duxbury-pigeonpt as built 2026-12-16)
COASTLINE.json: an Overpass coastline cache (`data/raw/osm/coastline_<region>.json`) covering the bbox
plus `land.pad_deg`.
"""

import argparse
import sys
from pathlib import Path

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt
from pyproj import Transformer
from shapely import LineString, Point, box, ops
from shapely.geometry.polygon import orient

from fishtopo.sources import land

ap = argparse.ArgumentParser()
ap.add_argument("coastline")
ap.add_argument("out")
ap.add_argument("--south", type=float, default=37.15)
ap.add_argument("--north", type=float, default=37.935)
ap.add_argument("--bbox", type=float, nargs=4, default=[-123.20, 37.14, -122.28, 37.95])
args = ap.parse_args()
BBOX = tuple(args.bbox)
S, N = args.south, args.north
NM = 1852.0
GATES = [  # lon/lat lines across narrow water to cut off (each end on land)
    [(-122.4775, 37.808), (-122.4795, 37.830)],  # Golden Gate Bridge
    [(-122.687, 37.9085), (-122.678, 37.9085)],  # Bolinas Lagoon inlet
]

to_u = Transformer.from_crs("EPSG:4326", "EPSG:26910", always_xy=True).transform
to_ll = Transformer.from_crs("EPSG:26910", "EPSG:4326", always_xy=True).transform
L = land.land_polygon(Path(args.coastline), BBOX, 0.03)
Lu = ops.transform(to_u, L)
parts = sorted(getattr(Lu, "geoms", [Lu]), key=lambda g: -g.area)
mainland = parts[0]
faral = [g for g in parts if Point(to_u(-123.03, 37.72)).distance(g) < 8000]
print("Farallon pieces:", len(faral), file=sys.stderr)

from shapely import segmentize, unary_union

frame = ops.transform(to_u, segmentize(box(*BBOX), 0.002))
band = ops.transform(to_u, segmentize(box(BBOX[0], S, BBOX[2], N), 0.002))
sea = frame.difference(Lu)
for gl in GATES:
    sea = sea.difference(ops.transform(to_u, LineString(gl)).buffer(3))
ocean_pt = Point(to_u(-123.0, 37.6))
ocean = next(g for g in getattr(sea, "geoms", [sea]) if g.contains(ocean_pt))

reach = (
    mainland.buffer(20 * NM, 64)
    .union(unary_union(faral).buffer(3 * NM, 64))
    .convex_hull
)
area = ocean.intersection(reach).intersection(band)
area = max(getattr(area, "geoms", [area]), key=lambda g: g.area)
grown = area.buffer(500, join_style="mitre").intersection(band).intersection(frame)
simp = grown.simplify(150)
simp = max(getattr(simp, "geoms", [simp]), key=lambda g: g.area)
simp = orient(simp.buffer(0), sign=-1.0)
ll = ops.transform(to_ll, simp)
coords = list(ll.exterior.coords)[:-1]
print(
    f"vertices {len(coords)}, sea in polygon {area.area / 1e6:.0f} km², polygon {simp.area / 1e6:.0f} km², holes {len(simp.interiors)}",
    file=sys.stderr,
)
print("    polygon:")
for x, y in coords:
    print(f"      - [{x:.4f}, {y:.4f}]")

fig, ax = plt.subplots(figsize=(9, 9))
for g in getattr(L, "geoms", [L]):
    ax.fill(*g.exterior.xy, color="tan", lw=0)
ax.plot(*ll.exterior.xy, "r-", lw=1)
ax.set_xlim(BBOX[0], BBOX[2])
ax.set_ylim(BBOX[1], BBOX[3])
ax.set_aspect(1 / 0.79)
fig.savefig(args.out, dpi=90)
