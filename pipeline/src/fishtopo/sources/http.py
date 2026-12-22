"""Small download helper: skips files already present, verifies SHA-256 when given."""

from __future__ import annotations

import hashlib
import logging
from pathlib import Path

import httpx

log = logging.getLogger(__name__)
USER_AGENT = "fishtopo-pipeline/0.1"


def sha256(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def download(url: str, dest: Path, sha: str | None = None) -> Path:
    if dest.exists() and (sha is None or sha256(dest) == sha):
        return dest
    dest.parent.mkdir(parents=True, exist_ok=True)
    tmp = dest.with_suffix(dest.suffix + ".part")
    log.info("download %s", url)
    with httpx.stream(
        "GET",
        url,
        headers={"User-Agent": USER_AGENT},
        follow_redirects=True,
        timeout=120,
    ) as r:
        r.raise_for_status()
        with tmp.open("wb") as f:
            for chunk in r.iter_bytes(1 << 20):
                f.write(chunk)
    if not tmp.stat().st_size:  # GMRT's server did this with status 200
        tmp.unlink()
        raise ValueError(f"empty file from {url}")
    if sha is not None and (got := sha256(tmp)) != sha:
        tmp.unlink()
        raise ValueError(f"checksum mismatch for {url}: {got} != {sha}")
    tmp.rename(dest)
    return dest
