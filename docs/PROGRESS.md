# Progress

_Last updated: 2026-12-13 (ADR-022 accepted after phone look; build 121 s → 39 s)_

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

## Next
1. Krishna's phone look at ramp / shading / contours → tune `config.yaml` `derive.hillshade` (z-factor, strength) and `styles/ramps/depth-ft.txt`; pick pre-rendered vs device (ADR-008).
2. First commit; create the public GitHub repo `fishtopo` (ADR-014).
3. Publish step: R2 bucket `fishtopo-data` + `data.fishtopo.com` + CORS; `fishtopo publish`; Cloudflare Pages for `app/`.
4. Phase 2a (PLAN): per-pixel MLLW offset first, then survey discovery (ADR-019), block-wise pipeline (ADR-020). VDatum packages for the region's bays (Krishna, by hand in a browser).

## Open questions
- Build machine for Phase 2: external disk on the laptop, or a cloud runner (ADR-020)?
- Offshore limit: ~20 nm everywhere, or to a depth (e.g. 200 m) where that's closer?
- Region grid at 1 m where NOAA has 1 m data? Keeps the rest of the detail, ~4× tile size (ADR-018).
- Pre-rendered or drawn-on-device relief as the default (ADR-008)? Pre-rendered is now clearly sharper (ADR-017).
- Shading strength: survey-line streaks in open sand are now visible. Acceptable, or soften?
- z17 relief pushes the full-region offline download to ~520 MB: keep it offline, make it online only, or lower its quality (ADR-015)?
- Depth bands (ADR-012): distinct enough? The device mode shows them more crisply than the pre-rendered one.
- Low-confidence areas (chart-derived / 1929 surveys, ~8 % of the water here, mostly inshore around Pedro Point): show them differently (hatching or a note on tap)?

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
