"""Checks before a publish, and rollback (ADR-077)."""

import io
import json
from pathlib import Path

import numpy as np
import pytest
from PIL import Image
from pmtiles.tile import Compression, TileType, zxy_to_tileid
from pmtiles.writer import Writer

from fishtopo import check, publish, render

C = {"max_depth_error": 0.25, "square_deg": 0.1, "min_soundings": 20, "deepest_m": 5000}
LIVE = {
    "layers": {"mpa": "A/mpa.geojson", "bathy-dem": "A/d.part0.pmtiles"},
    "parts": {
        "bathy-dem": {"bytes": 60, "paths": ["A/d.part0.pmtiles", "B/d.part1.pmtiles"]}
    },
    "files": {
        "mpa.geojson": {"path": "A/mpa.geojson", "bytes": 100},
        "d.part0.pmtiles": {"path": "A/d.part0.pmtiles", "bytes": 60},
        "d.part1.pmtiles": {"path": "B/d.part1.pmtiles", "bytes": 40},
    },
}


def test_layers_missing_or_shrunk():
    assert check.layers({"mpa": 95, "bathy-dem": 100, "new": 1}, LIVE, 0.7) == []
    assert check.layers({"mpa": 1}, None, 0.7) == []  # first publish
    gone, small = check.layers({"bathy-dem": 60}, LIVE, 0.7)
    assert "mpa is missing" in gone and "bathy-dem shrank" in small


def dem(path, elev):
    """One z13 tile of constant elevation; returns 30 points in it."""
    z, x, y = 13, 1309, 3170
    buf = io.BytesIO()
    rgb = render.terrarium(np.full((256, 256), elev))
    Image.fromarray(rgb).save(buf, "WEBP", lossless=True)
    with path.open("wb") as f:
        w = Writer(f)
        w.write_tile(zxy_to_tileid(z, x, y), buf.getvalue())
        w.finalize({"tile_type": TileType.WEBP, "tile_compression": Compression.NONE}, {})  # fmt: skip
    u = np.linspace(0.1, 0.9, 30)
    lat = np.degrees(np.arctan(np.sinh(np.pi * (1 - 2 * (y + u) / 2**z))))
    return np.c_[(x + u) / 2**z * 360 - 180, lat]


@pytest.mark.parametrize(
    "elev, bad",
    [(-20.0, 0), (-21.5, 0), (-20 * 3.28, 1), (20.0, 1), (0.0, 1), (-9999.0, 2)],
)
def test_depths_against_soundings(tmp_path, elev, bad):
    at = dem(tmp_path / "d.pmtiles", elev)
    pts = np.c_[at, np.full(len(at), 20.0)]
    # the points may straddle a square: count kinds of problem, not squares
    c = {**C, "square_deg": 10}
    assert len(check.depths(tmp_path / "d.pmtiles", pts, c)) == bad


def test_no_soundings_is_a_problem(tmp_path):
    dem(tmp_path / "d.pmtiles", -20.0)
    out = check.depths(tmp_path / "d.pmtiles", np.empty((0, 3)), C)
    assert out == ["no charted soundings to compare the depths with"]


class FakeS3:
    def __init__(self, store):
        self.store = store

    def get_paginator(self, name):
        assert name == "list_objects_v2"
        return self

    def paginate(self, Bucket, Prefix):  # one object per page
        for k in sorted(self.store):
            if k.startswith(Prefix):
                yield {"Contents": [{"Key": k, "Size": len(self.store[k])}]}

    def delete_objects(self, Bucket, Delete):
        assert len(Delete["Objects"]) <= 1000
        for o in Delete["Objects"]:
            del self.store[o["Key"]]
        return {}

    def get_object(self, Bucket, Key):
        return {"Body": io.BytesIO(self.store[Key])}

    def head_object(self, Bucket, Key):
        return {"ContentLength": len(self.store[Key])}

    def put_object(self, Bucket, Key, Body, **_):
        self.store[Key] = Body

    def upload_file(self, path, bucket, key, ExtraArgs):
        self.store[key] = Path(path).read_bytes()


PC = {
    "bucket": "b",
    "prefix": "tiles",
    "public_url": "https://x.invalid",
    "keychain_service": "none",
    "manifest_max_age_s": 60,
    "max_file_mb": 25,
    "keep_builds": 2,
    "check": {"min_layer_share": 0.7},
}


def test_rollback():
    old = {"build": "A", "files": {"f": {"path": "A/f", "bytes": 3}}}
    store = {
        "tiles/r/manifest.json": b"{}",
        "tiles/r/A/manifest.json": json.dumps(old).encode(),
        "tiles/r/A/f": b"abc",
        "tiles/r/B/f": b"x",
        "tiles/r/B/manifest.json": b"{}",
        "tiles/r/C/f": b"x",  # pruned: no manifest, so not offered
    }
    s3 = FakeS3(store)
    with pytest.raises(SystemExit, match="A, B$"):
        publish.rollback({"publish": PC}, "r", "", s3)
    publish.rollback({"publish": PC}, "r", "A", s3)
    assert json.loads(store["tiles/r/manifest.json"])["build"] == "A"
    store["tiles/r/A/f"] = b"cut"[:1]
    with pytest.raises(SystemExit, match="incomplete"):
        publish.rollback({"publish": PC}, "r", "A", s3)


def test_publish_stops_on_a_problem(tmp_path, monkeypatch):
    out = tmp_path / "r"
    out.mkdir()
    (out / "d.pmtiles").write_bytes(b"depths")
    m = {"region": "r", "layers": {"bathy-dem": "d.pmtiles"}}
    (out / "manifest.json").write_text(json.dumps(m))
    store, asked = {}, []

    def live(*_):
        body = store.get("tiles/r/manifest.json")
        return json.loads(body) if body else None

    monkeypatch.setattr(publish, "live_manifest", live)
    monkeypatch.setattr(publish, "credentials", lambda s: {})
    monkeypatch.setattr(publish, "s3_client", lambda c: FakeS3(store))
    monkeypatch.setattr(publish, "verify", lambda *a: None)

    def problem():
        asked.append(1)
        return ["depths are off"]

    cfg = {"publish": PC}
    with pytest.raises(SystemExit, match="depths are off"):
        publish.run(cfg, "r", out, check_depths=problem)
    assert not store
    publish.run(cfg, "r", out)  # --skip-checks
    assert store and len(asked) == 1
    # depth tiles unchanged: not compared again
    (out / "land.geojson").write_text("{}")
    m["layers"]["land"] = "land.geojson"
    (out / "manifest.json").write_text(json.dumps(m))
    publish.run(cfg, "r", out, check_depths=problem)
    assert len(asked) == 1 and "land" in live()["layers"]
