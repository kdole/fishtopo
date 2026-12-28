# Pipeline: commands, gotchas, conventions

How it works: `docs/architecture/pipeline.md`; publishing: `docs/architecture/publishing.md`. Run everything from `pipeline/`.

## Commands
- Tests and lint: `uv run pytest` · `uv run ruff check . && uv run ruff format --check .`
- Build: `uv run fishtopo build --region pedro-point [--steps …] [--workers N] [--force]`
  - Steps: `merge relief dem contours confidence mpa navaids`; opt-in `land-topo land-photo`.
  - From scratch, downloads cached: `pedro-point` ~1.5 min (1 m grid), `pacifica-hmb` ~3.5 min.
  - Merge and contours skip blocks whose inputs haven't changed (ADR-028); `--force` redoes them.
  - `relief` / `dem` / `contours` alone reuse the merged levels in `data/work/` (per-block GeoTIFFs per level + one VRT per level, ADR-027/031). Read them stacked with `fishtopo.stack.read`, not the VRTs alone.
  - `mpa` / `navaids` alone refresh those layers in ~1 s / ~10 s without touching the bathymetry (ADR-045/046). `confidence` alone, after the merge: ~2.5 min on `norcal` (ADR-073).
- `norcal` (ADR-057): the live region, the full planned area (`polygon` = `final_polygon`). Its bbox never changes. Full build from cached downloads: merge ~55 min, all steps ~2.6 h; `--steps relief` alone ~35 min.
- Land map (ADR-050): `--steps land-topo` (or `land-photo`), after the bathymetry; topo ~2 min once the lidar is cached, photos ~10 min; 1–2 GB each first time. Then publish as usual. The app shows Plain / Topo / Photo when the manifest has `land-topo`.
- Publish (ADR-042; **ask Krishna first**): `uv run fishtopo publish --region R [--dry-run] [--force] [--verify-only] [--skip-checks] [--rollback [BUILD]]`. Checks layers and depths first (ADR-077). R2 credentials from the Keychain, service `fishtopo-r2`.
- Prune (ADR-085): `uv run fishtopo prune --region R [--keep N]` lists old builds' unused files on R2; `--delete` deletes them for good (**ask first**).

### Looking and comparing
- Tiles without the app: `uv run python notebooks/preview.py data/out/pedro-point/bathy-relief.pmtiles 16 OUT.png`
- A merge change leaves the DEM unchanged: copy `data/work/<region>/` aside first, then `uv run python notebooks/compare_dem.py OLD_DIR data/work/<region> [block_size_m]`
- Two merges, block by block, with before/after pictures of every area with major changes: `uv run --with matplotlib python notebooks/changes.py OLD_WORK data/work/<region> OUT_DIR` (~1 min; ADR-090)
- Steps along block edges: `uv run python notebooks/block_seams.py REGION` (~20 s; `norcal` takes many minutes)
- Two builds' tiles: `uv run python notebooks/compare_tiles.py OLD NEW [--dem]`
- Region polygon for an open-coast region (prints YAML vertices): `uv run python notebooks/make_polygon.py data/raw/osm/coastline_<region>.json OUT.png [--south S] [--north N] [--bbox W S E N]`; `norcal`'s stages: `uv run python notebooks/make_stage_polygon.py OUT.png [--south S] [--north N]`
- Phase 0 coverage plot: `uv run python notebooks/phase0_sources.py OUT.png`

## Gotchas
### Builds
- The Mac sleeps after a minute idle, also mid-build: run long builds under `caffeinate -is`.
- Don't edit `pipeline/src` or `config.yaml` during a build: spawned workers import the code as it is then. Changing a file that shapes the merge (`cache.MERGE_CODE`) also re-merges every block.
- Moving a region's bbox south, north or west shifts its grid (west edge = smallest projected x on the bbox outline) → every block rebuilds and NOAA BAG crops are cut again.
- Downloads and `data/work/` are kept between builds (ADR-051; 544 GB free on 2026-12-20): delete only a region's leftovers once it's dropped or renamed. Download only what intersects the region.

### Sources
- `vdatum.noaa.gov` refuses automated downloads (403); grids must be fetched by Krishna in a browser. Don't try to get around it.
- BlueTopo GeoTIFFs carry a compound CRS (NAD83 / UTM 10N + NAVD88): rasterio's `crs.to_epsg()` returns None; use the WKT.
- NOAA BAG crops in `data/raw/noaa_bag/` are keyed to the region grid's bounds: changing a region's grid (`resolution_m`, `grid_offset_m`, bbox) re-downloads the whole BAGs (minutes).
- Overpass can take ~1 min (and sometimes returns 502: retry); the coastline is cached per region **name** in `data/raw/osm/` and never refetched: delete the file when a region's bbox grows, or the land polygon misses the new coast.

### Toolchain
- Installing GDAL via Homebrew upgraded `simdjson` and broke Homebrew `node` (dyld error) on 2026-12-10; `brew upgrade node` fixed it (now Node 26). If `node` fails with a missing dylib after a `brew install`, upgrade node.

## Conventions
- Python 3.12, `uv`, `ruff` (lint+format), `pytest`. rasterio / numpy / scipy; GDAL CLI tools (`gdaldem`, `gdal_contour`) via `subprocess` where they're the best tool.
- Steps are idempotent and skip work whose inputs haven't changed.
- Test numerical code (datum shift, merge/feathering, contour levels) on small synthetic grids.
- A new source: its licence goes in `docs/data-sources.md` before anything built from it is published.
