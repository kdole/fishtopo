import numpy as np
from shapely.geometry import box

from fishtopo import landmap


def test_drawing_order_puts_the_preferred_project_last():
    def url(p, n):
        return f"https://x/Projects/{p}/TIFF/{n}.tif"

    urls = [url("best", "a"), url("other", "b"), url("second", "c")]
    got = landmap.drawing_order(urls, ["best", "second"])
    assert [landmap.project(u) for u in got] == ["other", "second", "best"]


def test_shade_flat_ground_keeps_its_tint_and_slopes_face_the_light():
    flat = landmap.shade(np.zeros((8, 8)), 2.0, 1.2, 45)
    assert np.abs(flat[4, 4].astype(int) - landmap.TINT[0]).max() <= 1
    y, x = np.mgrid[0:16, 0:16] * 2.0
    to_ne = landmap.shade(50 + 0.3 * (y - x), 2.0, 1.2, 45)  # falls towards the NE
    to_sw = landmap.shade(50 - 0.3 * (y - x), 2.0, 1.2, 45)
    assert to_ne[8, 8].sum() > to_sw[8, 8].sum()


def test_places_kinds_heights_and_private_parking():
    els = [
        {"lon": -122.5, "lat": 37.5, "tags": {"natural": "peak", "ele": "325 m"}},
        {"lon": 0, "lat": 0, "tags": {"natural": "peak", "ele": "?", "name": "P"}},
        {"center": {"lon": 1, "lat": 2}, "tags": {"man_made": "water_tower"}},
        {"lon": 0, "lat": 0, "tags": {"amenity": "parking", "access": "private"}},
        {"lon": 0, "lat": 0, "tags": {"leisure": "slipway"}},
    ]
    f = landmap.places(els)["features"]
    assert [x["properties"] for x in f] == [
        {"kind": "peak", "ft": 1066},
        {"kind": "peak", "name": "P"},
        {"kind": "tank"},
        {"kind": "ramp"},
    ]
    assert f[2]["geometry"]["coordinates"] == [1, 2]


def test_touching_picks_tiles_that_meet_the_land():
    tile = landmap.tile_box(12, 654, 1585)
    x, y = tile.centroid.x, tile.centroid.y
    want = landmap.touching(box(x - 0.001, y - 0.001, x + 0.001, y + 0.001))
    assert want(12, 654, 1585)
    assert not want(12, 655, 1585)
    assert not want(12, 654, 1586)


def test_near_sea_is_the_strip_of_land_beside_the_sea():
    land = box(-122.5, 37.5, -122.4, 37.6)
    sea = box(-122.6, 37.51, -122.49, 37.59)  # reaches a little inland, as regions do
    near = landmap.near_sea(sea, land, 1.0)
    w, _, e, _ = near.bounds
    km = (e - w) * 111.32 * np.cos(np.radians(37.55))
    assert w == -122.5
    assert abs(km - 1.0) < 0.05


def test_sand_polygons_ways_and_multipolygons_with_holes():
    def ring(x0, y0, x1, y1):
        return [
            {"lon": x, "lat": y}
            for x, y in [(x0, y0), (x1, y0), (x1, y1), (x0, y1), (x0, y0)]
        ]

    els = [
        {"type": "way", "geometry": ring(0, 0, 1, 1)},
        {"type": "way", "geometry": ring(5, 5, 6, 6)[:-1]},  # not closed: no area
        {
            "type": "relation",
            "members": [
                {"type": "way", "role": "outer", "geometry": ring(2, 0, 4, 2)},
                {"type": "way", "role": "inner", "geometry": ring(2.5, 0.5, 3, 1)},
            ],
        },
    ]
    got = landmap.sand_polygons(els)
    assert abs(got.area - (1 + 4 - 0.25)) < 1e-9


def test_beach_mask_osm_sand_and_low_flat_ground_in_the_zone():
    from rasterio.transform import from_origin

    tr, shp = from_origin(0, 40, 1, 1), (40, 40)  # 1 m pixels, x 0..40, y 0..40
    cfg = {"max_height_m": 6, "max_slope_deg": 12}
    dem = np.full(shp, 2.0)
    dem[:, 30:] = 20.0  # a high bench on the east
    sand, zone = box(0, 0, 10, 40), box(10, 0, 40, 40)
    m = landmap.beach_mask(dem, 1.0, sand, zone, tr, shp, cfg)
    assert m[20, 5] == 1  # OSM sand
    assert m[20, 20] > 0.99  # low and flat, in the zone
    assert m[20, 36] < 0.01  # too high
    low_but_steep = landmap.beach_mask(
        np.add.outer(np.zeros(40), np.arange(40.0)) * 0.5,
        1.0,
        box(0, 0, 0, 0),
        zone,
        tr,
        shp,
        cfg,
    )
    assert low_but_steep[20, 5] < 0.01  # a 27° slope, low enough
