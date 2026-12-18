# FishTopo — Architecture

_As built for the Phase 1 prototype (2026-12-10)._

## Overview

```
 sources (data-sources.md) ──▶ pipeline/  (Python + GDAL, run by hand on a local machine)
                                 fetch → normalize → datum (→ MLLW) → merge → mask
                                 → derive (hillshade, bands, contours, DEM) → tile → publish
                                        │
                                        ▼
               Cloudflare R2, public at https://data.fishtopo.com (CORS, Range)
                 tiles/<region>/<build-id>/*.pmtiles     manifest.json
                                        ▲  HTTP range requests (pmtiles protocol)
                                        │
               app/ (Vite + MapLibre GL JS) on Cloudflare Pages → https://fishtopo.com
               later: same build in Capacitor (iOS/Android), PMTiles stored on-device
```

The bathymetry pipeline is a **batch build** run when sources or styling change, not a schedule. Later
recurring jobs (tide predictions, ENC updates) can use GitHub Actions.

## Repo layout
```
fishtopo/
├── CLAUDE.md  README.md
├── docs/
├── pipeline/
│   ├── pyproject.toml          uv-managed
│   ├── config.yaml             regions, priority, datum stations, render/tile settings
│   ├── src/fishtopo/
│   │   ├── cli.py              `fishtopo build --region <name> [--steps merge relief dem contours] [--workers N] [--force]`
│   │   ├── config.py           config + region grid (bbox or polygon → snapped grid in the working CRS) + levels + processing blocks
│   │   ├── cache.py            per-block cache keys: code version, config subset, file ids (ADR-028)
│   │   ├── sources/            http.py (download + SHA-256), noaa_bag.py, csmp.py, bluetopo.py, land.py (Overpass coastline)
│   │   ├── build.py            fetch → normalize → datum → merge per level → mask; BlueTopo clean-up; level VRTs
│   │   ├── stack.py            reads a merge output with every level stacked, on any grid (ADR-031)
│   │   ├── datum.py  merge.py  NAVD88 → MLLW (station offset grid through water, ADR-030); priority merge with spline seam bands
│   │   ├── level.py            vertical offsets of BlueTopo's low-confidence surveys from their boundary steps (ADR-040)
│   │   ├── fill.py             harmonic / biharmonic / tension-spline fills (sparse solves)
│   │   ├── render.py           depth bands, hillshade (numpy Horn, = gdaldem; soft slope limit, ADR-038), Terrarium encoding
│   │   ├── tiles.py            per-zoom raster pyramids → PMTiles; tile stats
│   │   └── contours.py         per block on its finest level: smoothed DEM in ft → gdal_contour → clip; join → tippecanoe → PMTiles
│   ├── data/                   gitignored: raw/<source>/, work/<region>/, out/<region>/
│   ├── notebooks/              phase0_sources.py (coverage plot), preview.py (mosaic a PMTiles zoom), compare_dem.py (diff two merge outputs, levels stacked)
│   └── tests/
├── app/                        Vite + TS + MapLibre GL JS 6
│   ├── src/main.ts             map, layers, panel, tap → depth
│   ├── src/lib/depth.ts        ramp parsing, Terrarium decode, ft formatting (+ tests)
│   ├── scripts/smoke.mjs       headless Chromium check against the dev server (+ screenshots)
│   └── vite.config.ts          dev middleware serving pipeline/data/out at /data/ with Range
└── styles/ramps/depth-ft.txt   depth bands, read by the pipeline and the app
```

## Pipeline (`fishtopo build`)
1. **Fetch** — NOAA survey BAGs from NCEI (each downloaded whole, cropped to the region grid + margin as `data/raw/noaa_bag/<grid>.<region>.tif`, then deleted; re-cropped if the bounds change); CSMP zip (a grid with `georef` in config is read through `<tif>.georef.vrt` carrying the corrected CRS and corner, ADR-036; one with `upsampled` is split once into its true-resolution part and a smoothed coarse part on the 4 m lattice, `<stem>.split-<hash>.{native,coarse}.tif`, stacked finest first with per-pixel cell sizes, ADR-037); BlueTopo tiles from the newest tile-scheme GeoPackage (SHA-256 checked); OSM coastline for the padded bbox from Overpass. Files already present are skipped.
Steps 2–6 run per processing block (ADR-020, ADR-027): the region grid is cut into `blocks.size_m` squares, each processed with a `blocks.margin_m` overlap (clipped to the region) and cut back to its core (`config.blocks`, `build.merge_block`), in a pool of `blocks.workers` processes (`--workers`; one BLAS/OpenMP thread each). **Region extent** (ADR-020): a region is a bbox or a lon/lat `polygon` (grid over its bounding box); only blocks whose core, padded by `blocks.skip_pad_m`, holds sea inside the region and outside the land polygon build (`build.region_blocks`; others get no files, no contours, and read as NaN). With a polygon, a block's outputs are cut to the polygon grown by 4 cells of the coarsest level (`build.stored_area`: each level is cut on its own cells, and `stack.read` falls back to the level below next to a cut, so an exact cut changed values inside the polygon); the relief alpha, the contours and the app's outside mask cut at the polygon itself, and tiles that don't touch it aren't rendered. Sources are fetched once per region; Each block reads only the source files within 200 m of its grid; NOAA grids through a padded window; the land polygon is built once. **Cache** (ADR-028): each block's key (grid, merge grids, merge config, source file ids, land inside it, region polygon inside it, datum offset, code version) is stored in `blocks/keys/<row>_<col>.json` with its stats; blocks whose key matches are skipped (`--force` reruns all), the rest run slowest first (by last time).

2. **Normalize** — each source warped onto the block's merge grid (`work_crs`), metres, NaN nodata. **Levels** (ADR-024, ADR-029, ADR-031): a region's grid is its finest level (`resolution_m`, `grid_offset_m`); `coarse_levels` adds coarser ones, each a cell size on a fixed lattice (`pacifica-hmb`: 1 m at x.5, 2 m on even metres as CSMP, 4 m at 4k + 2 as BlueTopo). Each source's cells *need* the coarsest level that takes them as they are (`config.need_level`: a coarser cell, or the same size on the same lattice; NOAA's 2 m cells on odd metres need 1 m). A block runs steps 2–5 on every level from the coarsest down to the finest that some file's data within its core + `fine_blend_m` needs (`build.finest_need`, `merge_grids`; levels other than the region's cover the block grid, snapped outward), coarse first. Each finer level's result is used unchanged where its dominant data needs that level or a finer one, fading into the coarser result (bilinear onto its grid) over `fine_blend_m` outside those pixels (`blend_fine`, `block_outputs`). A region with one level (`pedro-point`) merges on its grid only.
3. **NOAA BAG surface** (ADR-018) — each grid despiked at native resolution, averaged onto the region grid (copied cell for cell when the grid matches), blended in config order (1 m before 2 m), small holes filled. **BlueTopo clean-up** (ADR-010, ADR-022) — contributor band + RAT → class per pixel (modern / chart / old); fragments < 200 m² absorbed. Topo-only lidar (`topo_only`, ADR-041) below +2 m is its sea surface: low-confidence, and in the trend replaced by a harmonic interpolation of the BlueTopo around it (land capped at +2 m); levelling leaves it out. Modern pixels (minus 2 px next to low-confidence ones) form the merge layer, seams between modern surveys blurred ±10 m from modern pixels only. Chart/old areas only give a trend (ADR-040): each survey shifted by its levelling offset (`level.survey_offsets`, solved once per build over the region from slope-corrected boundary steps, modern surveys fixed; `work/<region>/survey_offsets.json`) and smoothed at σ = 0.2 × its RAT horizontal uncertainty (20–100 m), fading to the widest σ within 150 m of a boundary between low-confidence surveys; computed on BlueTopo's lattice over the block grid + `trend_pad_m`, so blocks match a whole-region build.
4. **Datum** — per source `vertical_datum`: NAVD88 → MLLW per pixel (ADR-030): once per region, CO-OPS station datums (`datum.stations`, cached in `raw/coops/`) inside the land polygon's extent are interpolated through water (Dijkstra water-path distance on a `datum.grid_m` grid, modified Shepard weights) into `work/<region>/mllw_offset.tif`, which each block samples on its merge grid; no station inside → the nearest one's value. MLLW sources (NOAA BAGs) unchanged.
5. **Merge** — NOAA BAG over CSMP over BlueTopo modern (`priority` in config; NOAA and CSMP edges trimmed 4 m); each layer unchanged up to its edge; within 60 m outside it, the lower surface is shifted by a tension-spline correction that matches the actual difference at the edge (ADR-021, ADR-022; solvers in `fill.py`). Then low-confidence areas are filled (ADR-034; `build.fill_low_confidence`): trend + a correction (merged surface − trend around the gap, known values above `fill_land_cap_m` taken as the cap, ADR-032) that fades to 0 within `fill_fade_m`: the known differences extended by a normalized Gaussian × smoothstep taper, joined to the exact edge by a tension-spline solve in a 6 px band. Each pixel depends only on data within ~1.8 × `fill_fade_m`, so blocks match a whole-region build. On a finer level the fill is solved only within `fine_blend_m` + 3 cells of data needing that level; farther fill pixels take the coarser result and bound the solve (`build.beyond_reach`). **Storage** (ADR-031): each block writes, per level it merged, one GeoTIFF per output to `work/<region>/blocks/<res>m/<layer>/<row>_<col>.tif`: the coarsest level whole, each finer one (already blended) only where its weight is > 0 (NaN elsewhere); a level's cells belong to the block whose core holds their centres (`build.level_core`; along the region edge, partly covering cells too). `gdalbuildvrt` mosaics them per level and output as `levels/<layer>_<res>m.vrt`: `dem_mllw_full` (incl. land), `source_class` (1 CSMP, 2/3/4 BlueTopo modern/chart/old, 5 NOAA BAG; `merge.SOURCE_CLASS`), `cell_m` (native cell size of the source used per water pixel, never finer than the level; ADR-025). No water-only DEM: readers mask with `land.geojson`. **Reading** (`stack.read`): each level warped onto the reader's grid, coarse → fine; a finer level replaces what's below on the pixels it covers completely (GDAL's bilinear and average next to a level's edge would turn slopes into cm steps there); finer levels much finer than the reader's pixels are read decimated by GDAL. The log reports water area per level and in low-confidence fills cut by a block edge (since ADR-034 harmless as long as the fill's reach stays inside the margin).
6. **Mask** — land polygon from the coastline ways (land on the left; islands = closed ways) → `land.geojson`, rasterized per block and level for the class and cell-size outputs, and by readers that need water only (contours) (ADR-011). **Outputs' coast** (ADR-039; `coast.dry_land`, run by every `fishtopo build` after the merge): in the blocks the OSM coast crosses, the stacked DEM's `land.dry_above_m` level is traced on a 2 m grid (contourpy, OSM land counted as dry; pieces and holes < `dry_min_area_m2` dropped; simplified 1 m) and added to the land polygon. That grown polygon gives the relief's water alpha, the contours' mask and `out/<region>/land.geojson` (6-decimal coordinates); the merge and `region_blocks` keep the OSM one (`work/<region>/land.geojson`).
7. **Tiles** — for each zoom, in blocks of 8 × 8 tiles with an 8 px margin (cut off again, so the hillshade has no block seams; memory stays flat as regions grow), the DEM with its levels stacked is read onto the block's Web-Mercator grid (`stack.read`: levels coarser than the pixels bilinear, finer ones averaged), rendered, cut into 256 px tiles and written with the `pmtiles` Python writer (ADR-016):
   - `bathy-relief.pmtiles`: bands from the ramp (slight lightening within each band) × hillshade, one NE light (ADR-017, ADR-023; Horn's gradient in numpy, identical to `gdaldem hillshade`; z-factor grows per zoom out; exaggerated slopes above 20° bend towards 30° so steep ground isn't black, ADR-038; land capped at +2 m so cliffs don't shade the water); alpha from the land polygon rasterized at 4× (anti-aliased coast), times the region polygon's coverage (same way) if there is one. WebP q85. **Per-area max zoom** (ADR-031): data of cell size c gets relief to one zoom past its data's zoom (`tiles.data_zoom` + `relief_zooms_past_data`: 4 m → z16, 2 m → z17, 1 m → z18, at most `relief_hd.zoom`). Every tile is written up to the coarsest data's last zoom (`full_zoom`); past it, a tile only where some of its `cell_m` sample (`tiles.tile_fractions`, read in blocks of 64 × 64 tiles, only over tiles touching the region polygon) reaches that zoom (past the region's `relief_max_zoom`: on ≥ `relief_hd.min_fraction` of it, ADR-025); blocks without such tiles aren't rendered. Areas whose relief ends at a zoom where the z-factor is still raised are shaded there at the max-zoom z-factor (none in the current regions). `relief.json` (`full_zoom`, `max_zoom`) goes into the manifest.
   - `bathy-dem.pmtiles`: one zoom only (`tiles.dem_zoom`, z15), for tap-for-depth (ADR-026); Terrarium RGB, land capped at +2 m, rounded to 1/32 m, lossless WebP.
   - `contours.pmtiles` (ADR-028, ADR-031): per block, on its finest merge level, the core plus the smoothing's reach + 2 px of the DEM (levels stacked, land masked) → σ 4 m smoothing → feet → `gdal_contour -i 10` → lines clipped to the core (after joining, to the region polygon), cached in `blocks/contours/<row>_<col>.json` (keyed by the merge keys under the window and the level); piece ends on edges between blocks of different levels paired with the nearest end of the same depth within 4 coarse cells and moved to their midpoint (`contours.pair_edge_ends`); pieces of a depth joined across block edges → EPSG:4326 (pyproj, as the tiles) → `depth_ft`, `kind` (minor/major/index) with per-kind min zoom → tippecanoe.
8. **Out** — `data/out/<region>/`: the PMTiles (relief, DEM, contours; `manifest.json` lists those present, the relief's `full_zoom` / `max_zoom` and the region `polygon` (clockwise lon/lat ring) or null), `land.geojson`, `manifest.json`, `*.stats.json` (tiles and KB per zoom, MB/km²). Publishing to R2 is not built yet (ADR-014).

## App
- MapLibre GL JS 6 + `pmtiles` protocol; OpenFreeMap positron base map (ADR-013). The worker URL is set explicitly (`setWorkerUrl`); Vite's dependency pre-bundling breaks MapLibre 6's default worker path.
- Layer order, inserted after the base map's `water`: baked relief (ADR-031: one raster source to the manifest's `relief.full_zoom`, then one per partial zoom up to `relief.max_zoom`, all on the same file with minzoom = maxzoom = that zoom, each drawn over the ones below, which show through enlarged where it has no tile; tile zoom follows the screen's pixel density, ADR-033) → contour lines → outside-region mask (base-map water colour; the world minus the manifest's `polygon`, or its bbox) → our land polygon (base-map background colour) → contour labels → base map land use, roads, labels.
- Panel: relief on/off, contours, band legend, "Not for navigation". No relief drawn on the device (ADR-026).
- Tap → depth from the DEM tiles' one zoom (manifest `dem.zoom`) read from the PMTiles directly (`getZxy`, decoded in an OffscreenCanvas); "Land" over the land polygon.
- Flat north-up chart (no tilt/rotation); scale bars in nautical miles and feet; geolocate button.
- Data URL: `?data=<base>` or `VITE_DATA_URL`, default `/data/` (dev middleware). Region: `?region=<name>`, default `pacifica-hmb` (`pedro-point` is the small test region); a region without tiles shows an error message.

## Secrets
R2 access keys in `pipeline/.env` (gitignored), added when publishing starts (ADR-014).
