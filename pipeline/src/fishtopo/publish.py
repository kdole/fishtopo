"""`fishtopo publish --region R`: upload `data/out/R/` to R2 (ADR-042).

Keys under `<prefix>/<region>/`:
- `<build-id>/<file>`: immutable (a year's cache, `immutable`). A file unchanged since the live build
  keeps its old key, so a publish uploads only what changed.
- `<build-id>/manifest.json`: that build's manifest, kept for rollback.
- `manifest.json`: short TTL; points at the current build. Its `layers` are paths relative to the
  region's folder, so the app reads `<data-url><region>/manifest.json` and joins them as it does locally.

Credentials come from the environment or the macOS Keychain (never the repo): see `credentials`.
"""

from __future__ import annotations

import hashlib
import json
import logging
import os
import re
import subprocess
import tempfile
import time
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path

import httpx

from . import check

log = logging.getLogger("fishtopo.publish")

IMMUTABLE = "public, max-age=31536000, immutable"
# The app only adds files the pipeline's manifest lists; stats/relief.json stay local.
CONTENT_TYPES = {
    ".pmtiles": "application/vnd.pmtiles",
    ".geojson": "application/geo+json",
    ".json": "application/json",
}
_BUILD = re.compile(r"^\d{8}T\d{6}Z$")
_NAME = re.compile(r"^[a-z0-9][a-z0-9._-]*$")
PMTILES_HEADER = 127  # bytes: the fixed PMTiles v3 header


@dataclass(frozen=True)
class FileInfo:
    sha256: str
    bytes: int


def build_id(now: float | None = None) -> str:
    """Publish time in UTC, sortable: 20261218T045508Z."""
    return time.strftime("%Y%m%dT%H%M%SZ", time.gmtime(now))


def region_prefix(prefix: str, region: str) -> str:
    if not _NAME.match(region):
        raise ValueError(f"bad region name {region!r}")
    return f"{prefix.strip('/')}/{region}/"


def cache_control(rel: str, manifest_max_age_s: int) -> str:
    """The region's pointer manifest is short-lived; everything under a build id is immutable."""
    if rel == "manifest.json":
        return f"public, max-age={manifest_max_age_s}"
    return IMMUTABLE


def content_type(name: str) -> str:
    return CONTENT_TYPES.get(Path(name).suffix, "application/octet-stream")


def sha256(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def local_files(out_dir: Path, manifest: dict) -> dict[str, Path]:
    """The files the local manifest lists, by name (flat names only: they become keys)."""
    files = {}
    for name in manifest["layers"].values():
        if not _NAME.match(name) or name == "manifest.json":
            raise ValueError(f"unexpected layer file name {name!r}")
        p = out_dir / name
        if not p.is_file():
            raise FileNotFoundError(p)
        files[name] = p
    return files


def split(
    files: dict[str, Path], part_bytes: int, tmp: Path
) -> tuple[dict[str, Path], dict[str, list[str]]]:
    """Files over `part_bytes` cut into pieces of that size in `tmp` (the last one smaller): Cloudflare
    doesn't cache bigger files and then sometimes answers a ranged read with the whole file (ADR-061).
    Returns the files to publish and, for each one cut, its pieces' names in order."""
    out, parts = {}, {}
    for name, path in files.items():
        size = path.stat().st_size
        if size <= part_bytes:
            out[name] = path
            continue
        stem, dot, ext = name.partition(".")
        parts[name] = []
        with open(path, "rb") as f:
            for i in range(-(-size // part_bytes)):
                piece = tmp / f"{stem}.part{i}{dot}{ext}"
                with open(piece, "wb") as g:
                    left = part_bytes
                    while left and (chunk := f.read(min(left, 1 << 24))):
                        g.write(chunk)
                        left -= len(chunk)
                out[piece.name] = piece
                parts[name].append(piece.name)
    return out, parts


def plan(
    local: dict[str, FileInfo], live: dict | None, bid: str
) -> tuple[dict[str, str], list[str]]:
    """Path (relative to the region folder) for each file, and the names to upload.

    A file whose sha256 and size match the live manifest's entry keeps the live path; any other goes
    to `<bid>/<name>`.
    """
    live_files = (live or {}).get("files", {})
    paths, uploads = {}, []
    for name, info in sorted(local.items()):
        old = live_files.get(name)
        if old and old.get("sha256") == info.sha256 and old.get("bytes") == info.bytes:
            paths[name] = old["path"]
        else:
            paths[name] = f"{bid}/{name}"
            uploads.append(name)
    return paths, uploads


def make_manifest(
    local_manifest: dict,
    local: dict[str, FileInfo],
    paths: dict[str, str],
    bid: str,
    published: str,
    parts: dict[str, list[str]] | None = None,
    part_bytes: int = 0,
) -> dict:
    """The published manifest: the local one with `layers` pointing at build paths, plus the build id
    and each file's path, sha256 and size (the next publish compares against these). A layer in pieces
    (`split`) points at its first one; `parts` lists them all, each `bytes` long but the last."""
    parts = parts or {}
    m = dict(local_manifest)
    m["layers"] = {
        k: paths[parts.get(v, [v])[0]] for k, v in local_manifest["layers"].items()
    }
    if parts:
        m["parts"] = {
            k: {"bytes": part_bytes, "paths": [paths[n] for n in parts[v]]}
            for k, v in local_manifest["layers"].items()
            if v in parts
        }
    m["build"] = bid
    m["published"] = published
    m["files"] = {
        n: {"path": paths[n], "sha256": i.sha256, "bytes": i.bytes}
        for n, i in sorted(local.items())
    }
    return m


def same_content(a: dict | None, b: dict) -> bool:
    """Whether two published manifests serve the same thing (ignoring build id and times)."""
    if a is None:
        return False
    skip = {"build", "published", "built"}
    return {k: v for k, v in a.items() if k not in skip} == {
        k: v for k, v in b.items() if k not in skip
    }


# --- credentials --------------------------------------------------------------------------------

CRED_ITEMS = {  # Keychain account (service: publish.keychain_service) → environment variable
    "account-id": "FISHTOPO_R2_ACCOUNT_ID",
    "access-key-id": "FISHTOPO_R2_ACCESS_KEY_ID",
    "secret-access-key": "FISHTOPO_R2_SECRET_ACCESS_KEY",
}


def credentials(service: str) -> dict[str, str]:
    """R2 credentials: each from its environment variable if set, else the macOS Keychain
    (`security find-generic-password -s <service> -a <account> -w`). Values are never logged."""
    out, missing = {}, []
    for acct, env in CRED_ITEMS.items():
        v = os.environ.get(env)
        if not v:
            r = subprocess.run(
                ["security", "find-generic-password", "-s", service, "-a", acct, "-w"],
                check=False,
                capture_output=True,
                text=True,
            )
            v = r.stdout.strip() if r.returncode == 0 else ""
        if v:
            out[acct] = v
        else:
            missing.append(f"{acct} (Keychain service {service!r}, or ${env})")
    if missing:
        raise SystemExit("R2 credentials not found: " + "; ".join(missing))
    return out


def s3_client(creds: dict[str, str]):
    import boto3
    from botocore.config import Config

    return boto3.client(
        "s3",
        endpoint_url=f"https://{creds['account-id']}.r2.cloudflarestorage.com",
        aws_access_key_id=creds["access-key-id"],
        aws_secret_access_key=creds["secret-access-key"],
        region_name="auto",
        config=Config(
            retries={"max_attempts": 5, "mode": "standard"},
            # R2 rejects the newer default CRC checksums on some operations
            request_checksum_calculation="when_required",
            response_checksum_validation="when_required",
        ),
    )


# --- publish ------------------------------------------------------------------------------------


def live_manifest(public_url: str, prefix: str) -> dict | None:
    """The region's current manifest from the public URL, past the edge cache (a fresh query string)."""
    url = f"{public_url.rstrip('/')}/{prefix}manifest.json"
    r = httpx.get(url, params={"t": str(time.time_ns())}, timeout=30)
    if r.status_code == 404:
        return None
    r.raise_for_status()
    return r.json()


def run(
    cfg: dict,
    region: str,
    out_dir: Path,
    dry_run: bool = False,
    force: bool = False,
    verify_only: bool = False,
    check_depths: Callable[[], list[str]] | None = None,
) -> None:
    """`check_depths`: problems with the depth tiles, asked only when they changed; None skips every
    check (ADR-077)."""
    with tempfile.TemporaryDirectory(dir=out_dir.parent, prefix=".publish-") as tmp:
        _run(cfg, region, out_dir, Path(tmp), dry_run, force, verify_only, check_depths)


def _run(
    cfg: dict,
    region: str,
    out_dir: Path,
    tmp: Path,
    dry_run: bool,
    force: bool,
    verify_only: bool,
    check_depths: Callable[[], list[str]] | None,
) -> None:
    pc = cfg["publish"]
    part_bytes = int(pc["max_file_mb"] * 1e6)
    prefix = region_prefix(pc["prefix"], region)
    local_manifest = json.loads((out_dir / "manifest.json").read_text())
    if local_manifest.get("region") != region:
        raise SystemExit(
            f"{out_dir}/manifest.json is for {local_manifest.get('region')!r}"
        )
    files, parts = split(local_files(out_dir, local_manifest), part_bytes, tmp)
    local = {n: FileInfo(sha256(p), p.stat().st_size) for n, p in files.items()}
    live = live_manifest(pc["public_url"], prefix)
    if verify_only:
        if live is None:
            raise SystemExit(f"{region} is not published")
        stale = [
            n
            for n in local
            if live["files"].get(n, {}).get("sha256") != local[n].sha256
        ]
        if stale:
            raise SystemExit(
                f"live build {live['build']} differs from data/out for: {', '.join(stale)}"
            )
        verify(pc, prefix, live, out_dir, files)
        return
    bid = build_id()
    paths, uploads = plan(local, live, bid)
    manifest = make_manifest(
        local_manifest,
        local,
        paths,
        bid,
        time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        parts,
        part_bytes,
    )
    live_build = live.get("build") if live else None
    log.info("live build: %s", live_build or "none")
    for n in sorted(local):
        state = "upload" if n in uploads else f"keep {paths[n]}"
        log.info("  %-22s %8.1f MB  %s", n, local[n].bytes / 1e6, state)
    if same_content(live, manifest) and not force:
        log.info(
            "nothing changed since build %s: not publishing (--force to republish)",
            live_build,
        )
        verify(pc, prefix, live, out_dir, files)
        return
    if check_depths:
        sizes = {
            k: (out_dir / v).stat().st_size for k, v in local_manifest["layers"].items()
        }
        problems = check.layers(sizes, live, pc["check"]["min_layer_share"])
        dem = local_manifest["layers"].get("bathy-dem")
        if dem is None or set(parts.get(dem, [dem])) & set(uploads):
            problems += check_depths()
        if problems:
            raise SystemExit(
                "not published:\n  "
                + "\n  ".join(problems)
                + "\nIf this is right, publish with --skip-checks."
            )
        log.info("checks passed")
    if dry_run:
        log.info(
            "dry run: would publish build %s (%d files to upload)", bid, len(uploads)
        )
        return

    s3 = s3_client(credentials(pc["keychain_service"]))
    bucket = pc["bucket"]
    # Kept files must still exist (an old build may have been pruned): re-upload any that don't.
    for n in sorted(set(local) - set(uploads)):
        if _head_size(s3, bucket, prefix + paths[n]) != local[n].bytes:
            log.info("  %s missing at %s: uploading under %s", n, paths[n], bid)
            paths[n] = f"{bid}/{n}"
            uploads.append(n)
    manifest = make_manifest(
        local_manifest, local, paths, bid, manifest["published"], parts, part_bytes
    )

    for n in uploads:
        key = prefix + paths[n]
        t0 = time.time()
        s3.upload_file(
            str(files[n]),
            bucket,
            key,
            ExtraArgs={
                "ContentType": content_type(n),
                "CacheControl": IMMUTABLE,
                "Metadata": {"sha256": local[n].sha256},
            },
        )
        got = _head_size(s3, bucket, key)
        if got != local[n].bytes:
            raise SystemExit(f"{key}: uploaded {got} bytes, expected {local[n].bytes}")
        log.info(
            "  uploaded %s (%.1f MB, %.0f s)",
            key,
            local[n].bytes / 1e6,
            time.time() - t0,
        )

    body = json.dumps(manifest, indent=1).encode()
    for rel in (f"{bid}/manifest.json", "manifest.json"):  # the pointer last
        s3.put_object(
            Bucket=bucket,
            Key=prefix + rel,
            Body=body,
            ContentType="application/json",
            CacheControl=cache_control(rel, pc["manifest_max_age_s"]),
        )
    log.info("published %s build %s (previous: %s)", region, bid, live_build or "none")
    verify(pc, prefix, manifest, out_dir, files)
    prune(cfg, region, s3=s3)  # only lists: a reminder (ADR-085)


def rollback(cfg: dict, region: str, bid: str, s3=None) -> None:
    """Point the region at an earlier build again: its kept manifest over the live one. Without a
    build id, lists them."""
    pc = cfg["publish"]
    prefix, bucket = region_prefix(pc["prefix"], region), pc["bucket"]
    s3 = s3 or s3_client(credentials(pc["keychain_service"]))
    # a folder without a manifest only holds files a later build still uses (`prune`)
    tail = "/manifest.json"
    builds = sorted(
        k[: -len(tail)] for k in _objects(s3, bucket, prefix) if k.endswith(tail)
    )
    if bid not in builds:
        raise SystemExit(f"builds of {region}: {', '.join(builds) or 'none'}")
    body = s3.get_object(Bucket=bucket, Key=f"{prefix}{bid}/manifest.json")["Body"].read()  # fmt: skip
    for f in json.loads(body)["files"].values():
        if _head_size(s3, bucket, prefix + f["path"]) != f["bytes"]:
            raise SystemExit(f"build {bid} is incomplete: {f['path']}")
    s3.put_object(
        Bucket=bucket,
        Key=prefix + "manifest.json",
        Body=body,
        ContentType="application/json",
        CacheControl=cache_control("manifest.json", pc["manifest_max_age_s"]),
    )
    log.info("%s is back on build %s; pages already open need a reload", region, bid)


def references(manifest: dict) -> set[str]:
    """Every path (relative to the region folder) a published manifest points at."""
    return {
        *(f["path"] for f in manifest["files"].values()),
        *manifest["layers"].values(),
        *(p for part in manifest.get("parts", {}).values() for p in part["paths"]),
    }


def prune_plan(
    objects: dict[str, int], live: dict, manifests: dict[str, dict], keep: int
) -> tuple[list[str], list[str]]:
    """The builds to keep, oldest first, and the paths to delete.

    Kept: the live build, the `keep` - 1 newest complete ones before it, and everything newer than it (a
    publish under way, or builds rolled back from), each with the older files it still uses. Only files
    in build folders are ever deleted. `objects`: path → size; `manifests`: build id → its manifest."""
    if keep < 1:
        raise SystemExit("keep at least 1 build, the live one")
    bid = live["build"]
    if not _BUILD.match(bid):
        raise SystemExit(f"unexpected live build id {bid!r}")
    if missing := references(live) - set(objects):
        raise SystemExit(
            f"live build {bid} is incomplete: {', '.join(sorted(missing))}"
        )
    older = [
        b
        for b in sorted(manifests, reverse=True)
        if b < bid and references(manifests[b]) <= set(objects)
    ]
    builds = sorted({bid, *older[: keep - 1], *(b for b in manifests if b > bid)})
    used = references(live) | {f"{b}/manifest.json" for b in builds}
    for b in builds:
        if b in manifests:
            used |= references(manifests[b])
    gone = []
    for path in sorted(objects):
        folder, slash, _ = path.partition("/")
        if slash and _BUILD.match(folder) and folder <= bid and path not in used:
            gone.append(path)
    return builds, gone


def prune(
    cfg: dict, region: str, keep: int | None = None, delete: bool = False, s3=None
) -> None:
    """List the region's files on R2 that no kept build uses; with `delete`, delete them (ADR-085)."""
    pc = cfg["publish"]
    prefix, bucket = region_prefix(pc["prefix"], region), pc["bucket"]
    s3 = s3 or s3_client(credentials(pc["keychain_service"]))
    objects = _objects(s3, bucket, prefix)
    if "manifest.json" not in objects:
        raise SystemExit(f"{region} is not published")

    def read(rel: str) -> dict:
        got = s3.get_object(Bucket=bucket, Key=prefix + rel)
        return json.loads(got["Body"].read())

    live = read("manifest.json")
    manifests = {
        b: read(f"{b}/manifest.json")
        for b in {p.partition("/")[0] for p in objects}
        if _BUILD.match(b) and f"{b}/manifest.json" in objects
    }
    keep = pc["keep_builds"] if keep is None else keep
    builds, gone = prune_plan(objects, live, manifests, keep)

    size = sum(objects[p] for p in gone)
    for b in builds:
        log.info("keep   %s%s", b, " (live)" if b == live["build"] else "")
    folders: dict[str, list[int]] = {}
    for p in gone:
        folders.setdefault(p.partition("/")[0], []).append(objects[p])
    for b, sizes in folders.items():
        log.info("unused %s %4d files %8.1f MB", b, len(sizes), sum(sizes) / 1e6)
    log.info(
        "%s: %d of %d files unused, %.2f of %.2f GB",
        region, len(gone), len(objects), size / 1e9, sum(objects.values()) / 1e9,
    )  # fmt: skip
    if not gone:
        return
    if not delete:
        log.info(
            "nothing deleted. Once the live map looks right, delete them for good with:\n"
            "  uv run fishtopo prune --region %s%s --delete",
            region,
            "" if keep == pc["keep_builds"] else f" --keep {keep}",
        )
        return
    if read("manifest.json")["build"] != live["build"]:
        raise SystemExit("the live build changed meanwhile: nothing deleted, run again")
    for i in range(0, len(gone), 1000):  # S3's limit per request
        got = s3.delete_objects(
            Bucket=bucket,
            Delete={"Objects": [{"Key": prefix + p} for p in gone[i : i + 1000]]},
        )
        if errs := got.get("Errors"):
            raise SystemExit(f"{len(errs)} files not deleted, first: {errs[0]}")
    if left := set(gone) & set(_objects(s3, bucket, prefix)):
        raise SystemExit(f"{len(left)} files are still there")
    log.info("deleted %d files, %.2f GB", len(gone), size / 1e9)


def _objects(s3, bucket: str, prefix: str) -> dict[str, int]:
    """Every object under `prefix`: key without the prefix → size."""
    pages = s3.get_paginator("list_objects_v2").paginate(Bucket=bucket, Prefix=prefix)
    return {
        o["Key"][len(prefix) :]: o["Size"] for p in pages for o in p.get("Contents", [])
    }


def _head_size(s3, bucket: str, key: str) -> int | None:
    from botocore.exceptions import ClientError

    try:
        return s3.head_object(Bucket=bucket, Key=key)["ContentLength"]
    except ClientError as e:
        if e.response.get("Error", {}).get("Code") in ("404", "NoSuchKey", "NotFound"):
            return None
        raise


# --- verify -------------------------------------------------------------------------------------


def check_range_response(
    status: int,
    headers: dict[str, str],
    body: bytes,
    start: int,
    want: bytes,
    size: int,
) -> list[str]:
    """Problems with a ranged GET of [start, start + len(want)) of a `size`-byte file."""
    end = start + len(want) - 1
    errs = []
    if status != 206:
        errs.append(f"status {status}, want 206")
    cr = headers.get("content-range")
    if cr != f"bytes {start}-{end}/{size}":
        errs.append(f"Content-Range {cr!r}, want 'bytes {start}-{end}/{size}'")
    if body != want:
        errs.append("bytes differ from the local file")
    if not headers.get("etag"):
        errs.append("no ETag")
    return errs


def check_cors(headers: dict[str, str], origin: str) -> list[str]:
    """Problems with a CORS response to a request from `origin`: the PMTiles reader needs to read
    Content-Range, ETag and Content-Length."""
    errs = []
    acao = headers.get("access-control-allow-origin")
    if acao not in ("*", origin):
        errs.append(f"Access-Control-Allow-Origin {acao!r} for {origin}")
    exposed = {
        h.strip().lower()
        for h in headers.get("access-control-expose-headers", "").split(",")
    }
    for h in ("content-range", "etag", "content-length"):
        if h not in exposed and "*" not in exposed:
            errs.append(f"{h} not in Access-Control-Expose-Headers")
    return errs


def verify(
    pc: dict, prefix: str, manifest: dict, out_dir: Path, files: dict[str, Path]
) -> None:
    """Through the public URL, as a browser on the app's origin would: the pointer manifest names this
    build, and ranged reads of each PMTiles file (header and last KB) match the local bytes, with CORS."""
    base = f"{pc['public_url'].rstrip('/')}/{prefix}"
    origin = pc["cors_check_origin"]
    errs = []
    with httpx.Client(timeout=60, headers={"Origin": origin}) as c:
        r = c.get(base + "manifest.json", params={"t": str(time.time_ns())})
        got = r.json().get("build") if r.status_code == 200 else None
        if got != manifest["build"]:
            errs.append(f"manifest.json: status {r.status_code}, build {got}")
        acao = r.headers.get("access-control-allow-origin")
        if acao not in ("*", origin):
            errs.append(f"manifest.json: Access-Control-Allow-Origin {acao!r}")
        pre = c.options(
            base + "manifest.json",
            headers={
                "Access-Control-Request-Method": "GET",
                "Access-Control-Request-Headers": "range",
            },
        )
        if (
            pre.status_code >= 300
            or "range"
            not in pre.headers.get("access-control-allow-headers", "").lower()
        ):
            errs.append(
                f"CORS preflight for Range: status {pre.status_code}, allow-headers {pre.headers.get('access-control-allow-headers')!r}"
            )
        for name, path in sorted(files.items()):
            size = path.stat().st_size
            url = base + manifest["files"][name]["path"]
            if not name.endswith(".pmtiles"):
                # Whole file (small): the edge compresses JSON, so there's no Content-Length
                g = c.get(url)
                digest = hashlib.sha256(g.content).hexdigest()
                if g.status_code != 200 or digest != manifest["files"][name]["sha256"]:
                    errs.append(
                        f"{name}: GET {g.status_code}, content differs from the local file"
                    )
                continue
            with open(path, "rb") as f:
                head = f.read(PMTILES_HEADER)
                tail_start = max(0, size - 1024)
                f.seek(tail_start)
                tail = f.read()
            for start, want in ((0, head), (tail_start, tail)):
                end = start + len(want) - 1
                r = c.get(url, headers={"Range": f"bytes={start}-{end}"})
                h = dict(r.headers)
                found = check_range_response(
                    r.status_code, h, r.content, start, want, size
                )
                found += check_cors(h, origin)
                if h.get("cache-control") != IMMUTABLE:
                    found.append(f"Cache-Control {h.get('cache-control')!r}")
                errs += [f"{name} bytes {start}-{end}: {e}" for e in found]
            log.info(
                "  verified %s (%s)",
                url,
                r.headers.get("cf-cache-status", "no cf-cache-status"),
            )
    if errs:
        raise SystemExit("verification failed:\n  " + "\n  ".join(errs))
    log.info("verified %s through %s", manifest["build"], base)
