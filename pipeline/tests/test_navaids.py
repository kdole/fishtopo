from itertools import pairwise

from shapely.geometry import LineString, Point, box, shape

from fishtopo import navaids


def test_light_text_reads_like_a_chart():
    p = {
        "LITCHR": 2,
        "SIGGRP": "(2)",
        "COLOUR": ["1"],
        "SIGPER": 15.0,
        "HEIGHT": 109.1,
        "VALNMR": 24.0,
    }
    assert navaids.light_text(p) == "Fl(2) W 15s 358ft 24M"
    # single flashes drop "(1)"; colours as a comma string; missing parts left out
    assert (
        navaids.light_text({"LITCHR": 2, "SIGGRP": "(1)", "COLOUR": "3", "SIGPER": 4})
        == "Fl R 4s"
    )


def test_describe_decodes_hazards_with_depth_positive_up():
    rock = navaids.describe(
        "UWTROC", {"WATLEV": 4, "VALSOU": -0.6, "SORDAT": "20031101"}
    )
    assert rock == {
        "kind": "rock",
        "sym": "rock-uncovers",
        "desc": "Rock, covers and uncovers",
        "elev_m": 0.6,  # VALSOU -0.6 m (dries) → +0.6 m above MLLW
        "year": "2003",
    }
    obst = navaids.describe("OBSTRN", {"CATOBS": 6, "WATLEV": 3, "VALSOU": 9.1})
    assert (
        obst["desc"] == "Obstruction (foul area), always under water"
        and obst["elev_m"] == -9.1
    )
    assert navaids.describe("WRECKS", {"CATWRK": 2})["sym"] == "wreck-dangerous"


def test_describe_buoy_colours_and_shape():
    b = navaids.describe(
        "BOYLAT", {"COLOUR": ["4"], "BOYSHP": 2, "OBJNAM": "Gong Buoy 1"}
    )
    assert (
        b["desc"] == "Green can buoy"
        and b["color"] == "#2e7d32"
        and b["name"] == "Gong Buoy 1"
    )
    two = navaids.describe("BOYSAW", {"COLOUR": ["3", "1"], "BOYSHP": 3})
    assert (
        two["desc"] == "Red and white safe-water spherical buoy"
        and two["color2"] == "#ffffff"
    )


def test_own_coverage_and_keep_best_prefer_the_finest_band():
    covr = [(3, box(0, 0, 10, 10)), (5, box(0, 0, 4, 4))]
    own = navaids.own_coverage(covr)
    assert own[5].equals(box(0, 0, 4, 4))
    assert abs(own[3].area - 84) < 1e-9
    feats = [
        (3, "UWTROC", {}, Point(2, 2)),  # band 3 inside band 5's cover: dropped
        (5, "UWTROC", {}, Point(2, 2)),
        (3, "UWTROC", {}, Point(6, 6)),
        (
            3,
            "WEDKLP",
            {},
            LineString([(2, 1), (8, 1)]).buffer(0.5),
        ),  # cut at band 5's edge
    ]
    kept = navaids.keep_best(feats, own)
    assert [(b, g.geom_type) for b, _, _, g in kept] == [
        (5, "Point"),
        (3, "Point"),
        (3, "Polygon"),
    ]
    assert kept[2][3].bounds[0] >= 4 - 1e-9


def _pt(lon, lat, **props):
    return {
        "type": "Feature",
        "properties": props,
        "geometry": {"type": "Point", "coordinates": [lon, lat]},
    }


def test_attach_lights_to_buoys_and_name_lighthouses():
    pts = [
        _pt(-122.5, 37.5, kind="buoy", sym="buoy", desc="Green buoy"),
        _pt(-122.50002, 37.5, kind="light", light="Fl G 4s"),  # ~1.8 m from the buoy
        _pt(-122.50001, 37.5, kind="fog", desc="Fog signal"),
        _pt(-122.4, 37.6, kind="light", light="Fl W 15s"),  # lighthouse
        _pt(
            -122.4, 37.6, kind="light", light="F R"
        ),  # second light on it (sector / aero)
        _pt(-122.40005, 37.6, kind="structure", name="Test Point Light"),  # ~4 m away
        _pt(-122.3, 37.7, kind="fog", desc="Fog signal"),  # no structure: dropped
    ]
    out = navaids.attach_lights(pts)
    by_kind = {f["properties"]["kind"]: f["properties"] for f in out}
    assert len(out) == 2 and set(by_kind) == {"buoy", "light"}
    assert by_kind["buoy"]["light"] == "Fl G 4s" and by_kind["buoy"]["fog"] is True
    assert by_kind["light"]["name"] == "Test Point Light"
    assert by_kind["light"]["light"] == "Fl W 15s; F R"
    assert shape(out[1]["geometry"]).equals(Point(-122.4, 37.6))


def test_thin_spaces_hazards_out_and_leaves_none_alone():
    px = lambda z, n: (
        n * 360 / (512 * 2**z)
    )  # n screen pixels at zoom z, in degrees of longitude
    row = [_pt(-122 + px(16, 9 * i), 38, kind="rock") for i in range(200)]
    alone = _pt(-121, 38, kind="rock")
    wreck = _pt(-122 + px(16, 4), 38, kind="wreck")
    buoy = _pt(-122, 38, kind="buoy")
    navaids.thin([*row, alone, wreck, buoy], px=40, zooms=range(12, 16))
    z_of = lambda f: f["properties"]["show_z"]
    assert z_of(alone) == z_of(wreck) == 12
    assert "show_z" not in buoy["properties"]
    x = lambda f: f["geometry"]["coordinates"][0]
    hazards = [*row, alone, wreck]
    last = 0
    for z in range(12, 16):
        on = sorted(x(f) for f in hazards if z_of(f) <= z)
        assert len(on) > last
        last = len(on)
        d = px(z, 40)
        assert min(b - a for a, b in pairwise(on)) >= d * 0.999
        assert all(min(abs(x(f) - o) for o in on) < d for f in hazards)
    assert max(map(z_of, hazards)) == 16  # all drawn from here on
