import pytest

from fishtopo.sources import bluetopo


@pytest.mark.parametrize(
    ("pin", "used"), [("old.gpkg", "old.gpkg"), (None, "new.gpkg")]
)
def test_a_pinned_release_is_used_instead_of_the_newest(
    tmp_path, monkeypatch, pin, used
):
    got = []
    monkeypatch.setattr(bluetopo, "_latest_scheme_key", lambda *a: "p/new.gpkg")
    monkeypatch.setattr(
        bluetopo, "download", lambda url, dest, sha=None: got.append((url, dest))
    )
    monkeypatch.setattr(bluetopo, "tiles_for_bbox", lambda *a: [])
    cfg = {
        "bucket_url": "https://b",
        "scheme_prefix": "p/",
        **({"scheme": pin} if pin else {}),
    }
    assert bluetopo.fetch(cfg, tmp_path, None) == []
    assert got == [(f"https://b/p/{used}", tmp_path / "bluetopo" / "scheme" / used)]
