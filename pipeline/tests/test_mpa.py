import json

from shapely.geometry import box, mapping, shape

from fishtopo import mpa

RULES = {
    "checked": "2026-12-20",
    "areas": {
        "1": {"name": "Test SMR", "allowed": ["Take of X is allowed."], "other": []}
    },
}


def _feat(geom, name="Test SMR", type_="SMR"):
    return {
        "type": "Feature",
        "properties": {
            "FULLNAME": name,
            "NAME": name,
            "Type": type_,
            "CCR": "Section 632 (b) (1)",
            "Study_Regi": "NCCSR",
        },
        "geometry": mapping(geom),
    }


def test_clip_cuts_to_area_and_adds_label_points():
    area = box(0, 0, 1, 1)
    feats = [
        _feat(box(0.5, 0.5, 1.5, 1.5)),  # half inside
        _feat(box(2, 2, 3, 3), name="Outside"),  # dropped
    ]
    out = mpa.clip(feats, area, RULES)
    assert [f["geometry"]["type"] for f in out] == ["Polygon", "Point"]
    poly, pt = shape(out[0]["geometry"]), shape(out[1]["geometry"])
    assert abs(poly.area - 0.25) < 1e-9
    assert poly.contains(pt)
    assert out[0]["properties"] == {
        "name": "Test SMR",
        "label": "Test SMR",
        "type": "SMR",
        "ccr": "Section 632 (b) (1)",
        "study_region": "NCCSR",
        "allowed": ["Take of X is allowed."],
        "other": [],
        "rules_checked": "2026-12-20",
    }
    assert "allowed" not in out[1]["properties"]


def test_clip_keeps_multipolygons_and_labels_the_largest_piece():
    area = box(0, 0, 10, 10)
    g = shape(
        {
            "type": "MultiPolygon",
            "coordinates": [
                mapping(box(1, 1, 2, 2))["coordinates"],
                mapping(box(5, 5, 8, 8))["coordinates"],
            ],
        }
    )
    out = mpa.clip([_feat(g, type_="Special Closure")], area, RULES)
    assert out[0]["geometry"]["type"] == "MultiPolygon"
    assert box(5, 5, 8, 8).contains(shape(out[1]["geometry"]))


def test_clip_rounds_coordinates():
    out = mpa.clip([_feat(box(0.123456789, 0, 1, 1))], box(0, 0, 2, 2), RULES)
    text = json.dumps(out[0]["geometry"])
    assert "0.123457" in text and "0.1234567" not in text


def test_rules_need_a_matching_name():
    p = {"name": "Test SMR", "ccr": "Section 632 (b) (1)"}
    assert mpa.rules_for(p, RULES)["allowed"] == ["Take of X is allowed."]
    assert mpa.rules_for(p | {"name": "Another Place SMCA"}, RULES) == {}  # renumbered
    assert mpa.rules_for(p | {"ccr": "N/A"}, RULES) == {}  # federal


def test_shipped_rules():
    areas = json.loads(mpa.RULES.read_text())["areas"]
    assert areas["66"]["name"] == "Pillar Point State Marine Conservation Area"
    assert areas["66"]["allowed"][0] == (
        "The recreational take of pelagic finfish by trolling, Dungeness crab by trap, "
        "and market squid by hand-held dip net is allowed."
    )
    assert areas["65"] == {
        "name": "Montara State Marine Reserve",
        "allowed": [],
        "other": [],
    }
    # A conservation area with nothing allowed would mean the text didn't parse.
    for n, a in areas.items():
        assert a["allowed"] or a["other"] or a["name"].endswith("Reserve"), n


def test_federal_areas_are_cut_and_carry_their_rules():
    data = json.loads(mpa.FEDERAL.read_text())
    west, east = (
        mpa.federal(data, box(-124, 37, -122, 39)),
        mpa.federal(data, box(-122, 37, -121, 39)),
    )
    assert [f["geometry"]["type"] for f in west] == ["Polygon", "Point"]
    p = west[0]["properties"]
    assert p["type"] == "GEA" and p["other"] and p["rules_url"].startswith("https://")
    assert shape(west[0]["geometry"]).contains(shape(west[1]["geometry"]))
    assert east == []
