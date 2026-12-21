# Progress

_Last updated: 2026-12-20. The dated log up to this day is in [archive/progress-2026-12.md](archive/progress-2026-12.md)._

## Where things stand
- **Live:** https://fishtopo.com (Worker, deployed on push to main, ADR-043) reading region `duxbury-pigeonpt` (Duxbury Point → a little south of Pigeon Point, open coast, 20 nm out plus the Farallones) from https://data.fishtopo.com (R2, ADR-042). R2 holds only the live files: 552 MB.
- **Bathymetry** (build `20261221T024914Z`, 222 MB: relief 157, depth tiles 50, contours 15): NOAA BAG over CSMP over USACE lidar over BlueTopo, resolution ladder 1 / 2 / 4 m, per-pixel MLLW, low-confidence fills levelled and faded, raised at charted rocks (ADR-018…041, 052…054).
- **Layers:** MPAs with take rules (ADR-045, ADR-055), ENC hazards and aids (ADR-046).
- **App tools:** tap for depth and position (ADR-047), measure, marks with GPX, sun times, windy.com link (ADR-049).
- **Land map** (ADR-050): Plain / Topo / Photo switch, topo first, choice remembered on the device.
  - Topo: tan shaded relief to z16 from 2 m lidar (44 MB), contours (18 MB), landmarks.
  - Photo: NAIP May 2024, z8–16, and z17–18 within 1 km of the sea (268 MB). Over the drying strip the photo shows at 50 % through the red.
- `pacifica-hmb` and `pedro-point` are local test regions inside `duxbury-pigeonpt`, not published.
- **Tests:** pipeline 113, app 48. `smoke` and `smoke:tools` pass in Chromium and WebKit, locally and on the live site.

## Recent (2026-12-19 → 20)
- Land map built, published and tuned (ADR-050 and its updates). Tried and dropped: greens by land cover, USGS's own topo, beach sand baked into the topo (not worth the code), z17 topo (every little rock distracts).
- Pale line between the land map and the water fixed (land tiles cut one pixel past the coast).
- Measure tool, marks, sun times, windy.com link (ADR-049). Still to check on a real phone: emoji icons, GPX share sheet.
- Krishna's answers: web + iOS + Android (ADR-048); extent Cape Mendocino → Point Sur, 100+ nm out, SF Bay to Carquinez Strait (ADR-020); overnight builds on a new laptop.
- New laptop in use (2026-12-20): M5 Air, 4 + 6 cores, 24 GB, 544 GB free. Downloads and work files now kept between builds (ADR-051).
- Bathymetry issues Krishna reported 2026-12-20 fixed and published: shore fills (ADR-052), USACE 2010 / 2014 lidar (ADR-053), charted rocks and islets (ADR-054). The build before them is in `pipeline/data/scratch/before-adr052/`; delete once Krishna is happy with the live map.
- MPA take rules in the readout (ADR-055) and drawn date arrows in the sun sheet: published.

## Next
PLAN §Suggested order: 1 and 3 are done (land map; launch spots still open). Before the expansion's full rebuild (ADR-051): tile steps in parallel (relief is the slow one: ~18 min; merge ~14 min with 8 workers; use spawned processes, `fork` crashes on macOS); make the dry-land step's read of every block cheaper (~1 min per run, ADR-054); time merge workers 4 / 6 / 8 / 10; block-size trial 3 / 4 / 6 km, chosen with the final grid and the 16 m level.
1. Capacitor apps, then GPS position and track recording (PLAN Phases 3 and 6, ADR-048).
2. Launch spots (PLAN Phase 7).
3. Other data layers (Krishna's priority, 2026-12-18): ENC areas (restricted / caution, traffic lanes, cables), seabed type (`SBDARE`); CSMP seafloor character as a "where's the reef" layer.
4. On the new laptop: better inshore data and processing (PLAN 2a, 2c), then the larger extent (2b, 2d). Choose the final grid first, so the expensive rebuild happens once.
5. Tides and currents; offline packs once layers and extent have settled.

**Deferred:**
- SF Bay: USGS 1 m DEMs (ADR-007), NOAA surveys, VDatum grids (Krishna has to fetch them in a browser).
- Waiting on replies to emails sent 2026-12-16: CSUMB (1 m or native 2 m grids for CC-07 / 08 / 09) and USGS PCMSC (San Gregorio's 25 m part and 5 m offset).

## Open questions
**Main:**
1. Offline: draw a box and see its size, or automatically keep what you've looked at (ADR-015)?
2. Rivers above the bay (Petaluma, Napa): include if easy. Check when the bay is built.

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
- ADR-045: refresh MPAs on a schedule, or by hand? Add federal Rockfish Conservation Areas?
- ADR-046: revisit when NOAA announces an end date for S-57.
- ADR-034: is a 200 m fade right?
- ADR-031: add 8 / 16 m levels for chart-derived offshore areas when the extent grows?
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
