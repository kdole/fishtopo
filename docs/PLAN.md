# FishTopo — Plan

## Goal
A fast, phone-friendly map of the California coast from Cape Mendocino to Point Sur, including SF Bay, ~20 nm offshore (ADR-020), that works offline on the water, showing:
- **high-resolution shaded-relief bathymetry** (the core value): drop-offs, ledges, reefs, holes and channel edges, all depths on MLLW (the chart datum), with the most detail in 0–100 ft
- depth contours every 10 ft
- later: nav aids from NOAA ENCs, tide and current predictions, waypoints, routes and tracks (GPX in and out)

Static files only (PMTiles), ~$0/month to run. Personal use.

## Non-goals (for now)
- Navigation-grade charting. The app is a fishing and planning aid, labelled "Not for navigation".
- Coverage beyond Cape Mendocino → Point Sur (all of California later, maybe: see ADR-020 for what that would add).
- Accounts, sync, payments.

## Phases & milestones

### Phase 0 — Setup and checking the data ✅ 2026-12-10
- [x] Docs, repo skeleton, `uv` project in `pipeline/`
- [x] Toolchain: GDAL 3.13, tippecanoe 2.79, `pmtiles` CLI (Homebrew)
- [x] Sources for the Phase 1 region checked: CSMP Offshore of Pacifica, BlueTopo, tide-station datums, OSM coastline (data-sources.md)
- [x] Coverage plot: `notebooks/phase0_sources.py`

### Phase 1 — End-to-end prototype: Pedro Point → Mori Point (ADR-009)
How it works: ARCHITECTURE.md.
- [x] `config.yaml` + CLI (`fishtopo build --region pedro-point`); full build from an empty `data/` in ~2 min
- [x] fetch → normalize → datum (ADR-004) → BlueTopo clean-up + merge (ADR-010) → land mask (ADR-011)
- [x] relief (hillshade × depth bands, ADR-012, ADR-017), DEM, 10 ft contours → PMTiles (ADR-016)
- [x] `app/`: MapLibre viewer, base map (ADR-013), toggles, pre-rendered relief (device-drawn relief tried and dropped, ADR-026), contour labels, tap depth, scale bars, "Not for navigation"
- [x] Tests: merge/feathering, fragments, datum, Terrarium, bands (pipeline 9); depth helpers (app 3); headless smoke test
- [x] Size per km² measured (ADR-008, ADR-015)
- [ ] Look on a phone (Krishna): ramp, hillshade strength, contour density (pre-rendered vs device settled: ADR-026)
- [ ] Publish: R2 bucket + `data.fishtopo.com`, Cloudflare Pages, upload step (ADR-014). **Current priority (2026-12-17)**, with `duxbury-pigeonpt` (Duxbury Reef → Pigeon Point) as the first published region.
- **Done when:** on a phone at max zoom around Pedro Point and Linda Mar, reefs and ledges read clearly, no seams show between sources, 10 ft contours agree with the relief, and the whole build runs from scratch with one command. (Desktop screenshots: yes for all four; the phone check is still to do.)

### Phase 2 — Full coverage (Cape Mendocino → Point Sur) and quality
**2a. Scale-up: the pipeline works block by block (ADR-020)** — prove each on `pedro-point` (output unchanged) plus a second small region in another setting
- [x] Per-pixel NAVD88 → MLLW from CO-OPS tide stations, interpolated through water (ADR-030)
- [ ] VDatum grids inside the bays (ADR-004): CAsfbay first (Krishna downloads it in a browser); replaces ADR-030's station field there, above all in the south bay below Redwood City
- [ ] Survey discovery and ranking (ADR-019): survey list from BlueTopo's contributor band; native grids fetched from NCEI (BAG) / Digital Coast (lidar) / CSMP; priority from survey attributes, not source names
- [x] Normalize → merge per block with an overlap margin, mosaicked by VRT; same output as whole-region on `pedro-point` and `pacifica-hmb` (ADR-027)
- [x] Blocks in a process pool (ADR-027 update)
- [x] Per-block caching (skip blocks whose inputs and config haven't changed); per-block contours (ADR-028)
- [x] Region = polygon (or bbox); blocks outside it or all land skipped; outputs, tiles and contours cut to it (ADR-020 update 2026-12-16)
- [ ] Tiles and work-file deletion per block (ADR-016, ADR-020)
- [x] 1 m where NOAA has 1 m multibeam, 2 m elsewhere (ADR-024): 1 m output grid, every block merged at 2 m, a 1 m merge blended in near cells the 2 m grid can't take; `pacifica-hmb` gets the z18 overlay (ADR-029, ADR-025)
- [ ] Land mask from the OSM land-polygons download instead of Overpass (ADR-011)
- [ ] Builds off the laptop's disk: external disk or a cloud runner; work files deleted per block
- [ ] Offline as area packs (ADR-015)

**2b. Grow in stages** — each stage built, looked at on a phone, sizes measured
- [ ] SF Bay + coast, Bodega Head → Pillar Point: adds the USGS SF Bay 1 m DEMs (ADR-007) and the bay's VDatum grids (ADR-004)
- [ ] South to Point Sur (Half Moon Bay, Santa Cruz, Monterey Bay: MBARI and Monterey Canyon data to check)
- [ ] North to Cape Mendocino (Point Reyes, Bodega, Point Arena, Mendocino)

**2c. Quality**
- [ ] USACE NCMP 2014 topobathy lidar and other inshore sources where nothing better exists (data-sources.md §Candidates)
- [ ] Mark low-confidence areas (pre-1990 / interpolated / chart-derived) in the app
- [ ] Tuning: ramp, hillshade exaggeration, contour smoothing per zoom

### Phase 3 — On the water (offline)
- [ ] PWA first: cache app + region PMTiles; GPS position and heading
- [ ] Offline area packs the user picks (ADR-015, ADR-020)
- [ ] Capacitor wrapper (iOS/Android); PMTiles stored on-device
- [ ] Offline base map (ADR-013)

### Phase 4 — Nav aids and protected areas (NOAA ENC S-57, CDFW MPAs)
- [x] California MPAs (CDFW ds582): areas, labels, tap → designation and rules link (ADR-045) — 2026-12-18
- [x] ENC cells → GDAL S57 driver → buoys, lights, beacons, rocks, wrecks/obstructions, kelp → vector PMTiles + own symbols (ADR-046) — 2026-12-18
- [ ] Restricted / caution areas, traffic lanes, cables; seabed type (`SBDARE`) for fishing

### Phase 5 — Tides and currents
- [ ] NOAA CO-OPS tide and current predictions for nearby stations, pre-fetched for offline; tide-adjusted depth readout as a stretch goal

### Phase 6 — Waypoints, routes, tracks
- [ ] Waypoints, track recording, simple routes; local storage; GPX import/export

## Risks
| Risk | Mitigation |
|---|---|
| Better data hidden inside an aggregate product (as with NOAA 2009 inside BlueTopo, ADR-018) | Rank surveys, not products; fetch native data and compare detail before choosing (ADR-019); compare against Navionics where it shows detail we lack |
| Region ~800× Phase 1 (~17,000 km²): memory, disk, build time | Block-wise pipeline, external/cloud build, staged growth (ADR-020) |
| Visible seams between sources (different eras, resolutions) | MLLW first; priority by survey quality, not just source (ADR-010); feathered blend; seam review at max zoom |
| Old lead-line surveys (1929–34, interpolated) look smooth and wrong under hillshade | Lowest priority; flagged in the source raster; shown as low confidence (Phase 2) |
| Inshore strip (kayak water) has only chart-derived or lidar data | BlueTopo fills it at 4 m; native lidar/multibeam in Phase 2 |
| Datum error | Per-pixel MLLW offset over long regions and in bays (ADR-004, ADR-020); datum read from each file's metadata; cross-check where sources overlap (CSMP vs modern BlueTopo: median −8 cm); tests against tide-station datums |
| Tiles too big for phones | WebP, max zoom per source resolution, size budget (ADR-015) |
| Users treat it as a chart | "Not for navigation" in the app, tile metadata, README |
