# Progress

_Last updated: 2026-12-22. The dated log up to this day is in [archive/progress-2026-12.md](archive/progress-2026-12.md)._

## Where things stand
- **Live:** https://fishtopo.com (Worker, deployed on push to main, ADR-043) reading region `norcal` from https://data.fishtopo.com (R2, ADR-042): the **full planned area** (ADR-020, ADR-057): Cape Mendocino → Point Sur, 100+ nm out, SF Bay to the Benicia bridge, topo and photos 10 miles inland; published 2026-12-22 with the relief fixes of ADR-067 and ADR-068, ~4.5 GB. The old region `duxbury-pigeonpt` (552 MB) and unused photo files are still on R2: delete them later (ask Krishna).
- **Rebuild without the boat-heave filter** (ADR-069): first try (13:18) stopped after 4 min on a network timeout while downloading, before the merge; restarted 2026-12-22 13:23 with `pipeline/data/scratch/relief-fix/run4.sh`, which tries again after network errors; ~2–3 h. The live build still has the filter. It runs on its own, not tied to a Claude session; log `pipeline/data/scratch/relief-fix/relief-fix4.log`, whose last line is `BUILD EXIT 0` when it worked. **Until then don't edit `pipeline/src` or `config.yaml`, or start another build.** When done, check: `BUILD EXIT 0`; tiles against `data/out/norcal-relief-fix3` (the live build; expected to change around Monterey and Point Lobos, **and where NOAA has just updated BlueTopo**: 152 new tiles by 13:25, still downloading; dated 2026-12-18: 37.2–38.4° N, 123.6–122.4° W, off San Gregorio to north of Point Reyes, out past the Farallones; dated 2026-09-28/29: mostly 38.4–39.6° N, 124.1–123.1° W, off Sonoma and Mendocino; list them with `data/scratch/relief-fix/newtiles.py`): look there for new surveys, seams and artifacts; the low-confidence levelling is also solved again, so small shifts elsewhere are possible); the ledges and canyon walls named in ADR-069; `block_seams.py norcal`; smoke tests in both browsers. Then ask Krishna before publishing. Kept for comparison: `data/out/norcal-before-relief-fix` (the live build of 2026-12-21), its merged levels `data/scratch/work-norcal-before-relief-fix`, `data/out/norcal-relief-fix2` (first try of 2026-12-22) and `data/out/norcal-relief-fix3` (= the live build); delete all four once the rebuild is live and looks right. Copies of the earlier stages: `data/out/norcal-sfbay`, `-south`, `-north`.
- **Bathymetry:** NOAA BAG over CSMP and CSUMB grids over USACE lidar over USGS bay models over BlueTopo over GMRT, resolution ladder 1 / 2 / 4 / 16 m, per-pixel MLLW, low-confidence fills levelled and faded, raised at charted rocks (ADR-018…041, 052…059).
- **Layers:** MPAs with take rules (ADR-045, ADR-055), Cordell Bank's federal groundfish closure (ADR-062), ENC hazards and aids (ADR-046).
- **App tools:** tap for depth and position (ADR-047), measure, marks with GPX, sun times, windy.com link (ADR-049).
- **Land map** (ADR-050): Plain / Topo / Photo switch, topo first, choice remembered on the device.
  - Topo: tan shaded relief to z16 from 2 m lidar, contours, landmarks.
  - Photo: NAIP May 2024, z8–16, and z17–18 within 1 km of the sea. Over the drying strip the photo shows at 50 % through the red.
- `pacifica-hmb` and `pedro-point` are local test regions inside `duxbury-pigeonpt`, not published.
- **Tests:** pipeline 159, app 68. `smoke` and `smoke:tools` pass in Chromium and WebKit, locally and on the live site (on the full area pass `--zoom 13 --center=-122.5175,37.5975`: the opening view is too far out for the fixed tap).

## Recent (2026-12-22)
- 2026-12-22: security review, part 1 of 3 (application): fixed and pushed (ADR-071): `?data=` / `?region=` only in development, https-only rules links, content policy and other headers. Still open: a short privacy note in the app (Krishna to decide). Next: part 2 infrastructure, then part 3 data pipeline (after the rebuild).
- 2026-12-22: slow depth on tap, reported by a user (ADR-070): app fix pushed 2026-12-22. Bigger cause: Cloudflare reads uncached 400 MB pieces from the start (up to 13 s). **To do once the build has ended** (Krishna agreed): `publish.max_file_mb` 400 → 25 in `config.yaml`, for the rebuild's publish; still ask before publishing.
- 2026-12-22: relief artifacts from Krishna's list fixed, rebuilt and published (ADR-067, ADR-068): waffle in the south bay and flat facets in deep water (Krishna confirmed both gone), and the staggered bars around the Monterey Peninsula: USGS's grid had been resampled twice, now undone (`sources/regrid.py`). In the finished tiles the bars are gone at both of Krishna's spots.
- 2026-12-22: boat-heave filter dropped from the config, since it wore down real ledges (ADR-069).
- 2026-12-21: MPA readout shows only the regulation's words, commercial-only rules folded (ADR-055 update).
- 2026-12-21: **full area published** (Cape Mendocino → Point Sur, 100+ nm out, SF Bay; ADR-063, ADR-064): CSUMB grids off Big Sur and San Gregorio, relief from z6 so the opening view shows depths. Point Delgada YRCAs: not in effect (50 CFR 660.360; may return in season), so not drawn.
- 2026-12-21: dragging no longer stalls while land tiles fill in (cut in a worker), county lines gone (ADR-066).
- 2026-12-21: the manifest is fetched fresh on every load (Safari kept an old build until quit; ADR-065 update). Krishna's phone needs one more Safari quit to get the fixed page.
- 2026-12-21: first visit sped up (ADR-065), north stage built and checked, full-area build (2 h 37 min) with the CSUMB grids.

## Next
PLAN §Suggested order: 1 and 3 are done (land map; launch spots still open).
0. Full area done. Left over: depth colours past 3,000 ft (options for Krishna); a faint box west of Point Reyes at z7 (two deep sources meeting?); GMRT source to fetch NetCDF (GeoTIFF requests now come back empty; `data/scratch/gmrt_prefetch.py` did it by hand) at the next full re-merge; other archived CSMP blocks (02, 03, 05, 06, 09–11) not yet compared with USGS's; base map style unavailable → our layers don't load; coastline (7 MB raw) as vector tiles?
   - Smoke on the live site failed ~1 run in 3 (Chromium and WebKit): "The source image could not be decoded". Cause: the browser handed back a cut-off range (2,116 of a photo tile's 12,094 bytes; R2 sends them all), likely from a cache entry of a request cancelled while the test flips Photo/Topo. Fixed with `WholeSource` (ADR-066 update), live: 6/6 smoke runs pass on a local build against live data. The console warns `… asking again` when it happens.
   - First visit on an iPhone 13: ~7 s before ADR-065; to hear back from Krishna after the fixes.
   - Local state: scratch helpers in `pipeline/data/scratch/` (`run_stage.sh` stage queue, `gmrt_prefetch.py`, `app-scripts/` with a drag profiler and screenshot scripts: run them from `app/` so Playwright resolves); old relief without z6–9 kept as `data/scratch/bathy-relief-z10.pmtiles` (delete when happy).
1. Capacitor apps, then GPS position and track recording (PLAN Phases 3 and 6, ADR-048).
2. Launch spots (PLAN Phase 7).
3. Other data layers (Krishna's priority, 2026-12-18): ENC areas (restricted / caution, traffic lanes, cables), seabed type (`SBDARE`); CSMP seafloor character as a "where's the reef" layer.
4. Better inshore data and processing (PLAN 2a, 2c).
5. Tides and currents; offline packs once layers and extent have settled.

**Deferred:**
- CC-07 / 08 at 2 m found in the Internet Archive (ADR-064), so CSUMB's reply is no longer needed for them; 1 m grids would still be welcome. Emails sent 2026-12-16 (Krishna asked CSUMB again since): CSUMB (1 m or native 2 m grids for CC-07 / 08 / 09) and USGS PCMSC (San Gregorio's 25 m part and 5 m offset).

## Open questions
**Main:**
1. Offline: draw a box and see its size, or automatically keep what you've looked at (ADR-015)?
2. Rivers above the bay (Petaluma, Napa): left out for now (Krishna, 2026-12-21).

**Known flaws (not fixed):**
- Boat-heave bars (~5 cm in southern Monterey Bay, 0.1–0.3 m south of Point Lobos) will show again from the rebuild of 2026-12-22 on: the filter also removed real ledges, so the config no longer uses it (ADR-069). **Come back to it:** adjust it so real detail stays; ideas and test spots are in the ADR.
- Steps of up to 20 m at some block edges in BlueTopo's deep tiles near 300 and 1,000 m, e.g. 40.303° N, 124.552° W; also in the live build (found 2026-12-22 with `block_seams.py`).
- Leftover beach lumps where no survey measured the surf, e.g. 37° 17.76′ N, 122° 24.50′ W: Krishna checked, no rocks there; left for now (ADR-053).
- A straight-edged ledge ~100 m long in the fill between lidar and sonar near 37.5726° N, 122.5188° W: not real.
- A small gap in the bathymetry relief beside the rocks at the south end of Montara State Beach: the relief is transparent where our land outline isn't land, so the plain base shows.
- On topo, OSM's sand areas run slightly past our coastline in places and stop short of it in others (the cream strip). Tried a fix 2026-12-20 and dropped it: not worth the code (ADR-050).
- Pillar Point Harbor's 1930s fill on the 4 m level shows faint facets at z17 (ADR-031).
- The depth data puts part of the Pillar Point marina above MLLW, so the drying-strip red (and the photo overlay) covers it.

**Details:**
- Dev server: a range request past the end of a file being rebuilt throws instead of answering 416 (`app/vite.config.ts`); harmless, small fix.
- North Farallones: one breaking patch in the 2024 photo (37.7655° N, 123.0985° W) is in no chart rock we use; the map shows ~60 ft.
- 37° 36.077′ N, 122° 31.081′ W: Krishna says this charted rock is misplaced; it is kept out of the depths, but its symbol still shows. Hide it?
- ADR-055: MPA changes granted in October 2026 are in rulemaking; recheck §632 when they are adopted.
- ADR-045: refresh MPAs on a schedule, or by hand?
- ADR-046: revisit when NOAA announces an end date for S-57.
- ADR-034: is a 200 m fade right?
- Low-confidence areas (chart / 1930s fills): show them differently (hatching, a note on tap)?
- NAD83 → WGS84: all layers use the null transformation; pin one explicitly (matters beside OSM / GPS at z18)?
- Rendering: survey-line streaks in open sand, depth bands distinct enough, contour colour on the red shallows. Krishna's last look: "map looks pretty good".
- Offline size: z17–18 relief and photos make the full-region download big. Online only, lower quality, or optional (ADR-015)?

## Setup
All done (2026-12-17/18): Cloudflare zone with Always Use HTTPS; R2 bucket `fishtopo-data` on `data.fishtopo.com` with CORS (`pipeline/r2-cors.json`) and a cache rule; Worker `fishtopo` on `fishtopo.com`; GitHub environment `production` with the Cloudflare secrets (ADR-043); repo public (ADR-014). Toolchain: GDAL 3.13, tippecanoe 2.79, pmtiles 1.31 (Homebrew), Node 26, uv 0.13, Playwright Chromium + WebKit.

## Credentials expiry log
| Credential | Expires |
|---|---|
| GitHub fine-grained PAT `fishtopo-push` (kdole/fishtopo: Contents RW, Workflows RW; macOS Keychain) | 2027-12-13 |
| R2 API token `fishtopo-publish` (Object Read & Write, bucket `fishtopo-data`; Keychain service `fishtopo-r2`) | 2027-12-17 |
| Cloudflare API token `fishtopo-deploy` (Workers Scripts: Edit; GitHub environment `production` secret `CLOUDFLARE_API_TOKEN`) | 2027-12-17 |
