# Architecture: the pipeline (`fishtopo build`)

Part of [ARCHITECTURE.md](../ARCHITECTURE.md). As built; the numbers are in `pipeline/config.yaml`, the reasons in the ADRs. What each module does: the docstring at its top.

## 1. Fetch

- NOAA survey BAGs from NCEI (each downloaded whole, cropped to the region grid + margin as `data/raw/noaa_bag/<grid>.<region>.tif`, then deleted; re-cropped if the bounds change); CSMP zip (a grid with `georef` in config is read through `<tif>.georef.vrt` carrying the corrected CRS and corner, ADR-036; one with `upsampled` is split once into its true-resolution part and a smoothed coarse part on the 4 m lattice, `<stem>.split-<hash>.{native,coarse}.tif`, stacked finest first with per-pixel cell sizes, ADR-037); BlueTopo tiles from the tile-scheme GeoPackage named in config (ADR-093; SHA-256 checked); OSM coastline for the padded bbox from Overpass.
- Files already present are skipped.
- Also, where a region's config lists them: CSUMB's own grids (ADR-064), USACE coastal lidar (ADR-053), USGS's SF Bay models (ADR-058), GMRT for deep water (ADR-060), single survey grids of CSUMB and USGS (`sources/csumb.py`) and NOAA's 2009–2011 merged grid, below BlueTopo's modern surveys (ADR-090). A grid known to be wrong in one place is corrected or cut there by `adjust` polygons in config.

## Blocks, region extent and cache (steps 2–6)

- Steps 2–6 run per processing block (ADR-020, ADR-027): the region grid is cut into `blocks.size_m` squares, each processed with a `blocks.margin_m` overlap (clipped to the region) and cut back to its core (`config.blocks`, `build.merge_block`), in a pool of `blocks.workers` processes (`--workers`; one BLAS/OpenMP thread each).
- **Region extent** (ADR-020): a region is a bbox or a lon/lat `polygon` (grid over its bounding box); only blocks whose core, padded by `blocks.skip_pad_m`, holds sea inside the region and outside the land polygon build (`build.region_blocks`; others get no files, no contours, and read as NaN).
- With a polygon, a block's outputs are cut to the polygon grown by 4 cells of the coarsest level (`build.stored_area`: each level is cut on its own cells, and `stack.read` falls back to the level below next to a cut, so an exact cut changed values inside the polygon); the relief alpha, the contours and the app's outside mask cut at the polygon itself, and tiles that don't touch it aren't rendered.
- Sources are fetched once per region; each block reads only the source files within 200 m of its grid; NOAA grids through a padded window; the land polygon is built once.
- **Cache** (ADR-028): each block's key (grid, merge grids, merge config, source file ids, land inside it, region polygon inside it, datum offset, code version) is stored in `blocks/keys/<row>_<col>.json` with its stats; blocks whose key matches are skipped (`--force` reruns all), the rest run slowest first (by last time).

## 2. Normalize

- Each source warped onto the block's merge grid (`work_crs`), metres, NaN nodata.
- **Levels** (ADR-024, ADR-029, ADR-031): a region's grid is its finest level (`resolution_m`, `grid_offset_m`); `coarse_levels` adds coarser ones, each a cell size on a fixed lattice (`pacifica-hmb`: 1 m at x.5, 2 m on even metres as CSMP, 4 m at 4k + 2 as BlueTopo).
- Each source's cells *need* the coarsest level that takes them as they are (`config.need_level`: a coarser cell, or the same size on the same lattice; NOAA's 2 m cells on odd metres need 1 m).
- A block runs steps 2–5 on every level from the coarsest down to the finest that some file's data within its core + `fine_blend_m` needs (`build.finest_need`, `merge_grids`; levels other than the region's cover the block grid, snapped outward), coarse first.
- Each finer level's result is used unchanged where its dominant data needs that level or a finer one, fading into the coarser result (bilinear onto its grid) over `fine_blend_m` outside those pixels (`blend_fine`, `block_outputs`).
- A region with one level (`pedro-point`) merges on its grid only.

## 3. NOAA BAG surface (ADR-018) and BlueTopo clean-up (ADR-010, ADR-022)

- Each grid despiked at native resolution, averaged onto the region grid (copied cell for cell when the grid matches), blended in config order (1 m before 2 m), small holes filled.
- **BlueTopo clean-up** (ADR-010, ADR-022) — contributor band + RAT → class per pixel (modern / chart / old); fragments < 200 m² absorbed.
- Topo-only lidar (`topo_only`, ADR-041) below +2 m is its sea surface: low-confidence, and in the trend replaced by a harmonic interpolation of the BlueTopo around it (land capped at +2 m); levelling leaves it out.
- Modern pixels (minus 2 px next to low-confidence ones) form the merge layer, seams between modern surveys blurred ±10 m from modern pixels only.
- Chart/old areas only give a trend (ADR-040): each survey shifted by its levelling offset (`level.survey_offsets`, solved once per build over the region's `final_polygon` if it has one (ADR-057), else the region from slope-corrected boundary steps, modern surveys fixed; `work/<region>/survey_offsets.json`) and smoothed at σ = 0.2 × its RAT horizontal uncertainty (20–100 m), fading to the widest σ within 150 m of a boundary between low-confidence surveys; computed on BlueTopo's lattice over the block grid + `trend_pad_m`, so blocks match a whole-region build.

## 4. Datum

- Per source `vertical_datum`: NAVD88 → MLLW per pixel (ADR-030): once per region, CO-OPS station datums (`datum.stations`, cached in `raw/coops/`) inside the land polygon's extent are interpolated through water (Dijkstra water-path distance on a `datum.grid_m` grid, modified Shepard weights) into `work/<region>/mllw_offset.tif`, which each block samples on its merge grid (`datum_grid_m` overrides the grid per region); no station inside → the nearest one's value.
- Inside the SF Bay VDatum package its field is used, plus the stations' mean difference, fading into the stations' field over `datum.vdatum.fade_m` (ADR-058).
- MLLW sources (NOAA BAGs) unchanged.

## 5. Merge

- NOAA BAG over CSMP over USACE lidar (ADR-053) over BlueTopo modern; low-confidence fills last, built on the coarser level's result with land reaching 30 m (ADR-052), then raised at charted rocks and islets (ADR-054) (`priority` in config; NOAA and CSMP edges trimmed 4 m; BlueTopo's smeared edge cells and small leftovers beside a new source dropped by `tidy_bluetopo`, ADR-090); each layer unchanged up to its edge; within 60 m outside it, the lower surface is shifted by a tension-spline correction that matches the actual difference at the edge (ADR-021, ADR-022; solvers in `fill.py`).
- Then low-confidence areas are filled (ADR-034; `build.fill_low_confidence`): trend + a correction (merged surface − trend around the gap, known values above `fill_land_cap_m` taken as the cap, ADR-032) that fades to 0 within `fill_fade_m`: the known differences extended by a normalized Gaussian × smoothstep taper, joined to the exact edge by a tension-spline solve in a 6 px band.
- Each pixel depends only on data within ~1.8 × `fill_fade_m`, so blocks match a whole-region build.
- On a finer level the fill is solved only within `fine_blend_m` + 3 cells of data needing that level; farther fill pixels take the coarser result and bound the solve (`build.beyond_reach`).
- **Storage** (ADR-031): each block writes, per level it merged, one GeoTIFF per output to `work/<region>/blocks/<res>m/<layer>/<row>_<col>.tif`: the coarsest level whole, each finer one (already blended) only where its weight is > 0 (NaN elsewhere); a level's cells belong to the block whose core holds their centres (`build.level_core`; along the region edge, partly covering cells too).
- `gdalbuildvrt` mosaics them per level and output as `levels/<layer>_<res>m.vrt`: `dem_mllw_full` (incl. land), `source_class` (1 CSMP, 2/3/4 BlueTopo modern/chart/old, 5 NOAA BAG; `merge.SOURCE_CLASS`), `cell_m` (native cell size of the source used per water pixel, never finer than the level; ADR-025).
- No water-only DEM: readers mask with `land.geojson`.
- **Reading** (`stack.read`): each level warped onto the reader's grid, coarse → fine; a finer level replaces what's below on the pixels it covers completely (GDAL's bilinear and average next to a level's edge would turn slopes into cm steps there); finer levels much finer than the reader's pixels are read decimated by GDAL.
- The log reports water area per level and in low-confidence fills cut by a block edge (since ADR-034 harmless as long as the fill's reach stays inside the margin).

## 6. Mask

- Land polygon from the coastline ways (land on the left; islands = closed ways) → `land.geojson`, rasterized per block and level for the class and cell-size outputs, and by readers that need water only (contours) (ADR-011).
- **Outputs' coast** (ADR-039; `coast.dry_land`, run by every `fishtopo build` after the merge): in the blocks the OSM coast crosses, the stacked DEM's `land.dry_above_m` level is traced on a 2 m grid (contourpy, OSM land counted as dry; pieces and holes < `dry_min_area_m2` dropped; simplified 1 m) and added to the land polygon.
- That grown polygon gives the relief's water alpha, the contours' mask and `out/<region>/land.geojson` (6-decimal coordinates); the merge and `region_blocks` keep the OSM one (`work/<region>/land.geojson`).

## 7. Tiles

- For each zoom, in blocks of 8 × 8 tiles with an 8 px margin (cut off again, so the hillshade has no block seams; memory stays flat as regions grow), the DEM with its levels stacked is read onto the block's Web-Mercator grid (`stack.read`: levels coarser than the pixels bilinear, finer ones averaged), rendered, cut into 256 px tiles and written with the `pmtiles` Python writer (ADR-016):

### `bathy-relief.pmtiles`

- Bands from the ramp (slight lightening within each band) × hillshade, one NE light (ADR-017, ADR-023; Horn's gradient in numpy, identical to `gdaldem hillshade`; z-factor grows per zoom out; exaggerated slopes above 20° bend towards 30° so steep ground isn't black, ADR-038; land capped at +2 m so cliffs don't shade the water); alpha from the land polygon rasterized at 4× (anti-aliased coast), times the region polygon's coverage (same way) if there is one.
- WebP q85.
- **Per-area max zoom** (ADR-031): data of cell size c gets relief to one zoom past its data's zoom (`tiles.data_zoom` + `relief_zooms_past_data`: 4 m → z16, 2 m → z17, 1 m → z18, at most `relief_hd.zoom`).
- Every tile is written up to the coarsest data's last zoom (`full_zoom`); past it, a tile only where some of its `cell_m` sample (`tiles.tile_fractions`, read in blocks of 64 × 64 tiles, only over tiles touching the region polygon) reaches that zoom (past the region's `relief_max_zoom`: on ≥ `relief_hd.min_fraction` of it, ADR-025); blocks without such tiles aren't rendered.
- Areas whose relief ends at a zoom where the z-factor is still raised are shaded there at the max-zoom z-factor (none in the current regions).
- `relief.json` (`full_zoom`, `max_zoom`) goes into the manifest.

### `bathy-dem.pmtiles`

- One zoom only (`tiles.dem_zoom`, z15), for tap-for-depth (ADR-026); Terrarium RGB, land capped at +2 m, rounded to 1/32 m, lossless WebP.

### `contours.pmtiles` (ADR-028, ADR-031)

- Per block, on its finest merge level, the core plus the smoothing's reach + 2 px of the DEM (levels stacked, land masked) → σ 4 m smoothing → feet → `gdal_contour -i 10` → lines clipped to the core (after joining, to the region polygon), cached in `blocks/contours/<row>_<col>.json` (keyed by the merge keys under the window and the level); piece ends on edges between blocks of different levels paired with the nearest end of the same depth within 4 coarse cells and moved to their midpoint (`contours.pair_edge_ends`); pieces of a depth joined across block edges → EPSG:4326 (pyproj, as the tiles) → `depth_ft`, `kind` (minor/major/index) with per-kind min zoom → tippecanoe.

## 8. MPAs (ADR-045; `mpa.py`, step `mpa`, needs only the region outline)

- CDFW ds582 statewide from its feature service, cached as `raw/cdfw_mpa/ds582_<dataLastEditDate>.geojson` (the date is checked every run; offline: newest copy) → each area cut to the region polygon (or bbox), 6-decimal coordinates, followed by a Point feature (properties `name`, `label`, `type`, `ccr`, `study_region`; the area also has `allowed`, `other`, `rules_checked` from `mpa_rules.json`, ADR-055) at the pole of inaccessibility of its largest piece → `out/<region>/mpa.geojson`.
- Run alone (`--steps mpa`) it adds `layers.mpa` and the attribution to the existing manifest; a full build writes them itself.

## 9. Nav aids (ADR-046; `navaids.py`, `sources/noaa_enc.py`, step `navaids`, needs only the region outline)

- NOAA's ENC catalogue (`raw/noaa_enc/ENCProdCat.xml`, refetched after `catalog_max_age_h`) → active cells of band ≥ `min_band` whose coverage panels meet the region → zips `raw/noaa_enc/<cell>_e<edition>u<update>.zip` (older versions deleted) → per cell one `ogrinfo -json -features` on `/vsizip/…/<cell>.000` (updates applied) → rocks, obstructions, wrecks, kelp, buoys, beacons, lights, fog signals, landmarks / buildings, `M_COVR` → per band its CATCOV-1 coverage minus finer bands'; points kept from the band best where they lie, lines and areas cut to it; cut to the region → decoded display properties (`kind`, `sym`, `desc`, `name`, `elev_m` = −VALSOU, `light`, `fog`, `color`, `color2`, `year`, `band`) → lights and fog signals within 5 m of a buoy or beacon merged into it, other lights named after a landmark within 10 m, structures dropped → `work/<region>/navaids.geojson` → tippecanoe (`-r1`, z`min_zoom`–`max_zoom`, layer `navaids`) → `out/<region>/navaids.pmtiles`.
- Alone (`--steps navaids`) it adds `layers.navaids` and the attribution to the manifest.

## 10. Low confidence (ADR-073; `confidence.py`, step `confidence`, needs the merge)

- Source classes 3 / 4 → polygons, `kind` `all` (note on tap) or `shallow` (hatched, to `confidence.hatch_ft`) → tippecanoe → `out/<region>/confidence.pmtiles`.
- Alone (`--steps confidence`) it adds itself to the manifest.

## 11. Out

- `data/out/<region>/`: the PMTiles (relief, DEM, contours, low confidence, nav aids; `manifest.json` lists those present, the relief's `full_zoom` / `max_zoom` and the region `polygon` (clockwise lon/lat ring) or null), `land.geojson`, `mpa.geojson` (if built), `manifest.json` (attribution: MPA and ENC sources if present, then the bathymetry's, ending "Not for navigation."), `*.stats.json` (tiles and KB per zoom, MB/km²).
