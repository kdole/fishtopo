"""Key layout, change detection and manifest logic of `fishtopo publish` (ADR-042)."""

import json

import pytest

from fishtopo import publish
from fishtopo.publish import FileInfo

LOCAL_MANIFEST = {
    "region": "r",
    "built": "2026-12-18T04:42:51Z",
    "layers": {
        "bathy-relief": "bathy-relief.pmtiles",
        "bathy-dem": "bathy-dem.pmtiles",
        "land": "land.geojson",
    },
    "dem": {"zoom": 15},
}
LOCAL = {
    "bathy-relief.pmtiles": FileInfo("aa", 100),
    "bathy-dem.pmtiles": FileInfo("bb", 50),
    "land.geojson": FileInfo("cc", 10),
}


def test_build_id_sorts_by_time():
    a, b = publish.build_id(1_800_000_000), publish.build_id(1_800_000_001)
    assert a == "20270115T080000Z" and a < b


def test_region_prefix_and_bad_names():
    assert (
        publish.region_prefix("tiles/", "duxbury-pigeonpt") == "tiles/duxbury-pigeonpt/"
    )
    for bad in ("../x", "a/b", "", "A"):
        with pytest.raises(ValueError):
            publish.region_prefix("tiles", bad)


def test_cache_control_only_pointer_is_short():
    assert publish.cache_control("manifest.json", 60) == "public, max-age=60"
    for rel in ("20261218T000000Z/manifest.json", "20261218T000000Z/bathy-dem.pmtiles"):
        assert publish.cache_control(rel, 60) == publish.IMMUTABLE


def test_content_types():
    assert publish.content_type("a.pmtiles") == "application/vnd.pmtiles"
    assert "json" in publish.content_type("land.geojson")  # the app checks for "json"
    assert publish.content_type("manifest.json") == "application/json"


def test_first_publish_uploads_everything():
    paths, uploads = publish.plan(LOCAL, None, "B1")
    assert sorted(uploads) == sorted(LOCAL)
    assert paths == {n: f"B1/{n}" for n in LOCAL}


def test_unchanged_files_keep_their_old_key():
    m1 = publish.make_manifest(
        LOCAL_MANIFEST, LOCAL, publish.plan(LOCAL, None, "B1")[0], "B1", "t1"
    )
    changed = {
        **LOCAL,
        "bathy-dem.pmtiles": FileInfo("bb2", 50),
    }  # same size, new content
    paths, uploads = publish.plan(changed, m1, "B2")
    assert uploads == ["bathy-dem.pmtiles"]
    assert paths["bathy-dem.pmtiles"] == "B2/bathy-dem.pmtiles"
    assert paths["bathy-relief.pmtiles"] == "B1/bathy-relief.pmtiles"
    # a size change alone also counts
    _, uploads = publish.plan({**LOCAL, "land.geojson": FileInfo("cc", 11)}, m1, "B3")
    assert uploads == ["land.geojson"]


def test_manifest_points_layers_at_build_paths():
    paths = {
        "bathy-relief.pmtiles": "B1/bathy-relief.pmtiles",
        "bathy-dem.pmtiles": "B2/bathy-dem.pmtiles",
        "land.geojson": "B1/land.geojson",
    }
    m = publish.make_manifest(
        LOCAL_MANIFEST, LOCAL, paths, "B2", "2026-12-18T05:00:00Z"
    )
    assert m["layers"] == {
        "bathy-relief": "B1/bathy-relief.pmtiles",
        "bathy-dem": "B2/bathy-dem.pmtiles",
        "land": "B1/land.geojson",
    }
    assert m["build"] == "B2" and m["dem"] == {"zoom": 15} and m["region"] == "r"
    assert m["files"]["bathy-dem.pmtiles"] == {
        "path": "B2/bathy-dem.pmtiles",
        "sha256": "bb",
        "bytes": 50,
    }
    assert (
        LOCAL_MANIFEST["layers"]["land"] == "land.geojson"
    )  # the local manifest is untouched
    json.dumps(m)


def test_same_content_ignores_build_and_times():
    p = publish.plan(LOCAL, None, "B1")[0]
    m1 = publish.make_manifest(LOCAL_MANIFEST, LOCAL, p, "B1", "t1")
    p2, uploads = publish.plan(LOCAL, m1, "B2")
    rebuilt = {
        **LOCAL_MANIFEST,
        "built": "2026-12-19T00:00:00Z",
    }  # rebuilt, identical outputs
    m2 = publish.make_manifest(rebuilt, LOCAL, p2, "B2", "t2")
    assert uploads == [] and publish.same_content(m1, m2)
    m3 = publish.make_manifest({**rebuilt, "dem": {"zoom": 16}}, LOCAL, p2, "B2", "t2")
    assert not publish.same_content(m1, m3)
    assert not publish.same_content(None, m2)


def test_local_files_rejects_odd_names(tmp_path):
    (tmp_path / "land.geojson").write_text("{}")
    assert publish.local_files(tmp_path, {"layers": {"land": "land.geojson"}}) == {
        "land.geojson": tmp_path / "land.geojson"
    }
    for bad in ("../x.pmtiles", "sub/land.geojson", "manifest.json"):
        with pytest.raises(ValueError):
            publish.local_files(tmp_path, {"layers": {"x": bad}})
    with pytest.raises(FileNotFoundError):
        publish.local_files(tmp_path, {"layers": {"x": "missing.pmtiles"}})


def test_range_and_cors_checks():
    want = b"PMTiles\x03"
    ok = {"content-range": "bytes 0-7/1000", "etag": '"x"'}
    assert publish.check_range_response(206, ok, want, 0, want, 1000) == []
    # a server ignoring Range sends the whole file with 200
    errs = publish.check_range_response(
        200, {"etag": '"x"'}, want + b"more", 0, want, 1000
    )
    assert len(errs) == 3
    cors = {
        "access-control-allow-origin": "https://fishtopo.com",
        "access-control-expose-headers": "Content-Range, ETag, Content-Length",
    }
    assert publish.check_cors(cors, "https://fishtopo.com") == []
    errs = publish.check_cors(
        {"access-control-allow-origin": "*"}, "https://fishtopo.com"
    )
    assert (
        len(errs) == 3
    )  # nothing exposed: the PMTiles reader can't see Content-Range or ETag


def test_big_files_go_up_in_pieces(tmp_path):
    big, small = tmp_path / "big.pmtiles", tmp_path / "small.pmtiles"
    big.write_bytes(bytes(range(25)))
    small.write_bytes(b"x" * 10)
    tmp = tmp_path / "t"
    tmp.mkdir()
    files, parts = publish.split({big.name: big, small.name: small}, 10, tmp)
    names = ["big.part0.pmtiles", "big.part1.pmtiles", "big.part2.pmtiles"]
    assert parts == {"big.pmtiles": names}
    assert b"".join(files[n].read_bytes() for n in names) == big.read_bytes()
    assert files["small.pmtiles"] == small

    local = {n: FileInfo(publish.sha256(p), p.stat().st_size) for n, p in files.items()}
    paths, _ = publish.plan(local, None, "B")
    m = publish.make_manifest(
        {"layers": {"a": "big.pmtiles", "b": "small.pmtiles"}},
        local, paths, "B", "now", parts, 10,
    )  # fmt: skip
    assert m["layers"] == {"a": "B/big.part0.pmtiles", "b": "B/small.pmtiles"}
    assert m["parts"] == {"a": {"bytes": 10, "paths": [f"B/{n}" for n in names]}}
