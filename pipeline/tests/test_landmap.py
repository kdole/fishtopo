import json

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


def test_places_only_within_the_area():
    els = [{"lon": x, "lat": 0.5, "tags": {"leisure": "slipway"}} for x in (0.5, 1.5)]
    assert len(landmap.places(els, box(0, 0, 1, 1))["features"]) == 1


def test_smoothed_heights_are_the_same_in_windows(tmp_path):
    import rasterio
    from rasterio.transform import from_origin

    z = np.random.default_rng(1).normal(50, 20, (150, 170)).astype("float32")
    z[:5] = np.nan
    prof = {"driver": "GTiff", "height": 150, "width": 170, "count": 1, "dtype": "float32",
            "crs": landmap.CRS, "transform": from_origin(5e5, 4e6, 5, 5), "nodata": np.nan}  # fmt: skip
    with rasterio.open(tmp_path / "a.tif", "w", **prof) as d:
        d.write(z, 1)
    land = box(5e5 + 40, 4e6 - 700, 5e5 + 800, 4e6 - 33).union(
        box(5e5, 4e6 - 90, 5e5 + 9, 4e6)
    )
    got = []
    for size in (64, 4096):
        landmap._smooth_feet(tmp_path / "a.tif", land, tmp_path / "o.tif", size)
        with rasterio.open(tmp_path / "o.tif") as s:
            got.append(s.read(1))
    assert 0 < np.isnan(got[0]).sum() < z.size
    np.testing.assert_allclose(*got, rtol=1e-5)


def test_tile_corner_from_its_name():
    assert landmap.tile_corner("USGS_1M_10_x54y418_CA_X_B23.tif") == (540000, 4180000)
    assert landmap.tile_corner("USGS_one_meter_x57y421_CA_Y_2017.tif") == (570000, 4210000)  # fmt: skip
    assert landmap.tile_corner("USGS_1M_11_x34y377_CA_Z_C25.tif") is None


def test_lidar_urls_from_the_bucket_list(tmp_path):
    names = ["CA_a/TIFF/USGS_1M_10_x54y418_CA_a.tif", "CA_b/TIFF/USGS_1M_10_x54y418_CA_b.tif",
             "CA_a/TIFF/USGS_1M_10_x60y418_CA_a.tif"]  # fmt: skip
    root = "p/Projects/"
    (tmp_path / "3dep_tiles.json").write_text(json.dumps([root + n for n in names]))
    cfg = {"lidar_bucket": "https://x/", "lidar_prefix": root, "dem_projects": ["CA_a"]}
    got = landmap.lidar_urls(cfg, tmp_path, box(-122.5, 37.7, -122.48, 37.72))
    assert got == ["https://x/" + root + names[1], "https://x/" + root + names[0]]


def test_photo_token_is_kept_and_asked_for_again_after_an_error(monkeypatch):
    import httpx

    codes, asked = [502, 200], []

    def get(url, timeout):
        asked.append(url)
        code = codes[len(asked) - 1]
        return httpx.Response(code, json={"token": "t"}, request=httpx.Request("GET", url))  # fmt: skip

    monkeypatch.setattr(landmap.httpx, "get", get)
    monkeypatch.setattr(landmap.time, "sleep", lambda s: None)
    token = landmap.Token("http://x")
    assert token() == token() == "t"
    assert len(asked) == 2


def test_tiles_are_transparent_past_the_strip():
    from affine import Affine

    rgb = np.full((8, 8, 3), 90, "uint8")
    tr = Affine(1, 0, 0, 0, -1, 8)
    assert landmap.cut(rgb, box(-2, -2, 10, 10), tr).shape == (8, 8, 3)
    a = landmap.cut(rgb, box(-2, -2, 4, 10), tr)
    assert (a[:, :4, 3] == 255).all() and (a[:, 4:, 3] == 0).all()
    assert (a[..., :3] == 90).all()


def test_holed_finds_squares_with_land_the_lidar_misses(tmp_path):
    from affine import Affine

    z = np.ones((1250, 1250), "float32")  # 20 km at 16 m
    z[700:720, 100:120] = np.nan  # on land, lower left square
    z[10:20, 1200:1220] = np.nan  # at sea
    f = tmp_path / "a.tif"
    landmap._write_dem(f, z, Affine(16, 0, 560_000, 0, -16, 4_180_000))
    land = box(560_000, 4_160_000, 578_000, 4_180_000)
    assert landmap.holed(f, land) == [(560_000, 4_170_000)]
