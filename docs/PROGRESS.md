# Progress

_Last updated: 2026-12-25. The dated log up to this day is in [archive/progress-2026-12.md](archive/progress-2026-12.md)._

## Where things stand
- **Live:** https://fishtopo.com (Worker, deployed on push to main, ADR-043) reading region `norcal` from https://data.fishtopo.com (R2, ADR-042): the **full planned area** (ADR-020, ADR-057): Cape Mendocino → Point Sur, 100+ nm out, SF Bay to the Benicia bridge, topo and photos 10 miles inland; published 2026-12-22 16:58 (build `20261223T005055Z`) with the relief fixes of ADR-067 and ADR-068, no boat-heave filter (ADR-069) and NOAA's BlueTopo updates of September and December, ~4.5 GB in 25 MB pieces (ADR-070). R2 holds only the live build `20261223T060405Z` and the one before it, `20261223T005055Z` (4.6 GB; the only build to roll back to).
- **Checks of that build** (against the one before it): same tiles, most depths within 0.1–0.2 m; no charted rock lost (all 7,850 compared, `data/scratch/relief-fix/allrocks4.py`); no new steps along block edges; smoke tests pass on the live site in both browsers. The heave bars are plain to see again at z15 in southern Monterey Bay and south of Point Lobos (`data/scratch/relief-fix/rebuild4-heave.png`: filter on the left, off on the right). A few lumps in unsurveyed surf shrank or went (39.576° N, 123.779° W); nothing is charted there.
- The comparison builds from before 2026-12-22 16:58 are deleted (Krishna, 2026-12-22). Still on disk, copies of the earlier stages: `data/out/norcal-sfbay`, `-south`, `-north`; merged levels `data/scratch/work-norcal-south`, `-north`.
- **Bathymetry:** NOAA BAG over CSMP and CSUMB grids over USACE lidar over USGS bay models over BlueTopo over GMRT, resolution ladder 1 / 2 / 4 / 16 m, per-pixel MLLW, low-confidence fills levelled and faded, raised at charted rocks (ADR-018…041, 052…059).
- **Layers:** MPAs with take rules (ADR-045, ADR-055), Cordell Bank's federal groundfish closure (ADR-062), ENC hazards and aids (ADR-046).
- **App tools:** tap for depth and position (ADR-047), measure, marks with GPX, sun times, windy.com link (ADR-049).
- **Land map** (ADR-050): Plain / Topo / Photo switch, topo first, choice remembered on the device.
  - Topo: tan shaded relief to z16 from 2 m lidar, contours, landmarks.
  - Photo: NAIP May 2024, z8–16, and z17–18 within 1 km of the sea. Over the drying strip the photo shows at 50 % through the red.
- `pacifica-hmb` and `pedro-point` are local test regions inside `duxbury-pigeonpt`, not published.
- **Tests:** pipeline 182, app 108. `smoke` and `smoke:tools` pass in Chromium and WebKit, locally and on the live site (on the full area pass `--zoom 13 --center=-122.5175,37.5975`: the opening view is too far out for the fixed tap).

## Recent (2026-12-23)
- 2026-12-25: R2 cleaned up (Krishna): six older `norcal` builds and the old region `duxbury-pigeonpt` deleted, 79 files, 17.6 → 4.6 GB. The live build verifies and `smoke` passes on the live site (Chromium). Each full publish adds up to ~4.6 GB, so prune again after a few with the new `fishtopo prune --region norcal` (ADR-085; `publish` ends with its list; lists only, `--delete` deletes; not yet used to delete on R2).
- 2026-12-24: bug check of live sharing, fixed (ADR-084). Live; `smoke:live` passes on the live site and a test with two real phones works (Krishna): the Live button asks again about a link not answered yet, rough positions say so, one group per device across tabs, no icon left behind by a late GPS answer, no false "couldn't tell the others". Known: a phone whose clock is more than a minute slow always looks out of date to the others.
- 2026-12-24: security review of live sharing, fixed (ADR-083). Live: members prove who they are, positions only go to those who share one, floods and malformed messages end the connection, leaving without a connection is made good later, and whoever left while you had no connection goes from your map. Cloudflare rate limiting rule for `/live/` on since 2026-12-24 and checked (10 requests per 10 s per address, then blocked for 10 s): turn it off while running `smoke:live` on the live site. The Dependabot alert is probably Pillow 13.0.0 (`ImageMath`, which we don't use): update when a fix is out.
- 2026-12-24: live location icons show the course as a bordered triangle from 1 kn, also when the phone reports no course (ADR-082 update). Live; all smoke tests pass on the live site in both browsers. To check on a phone: the triangle while moving.
- 2026-12-24: the About sheet often didn't scroll on Krishna's phone. It opened with touch scrolling off for a moment (the setting for short sheets), and swipes could move the page behind instead. Both fixed (`ui/sheet.ts`, `style.css`); confirmed on his iPhone (no test here has iOS's scrolling). Live; all four smoke tests pass on the live site in both browsers.
- 2026-12-23: **live location sharing (ADR-082): live.** `npm run smoke:live -- --url https://fishtopo.com/` passes in both browsers. Right after a deploy some requests still get the old version for a few minutes: wait before testing. A connection replaced by another tab takes ~11 s to close on Cloudflare (instant locally; harmless, its messages are ignored meanwhile). Krishna's test with two real phones passes (2026-12-24). One moderate Dependabot alert to look at.
- 2026-12-23: bug audit of the app before launch (ADR-081), live; all smoke tests pass on the live site in both browsers (three of the first runs, seconds after the deploy and four at once, timed out waiting for the map; cause not found, all passed when run again two at a time, and 10 of 10 page loads took under 1.5 s): wrong depths in browsers that add noise to canvas reads (Brave), layers lost for good after a dropped connection, hazards and protected areas unsaid when tapping early, land read as "0.0 ft" when the map moved, 0.0 ft just outside the region, SMRMA areas summed up as "limited take" though all take is banned, own GPX backup re-imported with ~1 % duplicates. Not tested: Firefox (Playwright's build doesn't start on this Mac), Brave, real phones.
- 2026-12-23: UI overhaul, first step (ADR-080): the panel is now a Layers sheet that slides up from the bottom, no zoom buttons on phones, 48 px touch targets; Measure, Sun and Share only in the readout; bigger scale bar text. Live; all four smoke tests pass on the live site in both browsers. To try on a real phone: the swipe down in Safari.
- 2026-12-23: blank page with "Load failed" on Krishna's phone: the manifest's download was cut off and not asked for again. Now it is, with a Try again button if that fails too (ADR-079). Live; smoke tests pass on the live site in both browsers. The coastline file too since ADR-081.
- 2026-12-23: share a view by link, with a pin on the tapped spot (ADR-078): live; all smoke tests pass on the live site in both browsers.
- 2026-12-23: Photo mode's excess depth-tile requests fixed (ADR-076): busiest 10 s of a restless phone user 3,968 → 890 requests (Topo ~800), the drying strip looks the same. Live, measured there: 895 (Topo 800). All four smoke tests pass on the live site (run `smoke:security` and `smoke:launch` on their own: they timed out with six runs at once).
- 2026-12-22: low-confidence depths hatched to 100 ft, with a note on tap (ADR-073): live.
- 2026-12-22: fewer rocks while zoomed out (ADR-074): crowded hazards appear as you zoom in, all from z16. Live.
- 2026-12-22: ramp, parking and landmark labels were cut off by the base map's piers and the charted areas' outlines (Krishna, Pier 50): now drawn above both, below the hazard and aid icons (`ui/landmap.ts`). Live.
- 2026-12-22: getting ready for a wider launch (ADR-072), live: the map keeps working when OpenFreeMap is down, About panel with a privacy note, contact address and data sources (out of the ⓘ popup), first-visit "Not for navigation", icons and link preview. Still to do before launch: a check on real phones (iPhone and Android, mobile data).
- 2026-12-22: security review, part 1 of 3 (application): fixed and pushed (ADR-071): `?data=` / `?region=` only in development, https-only rules links, content policy and other headers. Part 2 (infrastructure), 2026-12-23: deploys need approval, build and deploy jobs apart, all pinned (ADR-075; first deploy through it 2026-12-23, all smoke tests pass on the live site). Cloudflare budget alert set (2026-12-23): query strings and made-up file names get past the edge cache to R2, billed per read, and the Free plan can't ignore query strings, so the alert is the safeguard. Cloudflare settings checked by Krishna (domain auto-renew included), minimum TLS 1.2 on; DNSSEC active. Part 3: ADR-077.
- 2026-12-22: slow depth on tap, reported by a user (ADR-070): one request per tap instead of three, readout at once, files in 25 MB pieces; live. An uncached tile deep in a piece takes 0.6–1.3 s, was 5–13 s.
- 2026-12-22: relief artifacts from Krishna's list fixed, rebuilt and published (ADR-067, ADR-068): waffle in the south bay and flat facets in deep water (Krishna confirmed both gone), and the staggered bars around the Monterey Peninsula: USGS's grid had been resampled twice, now undone (`sources/regrid.py`). In the finished tiles the bars are gone at both of Krishna's spots.
- 2026-12-22: boat-heave filter dropped from the config, since it wore down real ledges (ADR-069).
- 2026-12-21: MPA readout shows only the regulation's words, commercial-only rules folded (ADR-055 update).
- 2026-12-21: **full area published** (Cape Mendocino → Point Sur, 100+ nm out, SF Bay; ADR-063, ADR-064): CSUMB grids off Big Sur and San Gregorio, relief from z6 so the opening view shows depths. Point Delgada YRCAs: not in effect (50 CFR 660.360; may return in season), so not drawn.
- 2026-12-21: dragging no longer stalls while land tiles fill in (cut in a worker), county lines gone (ADR-066).
- 2026-12-21: the manifest is fetched fresh on every load (Safari kept an old build until quit; ADR-065 update). Krishna's phone needs one more Safari quit to get the fixed page.
- 2026-12-21: first visit sped up (ADR-065), north stage built and checked, full-area build (2 h 37 min) with the CSUMB grids.

## Next
PLAN §Suggested order: 1 and 3 are done (land map; launch spots still open).
0. Full area done. Left over: depth colours past 3,000 ft (options for Krishna); a faint box west of Point Reyes at z7 (two deep sources meeting?); GMRT source to fetch NetCDF (GeoTIFF requests now come back empty; `data/scratch/gmrt_prefetch.py` did it by hand) at the next full re-merge; other archived CSMP blocks (02, 03, 05, 06, 09–11) not yet compared with USGS's; coastline (7 MB raw) as vector tiles?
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
0. Is the privacy note in About right (ADR-072)?
1. Offline: draw a box and see its size, or automatically keep what you've looked at (ADR-015)?
2. Rivers above the bay (Petaluma, Napa): left out for now (Krishna, 2026-12-21).

**Security review, still open (2026-12-23):**
- Part 3, data pipeline: reviewed 2026-12-23. Checks before publishing and a rollback command added (ADR-077), not used for a real publish yet. The rest was left as it is on purpose, to keep the pipeline simple.
- DNS, low: no CAA record. DMARC is strict (`p=reject`, 2026-12-23) because no mail is sent from fishtopo.com: loosen it before ever sending.

**Known flaws (not fixed):**
- Boat-heave bars (~5 cm in southern Monterey Bay, 0.1–0.3 m south of Point Lobos) show again since the build of 2026-12-22 16:58: the filter also removed real ledges, so the config no longer uses it (ADR-069). **Come back to it:** adjust it so real detail stays; ideas and test spots are in the ADR.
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
- NAD83 → WGS84: all layers use the null transformation; pin one explicitly (matters beside OSM / GPS at z18)?
- Rendering: survey-line streaks in open sand, depth bands distinct enough, contour colour on the red shallows. Krishna's last look: "map looks pretty good".
- Offline size: z17–18 relief and photos make the full-region download big. Online only, lower quality, or optional (ADR-015)?

## Setup
All done (2026-12-17/18): Cloudflare zone with Always Use HTTPS; `www` → `https://fishtopo.com` (proxied CNAME + 301 redirect rule, 2026-12-22); Email Routing for hello@fishtopo.com (2026-12-22); R2 bucket `fishtopo-data` on `data.fishtopo.com` with CORS (`pipeline/r2-cors.json`) and a cache rule; Worker `fishtopo` on `fishtopo.com`; GitHub environment `production` with the Cloudflare secrets (ADR-043); repo public (ADR-014). Toolchain: GDAL 3.13, tippecanoe 2.79, pmtiles 1.31 (Homebrew), Node 26, uv 0.13, Playwright Chromium + WebKit.

## Credentials expiry log
| Credential | Expires |
|---|---|
| GitHub fine-grained PAT `fishtopo-push` (kdole/fishtopo: Contents RW, Workflows RW; macOS Keychain) | 2027-12-13 |
| R2 API token `fishtopo-publish` (Object Read & Write, bucket `fishtopo-data`; Keychain service `fishtopo-r2`) | 2027-12-17 |
| Cloudflare API token `fishtopo-deploy` (Workers Scripts: Edit; GitHub environment `production` secret `CLOUDFLARE_API_TOKEN`) | 2027-12-17 |
