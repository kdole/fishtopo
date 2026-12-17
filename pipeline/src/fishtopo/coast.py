"""Dry land from the merged DEM (ADR-039): where the surveys' own land (BlueTopo's lidar) stands above
high water on the sea side of the OSM coastline, it becomes land in the published outputs.

OSM draws the coast at the top of the beach or the cliff (Ocean Beach, the Marin cliffs, San Gregorio),
so the dry sand and cliff faces below it used to show as red 0–10 ft water. The merge still runs on the
OSM land polygon; only the relief's water alpha, the contours' mask and the app's land layer use the
grown one."""

from __future__ import annotations

import logging
from pathlib import Path

import numpy as np
from affine import Affine
from pyproj import Transformer
from rasterio.features import rasterize
from shapely import box, get_parts, make_valid, ops, union_all
from shapely.geometry import Polygon

from . import stack
from .config import Block, Region, grid_on

log = logging.getLogger(__name__)


def dry_polygons(
    z: np.ndarray, transform: Affine, above_m: float, min_area_m2: float
) -> list[Polygon]:
    """Polygons (in `transform`'s CRS) of the ground above `above_m`, traced between pixel centres
    (marching squares, so outlines follow the surface rather than pixel edges). NaN counts as below.
    Pieces and holes smaller than `min_area_m2` are dropped (lidar speckle, single-pixel spikes)."""
    import contourpy

    if not np.isfinite(z).any() or not (np.nan_to_num(z, nan=-np.inf) > above_m).any():
        return []
    zz = np.where(np.isfinite(z), z, above_m - 1.0)
    big = max(float(np.nanmax(zz)), above_m) + 1.0
    gen = contourpy.contour_generator(
        z=zz,
        fill_type=contourpy.FillType.OuterOffset,
        line_type=contourpy.LineType.Separate,
    )
    pts, offs = gen.filled(above_m, big)
    out = []
    for p, o in zip(pts, offs):
        rings = [p[o[k] : o[k + 1]] for k in range(len(o) - 1)]
        if not rings or len(rings[0]) < 4:
            continue
        geo = [
            np.column_stack(
                transform * (r[:, 0] + 0.5, r[:, 1] + 0.5)
            )  # array index → pixel centre
            for r in rings
            if len(r) >= 4
        ]
        holes = [h for h in geo[1:] if Polygon(h).area >= min_area_m2]
        poly = make_valid(Polygon(geo[0], holes))
        out += [
            q
            for q in get_parts(poly)
            if q.geom_type == "Polygon" and q.area >= min_area_m2
        ]
    return out


def dry_land(
    work: Path,
    reg: Region,
    blocks: list[Block],
    land_lonlat,
    cfg: dict,
):
    """The region's land polygon (lon/lat) grown by the DEM's dry ground next to it (ADR-039), or the
    land polygon itself when `land.dry_above_m` isn't set. Only blocks on the coast are read."""
    lcfg = cfg["land"]
    above = lcfg.get("dry_above_m")
    if above is None:
        return land_lonlat
    cell = float(lcfg.get("dry_cell_m", 2.0))
    min_area = float(lcfg.get("dry_min_area_m2", 50.0))
    fwd = Transformer.from_crs("EPSG:4326", reg.crs, always_xy=True)
    inv = Transformer.from_crs(reg.crs, "EPSG:4326", always_xy=True)
    land_work = ops.transform(fwd.transform, land_lonlat)
    coast = land_work.boundary
    area = reg.area_work()
    pieces = []
    for b in blocks:
        g = grid_on(b.core_grid, cell, 0.0)
        core = box(
            g.transform.c,
            g.transform.f - g.height * cell,
            g.transform.c + g.width * cell,
            g.transform.f,
        )
        if not core.intersects(coast):
            continue
        # One pixel more on each side, so the outlines of neighbouring blocks meet inside both.
        t = g.transform * Affine.translation(-1, -1)
        shp = (g.height + 2, g.width + 2)
        z = stack.read(work, "dem_full", g.crs, t, shp)
        ext = box(t.c, t.f - shp[0] * cell, t.c + shp[1] * cell, t.f)
        # OSM land counts as dry, so dry ground joins the land it touches.
        lw = land_work.intersection(ext)
        if not lw.is_empty:
            on_land = rasterize(
                [(lw, 1)], out_shape=shp, transform=t, fill=0, dtype="uint8"
            )
            z = np.where(on_land == 1, above + 100.0, z)
        for p in dry_polygons(z, t, above, min_area):
            q = p.intersection(core)
            if not q.is_empty:
                pieces.append(q)
    if not pieces:
        return land_lonlat
    dry = union_all(pieces).intersection(area.buffer(cell * 4)).simplify(cell / 2)
    grown = union_all([land_work, dry])
    log.info(
        "dry land above %.1f m MLLW on the sea side of the coastline: %.1f ha (ADR-039)",
        above,
        dry.difference(land_work).area / 1e4,
    )
    return ops.transform(inv.transform, grown)


def geojson(poly_lonlat, decimals: int = 6) -> str:
    """A GeoJSON Feature of the polygon, coordinates rounded (6 decimals ≈ 0.1 m: the app's file stays small)."""
    import json

    from shapely import transform
    from shapely.geometry import mapping

    g = transform(poly_lonlat, lambda c: np.round(c, decimals))
    return json.dumps({"type": "Feature", "properties": {}, "geometry": mapping(g)})
