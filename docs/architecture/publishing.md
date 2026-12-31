# Architecture: publishing and deploying (`fishtopo publish`, ADR-042)

Part of [ARCHITECTURE.md](../ARCHITECTURE.md).

- `fishtopo publish --region R [--dry-run] [--force] [--verify-only]` (`publish.py`; settings in `config.yaml` `publish`): sha256 of each file the local `manifest.json` lists → the live pointer `tiles/R/manifest.json` read through the public URL (fresh query string, past the edge cache) → files whose sha256/size differ go to `tiles/R/<build-id>/<file>` (boto3, S3 API at `<account>.r2.cloudflarestorage.com`, multipart; size checked after upload); unchanged files keep their old key → `tiles/R/<build-id>/manifest.json`, then the pointer. Nothing changed: nothing published.
- Before uploading, `check.py` compares the layers with the live build's and changed depth tiles with charted soundings, and stops if a source looks broken (`--skip-checks` overrides); `--rollback BUILD` puts an earlier build's manifest back (ADR-077).
- `fishtopo prune --region R [--keep N] [--delete]` (ADR-085): lists, and with `--delete` deletes, the files in `tiles/R/<build-id>/` that no kept build's manifest names. Kept: the live build, the complete ones before it up to `publish.keep_builds` in all, and anything newer than the live build. A publish ends with this list.
- Published manifest = local manifest with `layers` as `<build-id>/<file>` paths, plus `build`, `published`, `files` (path, sha256, bytes).
- Cache-Control: build files `public, max-age=31536000, immutable`; pointer `public, max-age=60`. A Cloudflare cache rule makes `data.fishtopo.com` cacheable at the edge.
- Verify (also after every publish): through `https://data.fishtopo.com` with `Origin: https://fishtopo.com`: pointer names the build; CORS preflight allows `Range`; per PMTiles file, ranged GETs of the 127-byte header and the last KB → 206, exact `Content-Range`, ETag, local bytes, immutable Cache-Control, `Content-Range`/`ETag`/`Content-Length` exposed; `land.geojson` downloaded whole and its sha256 compared (the edge compresses it, so no Content-Length).
- App (ADR-043): Worker `fishtopo` with static assets (`app/wrangler.jsonc`, `workers_dev`/preview URLs off), custom domain https://fishtopo.com.
  - `.github/workflows/deploy-app.yml` on push to main touching `app/`, `styles/` or itself (or by hand), two jobs (ADR-075): `build`, without secrets: `npm ci` → typecheck → tests → production build (`app/.env.production`: `VITE_DATA_URL=https://data.fishtopo.com/tiles/`) → "Not for navigation" check (in the JS bundle) → `dist` as an artifact; `deploy`, after Krishna approves it on GitHub: `wrangler deploy` (locked in `app/deploy/`) of that artifact with secrets of the `production` environment (main only) `CLOUDFLARE_API_TOKEN` (`fishtopo-deploy`: Workers Scripts Edit only) and `CLOUDFLARE_ACCOUNT_ID`.
  - `app/public/_headers`: `/assets/*` immutable, `index.html` no-cache.
- R2 bucket CORS: `pipeline/r2-cors.json` (apply with `wrangler r2 bucket cors set fishtopo-data --file …`, needs a login with R2 rights).

## One-time setup (done 2026-12-17/22)
- Cloudflare zone with Always Use HTTPS.
- `www` → `https://fishtopo.com` (proxied CNAME + 301 redirect rule, 2026-12-22).
- Email Routing for hello@fishtopo.com (2026-12-22).
- R2 bucket `fishtopo-data` on `data.fishtopo.com` with CORS (`pipeline/r2-cors.json`) and a cache rule.
- R2 bucket `tunatemp-data` (TunaTemp's) also on `sat.fishtopo.com`; its CORS rule also allows `https://fishtopo.com` and `capacitor://localhost` (2026-12-30, ADR-108).
- Worker `fishtopo` on `fishtopo.com`.
- GitHub environment `production` with the Cloudflare secrets (ADR-043); repo public (ADR-014).
- Toolchain: GDAL 3.13, tippecanoe 2.79, pmtiles 1.31 (Homebrew), Node 26, uv 0.13, Playwright Chromium + WebKit.
