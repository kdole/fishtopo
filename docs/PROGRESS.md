# Progress

_Last updated: 2026-12-21. The dated log up to this day is in [archive/progress-2026-12.md](archive/progress-2026-12.md)._

## Where things stand
- **Live:** https://fishtopo.com (Worker, deployed on push to main, ADR-043) reading region `norcal` from https://data.fishtopo.com (R2, ADR-042): the **SF Bay stage** of the larger map (ADR-057…059), Bodega Head → Pigeon Point with SF Bay to the Benicia bridge, topo and photos 10 miles inland; published 2026-12-21, 1.9 GB. The old region `duxbury-pigeonpt` (552 MB) is still on R2 for open or cached copies of the old app: delete it later.
- The published files are `data/out/norcal-sfbay` (config: `data/scratch/config-stage1.yaml`), since `data/out/norcal` is already the next stage.
- **Bathymetry:** NOAA BAG over CSMP over USACE lidar over USGS bay models over BlueTopo, resolution ladder 1 / 2 / 4 / 16 m, per-pixel MLLW, low-confidence fills levelled and faded, raised at charted rocks (ADR-018…041, 052…059).
- **Layers:** MPAs with take rules (ADR-045, ADR-055), Cordell Bank's federal groundfish closure (ADR-062), ENC hazards and aids (ADR-046).
- **App tools:** tap for depth and position (ADR-047), measure, marks with GPX, sun times, windy.com link (ADR-049).
- **Land map** (ADR-050): Plain / Topo / Photo switch, topo first, choice remembered on the device.
  - Topo: tan shaded relief to z16 from 2 m lidar, contours, landmarks.
  - Photo: NAIP May 2024, z8–16, and z17–18 within 1 km of the sea. Over the drying strip the photo shows at 50 % through the red.
- **South stage** (→ Point Sur, and west past all of Cordell Bank, which the live map clips): in `config.yaml` (outline, eight more CSMP grids, Arena Cove and Monterey tide stations, GMRT multibeam in deep water, ADR-060); building into `norcal`.
- `pacifica-hmb` and `pedro-point` are local test regions inside `duxbury-pigeonpt`, not published.
- **Tests:** pipeline 143, app 52. `smoke` and `smoke:tools` pass in Chromium and WebKit, locally and on the live site.

## Recent (2026-12-19 → 20)
- 2026-12-21: dragging no longer stalls while land tiles fill in (cut in a worker), county lines gone (ADR-066).
- Ready for the larger extent: tile steps in parallel (relief 18 → 4 min on the live area), 16 m level (ADR-056), 3 km blocks and 8 workers from timings (ADR-051), one fixed grid that grows without rebuilding (ADR-057), VDatum and USGS models in SF Bay (ADR-058).
- Found on the way: part of Pillar Point Harbor was ~3 m too shallow on the live map (a few lidar pixels at the breakwater). Fixed; live since 2026-12-21.
- Land map built, published and tuned (ADR-050 and its updates). Tried and dropped: greens by land cover, USGS's own topo, beach sand baked into the topo (not worth the code), z17 topo (every little rock distracts).
- Pale line between the land map and the water fixed (land tiles cut one pixel past the coast).
- Measure tool, marks, sun times, windy.com link (ADR-049). Still to check on a real phone: emoji icons, GPX share sheet.
- Krishna's answers: web + iOS + Android (ADR-048); extent Cape Mendocino → Point Sur, 100+ nm out, SF Bay to Carquinez Strait (ADR-020); overnight builds on a new laptop.
- New laptop in use (2026-12-20): M5 Air, 4 + 6 cores, 24 GB, 544 GB free. Downloads and work files now kept between builds (ADR-051).
- Bathymetry issues Krishna reported 2026-12-20 fixed and published: shore fills (ADR-052), USACE 2010 / 2014 lidar (ADR-053), charted rocks and islets (ADR-054). Krishna checked the live map 2026-12-20: much better, now mostly limited by the available data.
- MPA take rules in the readout (ADR-055) and drawn date arrows in the sun sheet: published.

## Next
PLAN §Suggested order: 1 and 3 are done (land map; launch spots still open).
0. Larger map (ADR-057): finish and publish the south stage, then north to Cape Mendocino, then deep water (depth colours past 3,000 ft: options for Krishna to pick from).
   - Queued to run on their own, one after the other (Krishna, 2026-12-21: keep building until the full planned area is done): south → north (`data/scratch/config-north.yaml`) → full area (`config-deep.yaml`), by `data/scratch/run_stage.sh`. Each finished stage is kept as `data/out/norcal-<stage>`. ADR-063's code is applied from `data/scratch/deep.patch` between south and north.
   - South stage **live** since 2026-12-21 (build `20261221T191314Z`, commit `2b24d69`; `data/out/norcal-south`). Stripes on the Monterey Canyon walls are in USGS's 5 m survey, not ours.
   - Carmel → Point Sur inshore is interpolated soundings in the south and north stages; CSUMB's 2005–06 grids and CC-07 / 08 (ADR-064) go in with the full-area build (`data/scratch/bigsur.patch`, applied by `run_stage.sh`).
   - Lag on Krishna's phone was the busy Mac's dev server; fishtopo.com is fine. First visit on an iPhone 13 took ~7 s: fixed in ADR-065 and live (commit after `2b24d69`): ~1 s on the Mac. To hear: how long on that iPhone now. The start-up crash behind the post-deploy smoke failures is fixed too (ADR-065 update).
   - Before publishing the north: are the Yelloweye Rockfish Conservation Areas off Point Delgada in force (ADR-062)?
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
