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
│   │   ├── config.py           config + region grid (bbox → snapped grid in the working CRS) + processing blocks
│   │   ├── cache.py            per-block cache keys: code version, config subset, file ids (ADR-028)
│   │   ├── sources/            http.py (download + SHA-256), noaa_bag.py, csmp.py, bluetopo.py, land.py (Overpass coastline)
│   │   ├── build.py            fetch → normalize → datum → merge → mask; BlueTopo clean-up
│   │   ├── datum.py  merge.py  NAVD88 → MLLW (station offset grid through water, ADR-030); priority merge with spline seam bands
│   │   ├── fill.py             harmonic / biharmonic / tension-spline fills (sparse solves)
│   │   ├── render.py           depth bands, hillshade (gdaldem), Terrarium encoding
│   │   ├── tiles.py            per-zoom raster pyramids → PMTiles; tile stats
│   │   └── contours.py         per block: smoothed DEM in ft → gdal_contour → clip; join → tippecanoe → PMTiles
│   ├── data/                   gitignored: raw/<source>/, work/<region>/, out/<region>/
│   ├── notebooks/              phase0_sources.py (coverage plot), preview.py (mosaic a PMTiles zoom), compare_dem.py (diff two merge outputs)
│   └── tests/
├── app/                        Vite + TS + MapLibre GL JS 6
│   ├── src/main.ts             map, layers, panel, tap → depth
│   ├── src/lib/depth.ts        ramp parsing, Terrarium decode, ft formatting (+ tests)
│   ├── scripts/smoke.mjs       headless Chromium check against the dev server (+ screenshots)
│   └── vite.config.ts          dev middleware serving pipeline/data/out at /data/ with Range
└── styles/ramps/depth-ft.txt   depth bands, read by the pipeline and the app
```

## Pipeline (`fishtopo build`)
1. **Fetch** — NOAA survey BAGs from NCEI (each downloaded whole, cropped to the region grid + margin as `data/raw/noaa_bag/<grid>.<region>.tif`, then deleted; re-cropped if the bounds change); CSMP zip; BlueTopo tiles from the newest tile-scheme GeoPackage (SHA-256 checked); OSM coastline for the padded bbox from Overpass. Files already present are skipped.
Steps 2–6 run per processing block (ADR-020, ADR-027): the region grid is cut into `blocks.size_m` squares, each processed with a `blocks.margin_m` overlap (clipped to the region) and cut back to its core (`config.blocks`, `build.merge_block`), in a pool of `blocks.workers` processes (`--workers`; one BLAS/OpenMP thread each). Sources are fetched once per region; Each block reads only the source files within 200 m of its grid; NOAA grids through a padded window; the land polygon is built once. **Cache** (ADR-028): each block's key (grid, merge grids, merge config, source file ids, land inside it, datum offset, code version) is stored in `blocks/keys/<row>_<col>.json` with its stats; blocks whose key matches are skipped (`--force` reruns all), the rest run slowest first (by last time).

2. **Normalize** — each source warped onto the block's merge grid (`work_crs`), metres, NaN nodata. **Merge grids** (ADR-024, ADR-029): the output grid is the region's (`resolution_m`, `grid_offset_m`). In a region with a coarse grid (`coarse_resolution_m`, `pacifica-hmb`), every block runs steps 2–5 on the coarse grid (covering its grid, snapped outward), upsampled to the output grid (elevation bilinear, class/cell nearest); a block with cells the coarse grid can't take (finer, or another lattice: NOAA) within its core + `fine_blend_m` also runs them on the output grid, and that result replaces the coarse one on those pixels, fading into it over `fine_blend_m` (`build.needs_fine`, `merge_grids`, `blend_fine`, `block_outputs`). Without a coarse grid (`pedro-point`) blocks merge on the output grid only.
3. **NOAA BAG surface** (ADR-018) — each grid despiked at native resolution, averaged onto the region grid (copied cell for cell when the grid matches), blended in config order (1 m before 2 m), small holes filled. **BlueTopo clean-up** (ADR-010, ADR-022) — contributor band + RAT → class per pixel (modern / chart / old); fragments < 200 m² absorbed. Modern pixels (minus 2 px next to low-confidence ones) form the merge layer, seams between modern surveys blurred ±10 m from modern pixels only. Chart/old areas only give a σ 20 m smoothed trend.
4. **Datum** — per source `vertical_datum`: NAVD88 → MLLW per pixel (ADR-030): once per region, CO-OPS station datums (`datum.stations`, cached in `raw/coops/`) inside the land polygon's extent are interpolated through water (Dijkstra water-path distance on a `datum.grid_m` grid, modified Shepard weights) into `work/<region>/mllw_offset.tif`, which each block samples on its merge grid; no station inside → the nearest one's value. MLLW sources (NOAA BAGs) unchanged.
5. **Merge** — NOAA BAG over CSMP over BlueTopo modern (`priority` in config; NOAA and CSMP edges trimmed 4 m); each layer unchanged up to its edge; within 60 m outside it, the lower surface is shifted by a tension-spline correction that matches the actual difference at the edge (ADR-021, ADR-022; solvers in `fill.py`). Then low-confidence areas are filled: trend + tension-spline correction tied to the merged surface around them (`build.fill_low_confidence`). Each block writes one GeoTIFF per output to `work/<region>/blocks/<layer>/<row>_<col>.tif`; `gdalbuildvrt` mosaics them as `dem_mllw_full.vrt` (incl. land), `dem_mllw.vrt` (water only), `source_class.vrt` (1 CSMP, 2/3/4 BlueTopo modern/chart/old, 5 NOAA BAG; `merge.SOURCE_CLASS`), `cell_m.vrt` (native cell size of the source used per water pixel, never finer than the region grid; ADR-025). The log reports water pixels in low-confidence fills cut by a block edge (a sign the margin may be too small, ADR-027).
6. **Mask** — land polygon from the coastline ways (land on the left; islands = closed ways) → `land.geojson`, rasterized per block on the output grid for the water-only DEM (ADR-011).
7. **Tiles** — for each zoom, in blocks of 8 × 8 tiles with an 8 px margin (cut off again, so the hillshade has no block seams; memory stays flat as regions grow), the DEM is warped (average; bilinear past the data's zoom) onto the block's Web-Mercator grid, rendered, cut into 256 px tiles and written with the `pmtiles` Python writer (ADR-016):
   - `bathy-relief.pmtiles`: bands from the ramp (slight lightening within each band) × `gdaldem hillshade`, one NE light (ADR-017, ADR-023; z-factor grows per zoom out; one extra zoom past the data; land capped at +2 m so cliffs don't shade the water); alpha from the land polygon rasterized at 4× (anti-aliased coast). WebP q85.
   - `bathy-relief-hd.pmtiles` (ADR-025): the same relief one zoom further (`tiles.relief_hd`, z18), only for tiles where `cell_m.tif` is ≤ 1 m over ≥ 5 % of the area; blocks without such tiles aren't rendered. Not written when there are none.
   - `bathy-dem.pmtiles`: one zoom only (`tiles.dem_zoom`, z15), for tap-for-depth (ADR-026); Terrarium RGB, land capped at +2 m, rounded to 1/32 m, lossless WebP.
   - `contours.pmtiles` (ADR-028): per block, the core plus the smoothing's reach + 2 px of the water DEM → σ 4 m smoothing → feet → `gdal_contour -i 10` → lines clipped to the core, cached in `blocks/contours/<row>_<col>.json` (keyed by the merge keys under the window); pieces of a depth joined across block edges → EPSG:4326 (pyproj, as the tiles) → `depth_ft`, `kind` (minor/major/index) with per-kind min zoom → tippecanoe.
8. **Out** — `data/out/<region>/`: the PMTiles (relief, relief-hd if any, DEM, contours; `manifest.json` lists those present), `land.geojson`, `manifest.json`, `*.stats.json` (tiles and KB per zoom, MB/km²). Publishing to R2 is not built yet (ADR-014).

## App
- MapLibre GL JS 6 + `pmtiles` protocol; OpenFreeMap positron base map (ADR-013). The worker URL is set explicitly (`setWorkerUrl`); Vite's dependency pre-bundling breaks MapLibre 6's default worker path.
- Layer order, inserted after the base map's `water`: baked relief (raster, with the z18 `relief-hd` raster over it where the manifest lists one; it shows from map zoom 17.5 and the z17 relief shows through where it has no tile) → contour lines → outside-region mask (base-map water colour) → our land polygon (base-map background colour) → contour labels → base map land use, roads, labels.
- Panel: relief on/off, contours, band legend, "Not for navigation". No relief drawn on the device (ADR-026).
- Tap → depth from the DEM tiles' one zoom (manifest `dem.zoom`) read from the PMTiles directly (`getZxy`, decoded in an OffscreenCanvas); "Land" over the land polygon.
- Flat north-up chart (no tilt/rotation); scale bars in nautical miles and feet; geolocate button.
- Data URL: `?data=<base>` or `VITE_DATA_URL`, default `/data/` (dev middleware). Region: `?region=<name>`, default `pacifica-hmb` (`pedro-point` is the small test region); a region without tiles shows an error message.

## Secrets
R2 access keys in `pipeline/.env` (gitignored), added when publishing starts (ADR-014).
