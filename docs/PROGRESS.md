# Progress

_Last updated: 2026-12-13 (ADR-026: no device-drawn relief; DEM tiles one zoom)_

## Done
- 2026-12-10 — Project set up, modelled on tunatemp: CLAUDE.md ("where things live" table, so each fact has one home), README, .gitignore, docs/. `git init` (no commits yet).
- 2026-12-10 — First round of questions answered by Krishna → ADR-004/005 updates, ADR-008, ADR-009…015.
- 2026-12-10 — Phase 0 (data-sources.md): CSMP Offshore of Pacifica (2 m, NAVD88, public domain with credit); BlueTopo (4 m, NAVD88, CC0, contributor band → ADR-010); tide-station datums (MLLW 1–2 cm above NAVD88 here); OSM coastline via Overpass. CSMP vs modern BlueTopo: median −8 cm. Coverage plot `notebooks/phase0_sources.py`.
- 2026-12-10 — Phase 1 prototype, region `pedro-point` (Pedro Point → Mori Point, 21 km²):
  - Pipeline `fishtopo build`: one command from an empty `data/` → 3 PMTiles + land + manifest in ~2 min. Merge: CSMP 85 %, BlueTopo modern 7 %, chart 6 %, old 2 % of the water; depths to −28 m (−93 ft) MLLW.
  - Rendering problems found in z16 previews (facets, seam lines, round bumps, cliff shading, edge lines) and fixed → ADR-010 update, ADR-016.
  - App: MapLibre 6 + PMTiles; pre-rendered vs drawn-on-device relief toggle; contours with ft labels; tap → depth (e.g. "30 ft (MLLW)" west of Linda Mar); headless smoke test passes.
  - Tile sizes and full-region estimate → ADR-008, ADR-015 updates.
  - Tests: pipeline 9, app 3; ruff + tsc clean.
- 2026-12-10 — `brew install gdal` broke Homebrew `node` (gotcha in CLAUDE.md); fixed with `brew upgrade node` (24.5 → 26.15). tunatemp's `npm test`/build should be re-run once on Node 26.

## In progress
- 2026-12-11 — Krishna's phone look: "great start"; less fine detail than Navionics (which covers nothing we don't). Cause was our rendering, not the data (comparison against the raw CSMP hillshade). Fixed → ADR-017: single NW light, stronger shading, relief to z17. Relief 0.15 → 1.04 MB for the region, which puts the full-region estimate just over budget (ADR-015 update). Tests: pipeline 10, app 3; smoke passes at z16 and z17.
- Waiting for Krishna's second phone look at the sharper relief.
- 2026-12-13 — Krishna: Navionics shows more soft-bottom texture than our map, and its sand features sit elsewhere, so it uses a different survey (CSUMB's files are the same survey as CSMP). Best guess: NOAA H12113/H12110 (2009 multibeam). Downloaded the native BAGs (cropped to the region in `data/raw/noaa_bag/`) and compared them with CSMP (data-sources.md). They cover 61 % of the region's water (none south of Pedro Point), carry ~4× CSMP's fine-scale relief (real bedform texture, not survey lines), and reach further onto the Pedro Point reef than CSMP. This corrects the 2026-12-11 conclusion that only our rendering held back detail. Comparison figures (temporary): scratchpad `cmp/overview.png`, `cmp/crop_*.png`. Our merged DEM matches raw CSMP, so if CSUMB's files look sharper, either they are finer than 2 m or the cause is tiling/rendering: still to check.
- 2026-12-13 — Krishna: NOAA first. New source `noaa_bag` (download → crop → delete; despike; average to 2 m; blend 1 m over 2 m), per-source vertical datum, class code 5 → ADR-018. Rebuilt from scratch in 3 min: NOAA 56 %, CSMP 30 %, BlueTopo 14 % of the water. z16 previews: sand texture and 2009 sand edges show, no visible NOAA/CSMP seam; the faceted strip against the rocks at Pedro Point remains (no survey there). Relief 1.04 → 1.84 MB (ADR-015 update). Tests: pipeline 15 (5 new); ruff clean. App smoke test not re-run.
- 2026-12-13 — Postmortem on choosing CSMP over the 2009 survey → ADR-019 (rank surveys, not products; check native data first). Krishna set the target to Cape Mendocino → Point Sur → ADR-020 (block-wise pipeline, region polygons, per-pixel MLLW, OSM land polygons, area packs) with updates to ADR-004/011/015/016; PLAN Phase 2 split into 2a scale-up, 2b staged growth, 2c quality; README, CLAUDE.md, data-sources candidates updated. Docs only; no code changed.
- 2026-12-13 — Krishna's phone look at the NOAA build: detail good, but NW/SE rock ridges near shore in the cove north of Pedro Point (visible in CSUMB's Block 03 images, moved to `data/raw/csumb/`; `sample_data/` gitignored) were blank. They are in the CSMP grid; the merge diluted every survey's outer 60 m with smoothed chart fill (kept 43–55 % of the detail within 40 m of the edge). Fixed → ADR-021: layers unchanged up to their edge, the lower layer shifted by the extended difference outside it (a first try extending the surface itself left cracks along every edge; new slope test). Ridges show at z17; detail kept 1.00 from 10 m in. CSUMB files are rendered images (hillshade / colour), same survey as CSMP. Tests: pipeline 17; ruff clean.
- 2026-12-13 — Krishna's phone look: seams at many survey boundaries (intermittent black pixels), the fill north of Pedro Point as a large polygon, an artefact along the north end of Linda Mar beach. Causes: edge mismatch of the smoothed correction (and slope-biased extension of the lower layer); a 2 m-too-shallow 1929 sliver between the multibeam and the lidar, left untouched by the old ramp and smeared into modern pixels by BlueTopo's seam blur and resampling; the 1929/chart TIN triangle not tied to the surveys. Fixed → ADR-022: `fill.py` (harmonic / biharmonic / tension-spline solves); spline seam bands matching value and slope; BlueTopo low-confidence areas filled after the merge as trend + spline correction. Tension 0.01/m² chosen by comparing 0 / 0.01 / 0.04 / 0.16. z17 checks: seams only a texture change, beach sliver gone, cove smooth. Left: soft ridge where the 2006 and 2014 beach profiles cross; a small dark spot at the land tip in the cove. Tests: pipeline 21; ruff clean.
- 2026-12-13 — Krishna: "all issues are resolved". Build sped up 121 s → 39 s with identical depth grids and source map (bit-for-bit): relief WebP method 6 → 4 (z17 encode 24 → 1.8 s, tiles +2.4 %, same PSNR; ADR-015 update); `absorb_fragments` dilates each fragment's bounding box instead of the whole region (18 → <1 s); NOAA despike filters only the data's bounding box. Remaining time: relief rendering ~20 s (warp, bands, hillshade, land alpha per zoom), normalize ~10 s, merge + fill ~7 s.
- 2026-12-13 — Krishna: extend to 3 nm south of Pillar Point Harbor, light from the NE, better colours than a rainbow → ADR-023. New region `pacifica-hmb` (199 km² box, 83 km² water) with CSMP Offshore of Half Moon Bay; no modern NOAA survey south of Pedro Point. Tile rendering in 8 × 8-tile blocks (peak 1.4 GB; new test `test_tiles.py`). Ramp candidate E chosen from a side-by-side preview. App: `?region=` (default `pacifica-hmb`), error message when a region isn't built. Water by class: CSMP 80 %, NOAA 10 %, BlueTopo modern 2 %, low-confidence 8 %. Smoke test passes. Tests: pipeline 22; app 3; typecheck clean.
- 2026-12-13 — Krishna: reef relief still a little smoother than Navionics (screenshot of the patch reef NE of Pedro Point, −122.5187, 37.6058). Cause: the 2 m grid averaged NOAA's 1 m data, and our grid was half a cell off NOAA's, which blurred it 2×2 even at 1 m. → ADR-024: `pedro-point` on a 1 m grid with pixel edges at x.5 m (`grid_offset_m`). The merged DEM keeps 95 % of the raw fine relief (was ~50 %); crisper rock and sand at z16–17, no new seams. Build 39 → 117 s, relief 1.82 → 2.51 MB. `pacifica-hmb` still at 2 m. Tests: pipeline 23 (new `test_config.py`); ruff clean; smoke passes on `?region=pedro-point`.
- 2026-12-13 — Krishna, after a z17 / z18 comparison (`pipeline/data/scratch/z17-vs-z18-reef.png`): "big difference" → ADR-025: `cell_m.tif` (native cell size per pixel) from the merge; `bathy-relief-hd.pmtiles` with z18 only where ≥ 5 % of a tile has 1 m cells (486 of 1,008 tiles, 4.9 MB for `pedro-point`); app draws it over the z17 relief; offline packs include it by default. Checked in the app at z18 with and without the overlay. Tests: pipeline 25; app 3; typecheck clean; smoke passes on `pedro-point` (z18) and `pacifica-hmb`.
- 2026-12-13 — Krishna: device-drawn relief "looks like garbage"; drop it → ADR-026. App: panel option, `color-relief` / `hillshade` layers and the `raster-dem` source removed; smoke `--device` removed. DEM tiles now one zoom (`tiles.dem_zoom` 15) for tap-for-depth: 99 % of taps within 0.7 ft of z16 (whole-foot readout; on rough rock a tap can read 1 ft off the 1 m cell). Also fixed: DEM tiles were written as PNG though config and ADR-008 said lossless WebP (`dem_format` was ignored). DEM `pedro-point` 1.72 → 0.26 MB, `pacifica-hmb` 13 → 2.1 MB. Manifest `dem.max_zoom` → `dem.zoom`. Tests: pipeline 25, app 3; typecheck clean; smoke passes on both regions.

## Next
0. Krishna approved the 1 m `pedro-point` look ("beautiful"): 1 m where NOAA has 1 m data is now planned for `pacifica-hmb` via per-block grids in Phase 2a (PLAN 2a, ADR-024).
1. Krishna's phone look at `pacifica-hmb` (new colours, NE light, Pillar Point / Half Moon Bay): ramp / shading / contours → tune `config.yaml` `derive.hillshade` (z-factor, strength) and `styles/ramps/depth-ft.txt`.
2. First commit; create the public GitHub repo `fishtopo` (ADR-014).
3. Publish step: R2 bucket `fishtopo-data` + `data.fishtopo.com` + CORS; `fishtopo publish`; Cloudflare Pages for `app/`.
4. Phase 2a (PLAN): per-pixel MLLW offset first, then survey discovery (ADR-019), block-wise pipeline (ADR-020). VDatum packages for the region's bays (Krishna, by hand in a browser).

## Open questions
- Build machine for Phase 2: external disk on the laptop, or a cloud runner (ADR-020)?
- Offshore limit: ~20 nm everywhere, or to a depth (e.g. 200 m) where that's closer?
- Shading strength: survey-line streaks in open sand are now visible. Acceptable, or soften?
- z17 relief pushes the full-region offline download to ~520 MB: keep it offline, make it online only, or lower its quality (ADR-015)?
- Depth bands (ADR-012): distinct enough?
- Low-confidence areas (chart-derived / 1929 surveys, ~8 % of the water here, mostly inshore around Pedro Point): show them differently (hatching or a note on tap)?
- Half Moon Bay inshore (< ~10 m) is a smooth 1930s fill (ADR-023): worth adding the native 2014 USACE / 2016 NOAA topobathy lidar next, before Phase 2a?
- Contour line colour: now neutral grey to suit the spectral ramp; check it reads on red/orange shallows.

## Setup checklist
- [x] fishtopo.com on Cloudflare (Krishna)
- [x] Toolchain: GDAL 3.13.3, tippecanoe 2.79.0, pmtiles 1.31.2 (Homebrew); Node 26.15, uv 0.13
- [ ] GitHub repo `fishtopo` (public), first commit
- [ ] R2 bucket `fishtopo-data` + `data.fishtopo.com` + CORS (GET/HEAD, Range; expose Content-Range, ETag) (ADR-014)
- [ ] Cloudflare Pages project for `app/`

## Credentials expiry log
| Credential | Expires |
|---|---|
| GitHub fine-grained PAT `fishtopo-push` (kdole/fishtopo: Contents RW; stored in macOS Keychain) | 2027-12-13 |
