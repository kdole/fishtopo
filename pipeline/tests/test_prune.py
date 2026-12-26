"""`fishtopo prune`: which files on R2 go, and which never do (ADR-085)."""

import json

import pytest
from test_check import PC, FakeS3

from fishtopo import publish

A, B, C, D = (f"2026120{i}T000000Z" for i in range(1, 5))
CFG = {"publish": PC}


def bucket(live, builds):
    """A bucket with these builds (id → paths used), every path there, and `live` as the pointer."""
    store = {"tiles/other/manifest.json": b"{}", f"tiles/other/{A}/x": b"x"}
    for b, paths in builds.items():
        # the last path is named only as a piece of a layer
        m = {
            "build": b,
            "files": {p: {"path": p} for p in paths[:-1]},
            "layers": {"l": paths[0]},
            "parts": {"l": {"bytes": 1, "paths": paths[-1:]}},
        }
        store |= {f"tiles/r/{p}": b"x" for p in paths}
        store[f"tiles/r/{b}/manifest.json"] = json.dumps(m).encode()
    store["tiles/r/manifest.json"] = store[f"tiles/r/{live}/manifest.json"]
    return store


BUILDS = {
    A: [f"{A}/f", f"{A}/shared"],
    B: [f"{B}/f", f"{B}/g"],
    C: [f"{C}/f", f"{A}/shared"],
}


def test_lists_only_unless_told_to_delete():
    store = bucket(C, BUILDS)
    before = dict(store)
    publish.prune(CFG, "r", s3=FakeS3(store))
    assert store == before


def test_keeps_live_and_previous_with_the_older_files_they_use():
    store = bucket(C, BUILDS)
    before = set(store)
    publish.prune(CFG, "r", delete=True, s3=FakeS3(store))
    assert before - set(store) == {f"tiles/r/{A}/f", f"tiles/r/{A}/manifest.json"}
    publish.rollback(CFG, "r", B, FakeS3(with_sizes(store, B)))
    after = set(store)
    publish.prune(CFG, "r", delete=True, s3=FakeS3(store))  # nothing left to do
    assert set(store) == after
    publish.prune(CFG, "r", keep=1, delete=True, s3=FakeS3(store))
    assert {k for k in store if k.startswith("tiles/r/")} == {
        "tiles/r/manifest.json",
        f"tiles/r/{C}/manifest.json",
        f"tiles/r/{C}/f",
        f"tiles/r/{A}/shared",
    }


def with_sizes(store, b):
    """A copy whose build `b` manifest has the sizes a rollback checks."""
    m = json.loads(store[f"tiles/r/{b}/manifest.json"])
    for f in m["files"].values():
        f["bytes"] = 1
    return {**store, f"tiles/r/{b}/manifest.json": json.dumps(m).encode()}


def test_newer_than_live_stays():
    # rolled back to B; C still there, and a publish of D under way (no manifest yet)
    store = bucket(B, BUILDS)
    store[f"tiles/r/{D}/f"] = b"x"
    before = set(store)
    publish.prune(CFG, "r", keep=1, delete=True, s3=FakeS3(store))
    assert before - set(store) == {f"tiles/r/{A}/f", f"tiles/r/{A}/manifest.json"}


def test_an_incomplete_build_is_no_fallback():
    store = bucket(C, BUILDS)
    del store[f"tiles/r/{B}/g"]
    publish.prune(CFG, "r", delete=True, s3=FakeS3(store))
    assert f"tiles/r/{B}/f" not in store and f"tiles/r/{A}/f" in store


def test_leftovers_of_a_broken_off_publish_go_and_odd_keys_stay():
    store = bucket(C, {A: BUILDS[A], C: BUILDS[C]})
    store |= {f"tiles/r/{B}/half": b"x", "tiles/r/notes/x": b"x", "tiles/r/y": b"x"}
    before = set(store)
    publish.prune(CFG, "r", delete=True, s3=FakeS3(store))
    assert before - set(store) == {f"tiles/r/{B}/half"}


def test_stops_when_something_is_wrong():
    store = bucket(C, BUILDS)
    for bad in (0, -1):
        with pytest.raises(SystemExit, match="at least 1"):
            publish.prune(CFG, "r", keep=bad, delete=True, s3=FakeS3(store))
    with pytest.raises(SystemExit, match="not published"):
        publish.prune(CFG, "nowhere", delete=True, s3=FakeS3(store))
    del store[f"tiles/r/{C}/f"]
    before = dict(store)
    with pytest.raises(SystemExit, match="incomplete"):
        publish.prune(CFG, "r", delete=True, s3=FakeS3(store))
    assert store == before


def test_stops_when_the_live_build_changes_meanwhile():
    store = bucket(C, BUILDS)
    before = set(store)

    class Racing(FakeS3):
        reads = 0

        def get_object(self, Bucket, Key):
            if Key == "tiles/r/manifest.json":
                self.reads += 1
                if self.reads == 2:
                    return super().get_object(Bucket, f"tiles/r/{A}/manifest.json")
            return super().get_object(Bucket, Key)

    with pytest.raises(SystemExit, match="changed meanwhile"):
        publish.prune(CFG, "r", delete=True, s3=Racing(store))
    assert set(store) == before


def test_publish_ends_with_the_list_and_deletes_nothing(tmp_path, monkeypatch, caplog):
    store = bucket(C, BUILDS)
    before = set(store)
    out = tmp_path / "r"
    out.mkdir()
    (out / "land.geojson").write_text("{}")
    m = {"region": "r", "layers": {"land": "land.geojson"}}
    (out / "manifest.json").write_text(json.dumps(m))
    live = json.loads(store["tiles/r/manifest.json"])
    monkeypatch.setattr(publish, "live_manifest", lambda *_: live)
    monkeypatch.setattr(publish, "credentials", lambda s: {})
    monkeypatch.setattr(publish, "s3_client", lambda c: FakeS3(store))
    monkeypatch.setattr(publish, "verify", lambda *a: None)
    with caplog.at_level("INFO"):
        publish.run(CFG, "r", out)
    assert before <= set(store)
    assert "prune --region r --delete" in caplog.text and f"unused {B}" in caplog.text
