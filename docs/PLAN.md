# FishTopo — Plan

## Goal
A fast, phone-friendly map of the California coast from Cape Mendocino to Point Sur, including SF Bay, 100+ nm offshore (ADR-020; all of it live since 2026-12-21), that works offline on the water, showing:
- **high-resolution shaded-relief bathymetry** (the core value): drop-offs, ledges, reefs, holes and channel edges, all depths on MLLW (the chart datum), with the most detail in 0–100 ft
- depth contours every 10 ft
- nav aids and hazards from NOAA ENCs, marine protected areas
- marks, measuring, sun times, weather link, live location sharing; a land map good enough to recognise landmarks and find launch beaches
- next: phone apps, offline areas, tracks; later: launch spots, tides and currents

Static files only (PMTiles), ~$0/month to run (plus app-store fees). Free, for Krishna and others (ADR-048).

## Non-goals (for now)
- Navigation-grade charting. The app is a fishing and planning aid, labelled "Not for navigation".
- Coverage beyond Cape Mendocino → Point Sur (all of California later, maybe: see ADR-020 for what that would add).
- Accounts, payments, storing users' data ourselves (sync through the user's own storage: ADR-091, proposed).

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
- [x] Publish: https://fishtopo.com with `duxbury-pigeonpt` (Duxbury Reef → Pigeon Point) as the first region (ADR-042, ADR-043) — 2026-12-17
- **Done when:** on a phone at max zoom around Pedro Point and Linda Mar, reefs and ledges read clearly, no seams show between sources, 10 ft contours agree with the relief, and the whole build runs from scratch with one command. (Desktop screenshots: yes for all four; the phone check is still to do.)

### Phase 2 — Full coverage (Cape Mendocino → Point Sur) and quality
**2a. Scale-up: the pipeline works block by block (ADR-020)** — prove each on `pedro-point` (output unchanged) plus a second small region in another setting
- [x] Per-pixel NAVD88 → MLLW from CO-OPS tide stations, interpolated through water (ADR-030)
- [x] VDatum grids inside SF Bay (ADR-058)
- [ ] Survey discovery and ranking (ADR-019): survey list from BlueTopo's contributor band; native grids fetched from NCEI (BAG) / Digital Coast (lidar) / CSMP; priority from survey attributes, not source names
- [x] Normalize → merge per block with an overlap margin, mosaicked by VRT; same output as whole-region on `pedro-point` and `pacifica-hmb` (ADR-027)
- [x] Blocks in a process pool (ADR-027 update)
- [x] Per-block caching (skip blocks whose inputs and config haven't changed); per-block contours (ADR-028)
- [x] Region = polygon (or bbox); blocks outside it or all land skipped; outputs, tiles and contours cut to it (ADR-020 update 2026-12-16)
- [x] Tile steps in parallel, in a process pool like the merge (ADR-051)
- [x] 1 m where NOAA has 1 m multibeam, 2 m elsewhere (ADR-024): 1 m output grid, every block merged at 2 m, a 1 m merge blended in near cells the 2 m grid can't take; `pacifica-hmb` gets the z18 overlay (ADR-029, ADR-025)
- [ ] Land mask from the OSM land-polygons download instead of Overpass (ADR-011)
- [x] Merge workers re-measured, block size chosen (ADR-051: 8 workers, 3 km)
- [x] A growing region rebuilds only the blocks it adds or touches (ADR-057)
- [ ] Offline as area packs (ADR-015)

**2b. Grow in stages** — each stage built, looked at on a phone, sizes measured
- [x] SF Bay + coast, Bodega Head → Pigeon Point: adds the USGS SF Bay 1 m DEMs (ADR-007) and the bay's VDatum grids (ADR-004)
- [x] South to Point Sur (Half Moon Bay, Santa Cruz, Monterey Bay: MBARI and Monterey Canyon data to check)
- [x] North to Cape Mendocino (Point Reyes, Bodega, Point Arena, Mendocino); full area published 2026-12-21 (ADR-057)

**2c. Quality**
- [x] USACE NCMP 2010 / 2014 topobathy lidar (ADR-053)
- [x] Charted rocks and islets in low-confidence water (ADR-054)
- [ ] Other inshore sources where nothing better exists (data-sources.md §Candidates)
- [x] Mark low-confidence areas (pre-1990 / interpolated / chart-derived) in the app (ADR-073)
- [ ] Known processing problems: Pillar Point Harbor facets, drying strip next to the coast, survey-line streaks in sand, unsurveyed strip against the rocks (KNOWN-ISSUES.md)
- [ ] Seafloor character (rock / sediment, CSMP) as a "where's the reef" layer
- [ ] Tuning: ramp, hillshade exaggeration, contour smoothing per zoom

**2d. Out to 100+ nm** (Krishna, 2026-12-19; ADR-020 update)
- [x] Extent: Cape Mendocino → Point Sur, 100+ nm out, SF Bay to Carquinez Strait, rivers if easy.
- [x] Grid's bbox fixed once for the largest extent: region `norcal` (ADR-057)
- [x] 16 m level for the deep water (ADR-056)
- [ ] Depth colours, contour interval and shading for the slope, canyons and abyssal plain (the ramp ends at 3,000 ft, ADR-035)
- [x] App: one large region (`norcal`, ADR-057)

### Phase 3 — On the water (offline)
- [x] GPS position on the map (geolocate button; to check on real phones)
- [ ] Heading
- [ ] Capacitor apps for iOS and Android beside the web app (ADR-048); PMTiles stored on-device
- [ ] Offline areas: draw a box and see its size, or keep what was looked at (ADR-015)
- [ ] Offline base map (ADR-013)

### Phase 4 — Nav aids and protected areas (NOAA ENC S-57, CDFW MPAs)
- [x] California MPAs (CDFW ds582): areas, labels, tap → designation and rules link (ADR-045) — 2026-12-18
- [x] ENC cells → GDAL S57 driver → buoys, lights, beacons, rocks, wrecks/obstructions, kelp → vector PMTiles + own symbols (ADR-046) — 2026-12-18
- [ ] Restricted / caution areas, traffic lanes, cables; seabed type (`SBDARE`) for fishing

### Phase 5 — Conditions: tides, currents, sun, weather
- [ ] Tides: NOAA CO-OPS predictions for nearby stations, pre-fetched for offline; tide-adjusted depth readout as a stretch goal
- [ ] Currents: CO-OPS current-station predictions; NOAA's SF Bay model (SFBOFS) as a stretch goal
- [x] First light, sunrise, sunset, last light for a spot and date: computed on the device (ADR-049) — 2026-12-19
- [ ] Satellite data, and TunaTemp retired (ADR-108):
  - [x] Water temperature, breaks and the data's age, on the development server — 2026-12-30
  - [x] `sat.fishtopo.com` for TunaTemp's bucket, its CORS rules, our content policy, `VITE_SATELLITE_URL` — 2026-12-30
  - [x] Live, and checked on a phone — 2026-12-30
  - [ ] Chlorophyll, currents, altimetry, buoys, older runs (with a small list of runs, before the first store release)
  - [ ] tunatemp.com redirects to the temperature view
  - [ ] TunaTemp's pipeline in `satellite/`; the old repo archived
- [x] Weather and swell: link that opens windy.com at the spot (ADR-049) — 2026-12-19. Built-in NOAA forecasts only if the link isn't enough

### Phase 6 — Marks, routes, tracks, measuring
- [x] Measure tool: distance (nm, yards when short) and true course along tapped points (ADR-049) — 2026-12-19
- [x] Marks at the tapped spot: name, type, note; stored on the device; GPX export and import (ADR-049) — 2026-12-19
- [x] Live location sharing by link: name, position, speed, course; encrypted (ADR-082) — live 2026-12-23, checked on two phones
- [ ] Live location: watch only (someone on shore), sharing with the phone locked (native apps)
- [x] Mark at the GPS position, at one tap (ADR-092) — 2026-12-28
- [x] One store, ready for tracks; existing marks moved over (ADR-089) — 2026-12-27
- [x] Managing marks and tracks: search, sort, folders, colours, show / hide (ADR-092) — 2026-12-27
- [x] Track recording with the screen on (web): distance, elapsed and moving time, current / average / maximum speed; saved tracks list (ADR-094) — 2026-12-28
- [x] Own position with course line, bar at the bottom with a Record button (ADR-102) — 2026-12-29, to be tried on a phone
- [x] Trim a track's ends (ADR-103) — 2026-12-29
- [x] Reminders to start and stop recording (ADR-105) — 2026-12-29
- [ ] Travel-up map, if the relief still reads well (ADR-102)
- [ ] Track recording with the screen locked (native apps, ADR-088)
- [ ] Simple routes
- [x] GPX for tracks (ADR-092) — 2026-12-27
- [ ] GPX for routes
- [ ] Backup and sync in the user's own storage: phone backup, then Google Drive (ADR-091, proposed)

### Phase 7 — Land: base map and launch spots
- [x] Better land base map, to recognise landmarks from the water and find beaches to launch from: our shaded topo (z16) with a switch to NAIP photos (z18 near the sea), published 2026-12-20 (ADR-050)
- [ ] Make it part of the offline packs (replaces ADR-013's plan if it isn't Protomaps)
- [ ] Launch spots: access points, parking, fees, restrictions; tap → details and directions link. Sources in data-sources.md §Launch spots, only where the licence allows (BASK: ask first; very low priority)

## Order of work
The one list of what comes next; PROGRESS.md only says what is under way.
1. Tracks, marks and the apps, in this order (Phases 3, 6; ADR-088):
   1. Web: one store for marks and tracks (ADR-089); managing both; GPX for tracks (ADR-092) — done 2026-12-27
   2. Web: recording with the screen on (ADR-094); mark at the GPS position — done 2026-12-28
   3. Bare Capacitor shell on Krishna's phone: does GPS keep recording with the screen locked? (ADR-106) — yes, 2026-12-30
   4. Web: satellite data, retiring TunaTemp (Phase 5, ADR-108), before the first store release and the albacore season (≈ July 2027)
   5. Apps: background recording, native storage, store releases (no live updates at first)
2. Launch spots (Phase 7)
3. Other data layers (Krishna's priority, 2026-12-18): ENC areas (restricted / caution, traffic lanes, cables), seabed type (`SBDARE`); CSMP seafloor character as a "where's the reef" layer (Phase 4, 2c)
4. Better inshore data and processing fixes (2a, 2c)
5. Tides and currents; offline packs once layers and extent have settled

Done: measure tool, marks, sun times, windy.com link (2026-12-19); land base map (2026-12-20); the larger extent (2026-12-21).

## Risks
| Risk | Mitigation |
|---|---|
| Better data hidden inside an aggregate product (as with NOAA 2009 inside BlueTopo, ADR-018) | Rank surveys, not products; fetch native data and compare detail before choosing (ADR-019); compare against Navionics where it shows detail we lack |
| Region ~800× Phase 1 (~17,000 km²): memory, disk, build time | Block-wise pipeline, staged growth (ADR-020); builds on the 24 GB / 1 TB laptop, downloads and work files kept (ADR-051) |
| Visible seams between sources (different eras, resolutions) | MLLW first; priority by survey quality, not just source (ADR-010); feathered blend; seam review at max zoom |
| Old lead-line surveys (1929–34, interpolated) look smooth and wrong under hillshade | Lowest priority; flagged in the source raster; shown as low confidence (Phase 2) |
| Inshore strip (kayak water) has only chart-derived or lidar data | BlueTopo fills it at 4 m; native lidar/multibeam in Phase 2 |
| Datum error | Per-pixel MLLW offset over long regions and in bays (ADR-004, ADR-020); datum read from each file's metadata; cross-check where sources overlap (CSMP vs modern BlueTopo: median −8 cm); tests against tide-station datums |
| Tiles too big for phones | WebP, max zoom per source resolution, size budget (ADR-015) |
| Marks and tracks exist only on the phone; a browser can delete a site's storage | GPX export from the first version, backup reminders; native storage in the apps (ADR-089); backup and sync in the user's own storage (ADR-091, proposed) |
| Launch-spot data copied without permission, or out of date | Licence confirmed before publishing; show source and date; ask BASK |
| Users treat it as a chart | "Not for navigation" in the app, tile metadata, README |
