import json

from shapely.geometry import box, mapping, shape

from fishtopo import mpa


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
    out = mpa.clip(feats, area)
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
    }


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
    out = mpa.clip([_feat(g, type_="Special Closure")], area)
    assert out[0]["geometry"]["type"] == "MultiPolygon"
    assert box(5, 5, 8, 8).contains(shape(out[1]["geometry"]))


def test_clip_rounds_coordinates():
    out = mpa.clip([_feat(box(0.123456789, 0, 1, 1))], box(0, 0, 2, 2))
    text = json.dumps(out[0]["geometry"])
    assert "0.123457" in text and "0.1234567" not in text
