# FishTopo

Offline-capable boating/kayak map for the California coast from Cape Mendocino to Point Sur, including SF Bay (ADR-020). Killer feature: high-resolution
shaded-relief bathymetry for fishing. Also nav aids (NOAA S-57 ENC) and MPAs. Later: waypoints/routes/tracks with GPX import/export,
measure tool, better land map, launch spots, tides/currents. Served at https://fishtopo.com. Single developer (Krishna); used by others too, so web + iOS + Android (ADR-048).

## Start / end of every session
- Read `docs/PROGRESS.md` first. Update it before ending: keep it a short current-state page (where things stand / recent / next / open questions); move old detail to `docs/archive/`.
- Any non-trivial choice (library, format, data product, datum, infra) → add an entry to `docs/DECISIONS.md`.
- If a decision causes problems, say so and propose superseding it; Krishna wants decisions re-opened rather than worked around.

## Where things live (each fact in one place; elsewhere, link to it)
| Doc | Holds |
|---|---|
| `docs/PLAN.md` | goals, phases as checklists, risks |
| `docs/ARCHITECTURE.md` | how the system works (as built): pipeline steps, file layouts, app structure |
| `docs/DECISIONS.md` | why: one ADR per choice; supersede, never rewrite |
| `docs/data-sources.md` | facts about each source: URLs, resolution, CRS, vertical datum, **licence**, coverage, quirks |
| `docs/PROGRESS.md` | current state, recent work, next steps, **open questions**, credential expiry (older log: `docs/archive/`) |
| `pipeline/config.yaml` | region bboxes, source priority, zooms, contour intervals (the docs don't repeat the numbers) |

## Layout
- `pipeline/` — Python + GDAL batch build: fetch → normalize → MLLW → merge → mask → derive → tile → publish
- `app/` — Vite + TypeScript + MapLibre GL JS (PMTiles over HTTP range requests); later Capacitor for iOS/Android
- `styles/` — MapLibre style and depth color ramps, shared by pipeline and app
- `docs/` — see table above

## Commands
- Pipeline (`cd pipeline`): `uv run pytest` · `uv run ruff check . && uv run ruff format --check .`
- Build: `uv run fishtopo build --region pedro-point [--steps merge relief dem contours confidence mpa navaids] [--workers N] [--force]` (`--steps mpa` / `navaids` alone refresh those layers in ~1 s / ~10 s without touching the bathymetry, ADR-045/046; `confidence` alone after the merge, ~2.5 min on `norcal`, ADR-073) (from scratch ~1.5 min once downloads are cached, since pedro-point is on a 1 m grid; `pacifica-hmb` ~3.5 min; merge and contours skip blocks whose inputs haven't changed (ADR-028), `--force` redoes them; `relief`/`dem`/`contours` alone reuse the merged levels in `data/work/` (per-block GeoTIFFs per level + one VRT per level, ADR-027/031); read them stacked with `fishtopo.stack.read`, not the VRTs alone)
- Publish (ADR-042): `uv run fishtopo publish --region R [--dry-run] [--force] [--verify-only] [--skip-checks] [--rollback [BUILD]]` (checks layers and depths first, ADR-077; then `uv run fishtopo prune --region R [--keep N]` lists old builds' unused files on R2, and `--delete` deletes them for good: ask Krishna first, ADR-085; R2 credentials from the Keychain, service `fishtopo-r2`); the app deploys on push to main once Krishna approves the run on GitHub (Actions → Cloudflare Worker, ADR-043, ADR-075), so pushing app changes is outward-facing. Ask Krishna first.
- Look at tiles without the app: `uv run python notebooks/preview.py data/out/pedro-point/bathy-relief.pmtiles 16 OUT.png`
- Region polygon for an open-coast region (prints YAML vertices): `uv run python notebooks/make_polygon.py data/raw/osm/coastline_<region>.json OUT.png [--south S] [--north N] [--bbox W S E N]`
- `norcal` (ADR-057): the live region, now the full planned area (`polygon` = `final_polygon`; it was grown in stages with `uv run python notebooks/make_stage_polygon.py OUT.png [--south S] [--north N]`). Its bbox never changes. Full build from cached downloads: merge ~55 min, all steps ~2.6 h; `--steps relief` alone ~35 min.
- Steps along block edges after a build: `uv run python notebooks/block_seams.py REGION` (~20 s; `norcal` takes many minutes) · two builds' tiles: `uv run python notebooks/compare_tiles.py OLD NEW [--dem]`
- Phase 0 coverage plot: `uv run python notebooks/phase0_sources.py OUT.png`
- Check a merge change leaves the DEM unchanged: copy `data/work/<region>/` aside first, then `uv run python notebooks/compare_dem.py OLD_DIR data/work/<region> [block_size_m]`
- App (`cd app`): `npm run dev` → http://localhost:5173 (serves `pipeline/data/out` at `/data/`) · `npm test` · `npm run typecheck` · with the dev server running: `npm run smoke:tools` (measure, marks, GPX, sun; `--browser webkit`) and `npm run smoke -- [--url …] [--screenshot f.png --zoom 16 --center=-122.5175,37.5975]`
- Production build under its real headers (ADR-071): `npm run build && node scripts/check-build.mjs && npm run smoke:security` (~15 s, port 5174); run it after adding an outside host, worker or inline script. `npm run smoke:launch` (same port, ADR-072): first visit, and the map with OpenFreeMap cut off. `node scripts/requests.mjs [--url …]` (~45 s): data requests of a restless phone user, Photo and Topo (ADR-076). `node scripts/make-images.mjs`: icons and link preview. `node scripts/serve-dist.mjs` serves that build for the other smoke tests. `?region=` and `?data=` work only on the dev server.
- Live location (ADR-082): `npm run build && npm run smoke:live` (~2 min, port 5174: relay and two simulated boats; ~1 min side by side with `--browser chromium` and `--browser webkit --port 5173`). By hand on the dev server: also `npm run live` (relay on port 8787; needs a `dist/`). Both use wrangler from `app/deploy`: `npm ci --ignore-scripts --prefix deploy` once.
- Land map (ADR-050): `uv run fishtopo build --region R --steps land-topo` (or `land-photo`; opt-in, after the bathymetry; topo ~2 min once the lidar is cached, photos ~10 min; 1–2 GB each first time), then publish as usual. The app shows the Plain / Topo / Photo switch when the region's manifest has `land-topo`; `?land=topo|photo|plain` overrides the saved choice. Screenshots: `cd app && node scripts/landmap-shots.mjs OUT_DIR`
- Phone on the same Wi-Fi: `npm run dev -- --host`, then open the printed network URL.

## Gotchas
- Use absolute paths in Bash (`/Users/krishna/Documents/code/fishtopo/...`); the working directory persists between calls.
- Run shell loops that rely on word splitting with `bash -c`; the default shell is zsh.
- `vdatum.noaa.gov` refuses automated downloads (403); grids must be fetched by Krishna in a browser. Don't try to get around it.
- BlueTopo GeoTIFFs carry a compound CRS (NAD83 / UTM 10N + NAVD88): rasterio's `crs.to_epsg()` returns None; use the WKT.
- MapLibre GL JS 6: no default export (use named imports), and the worker URL must be set (`setWorkerUrl(workerUrl)` with `?url` import) or Vite breaks it. Generate icons with `map.setMissingStyleImageResolver`, not the `styleimagemissing` event (too late: icons stay missing).
- Installing GDAL via Homebrew upgraded `simdjson` and broke Homebrew `node` (dyld error) on 2026-12-10; `brew upgrade node` fixed it (now Node 26). If `node` fails with a missing dylib after a `brew install`, upgrade node.
- The smoke test taps a fixed point (−122.515, 37.600); with `--center`/`--zoom` keep it on screen and clear of the buttons on the right, or the readout wait times out. The full area opens at z6.8, too far out for that tap: pass `--zoom 13 --center=-122.5175,37.5975` (also for `?region=` copies of other stages).
- The Mac sleeps after a minute idle, also mid-build: run long builds under `caffeinate -is`.
- Don't edit `pipeline/src` or `config.yaml` during a build: spawned workers import the code as it is then. Changing a file that shapes the merge (`cache.MERGE_CODE`) also re-merges every block.
- Overpass can take ~1 min (and sometimes returns 502: retry); the coastline is cached per region **name** in `data/raw/osm/` and never refetched: delete the file when a region's bbox grows, or the land polygon misses the new coast.
- Moving a region's bbox south, north or west shifts its grid (west edge = smallest projected x on the bbox outline) → every block rebuilds and NOAA BAG crops are cut again.
- NOAA BAG crops in `data/raw/noaa_bag/` are keyed to the region grid's bounds: changing a region's grid (`resolution_m`, `grid_offset_m`, bbox) re-downloads the whole BAGs (minutes).
- If port 5173 is taken, Vite moves to 5174: pass `--url http://localhost:5174/…` to `npm run smoke`.
- Download only what intersects the region. Downloads and `pipeline/data/work/` are kept between builds (ADR-051; 544 GB free on 2026-12-20): delete only a region's leftovers once it's dropped or renamed.
- Cross-origin fetches to `data.fishtopo.com` must send only headers the R2 CORS policy allows (`pipeline/r2-cors.json`): no `cache:` modes on `fetch` (Safari adds `Cache-Control`, the preflight gets 403, "Load failed"). Check app changes with `npm run smoke -- --browser webkit` too.
- Never print secret values; only check whether they're set.

## Conventions
- Python 3.12, `uv`, `ruff` (lint+format), `pytest`. rasterio / numpy / scipy; GDAL CLI tools (`gdaldem`, `gdal_contour`) via `subprocess` where they're the best tool.
- TypeScript strict, `npm`, no UI framework unless a decision says otherwise.
- Internal units: metres, **elevation positive up relative to MLLW** (depth negative). Feet only in the UI and contour labels.
- Coordinates in the UI: degrees and decimal minutes via `app/src/lib/coords.ts` (ADR-047); decimal degrees everywhere else.
- Never hard-code bboxes or source priorities: read `pipeline/config.yaml`.
- Never commit downloaded data, rasters, tiles, or credentials.
- Pipeline steps are idempotent and skip work whose inputs haven't changed.
- Test numerical code (datum shift, merge/feathering, contour levels) on small synthetic grids.
- The app and every published tileset say "Not for navigation".
