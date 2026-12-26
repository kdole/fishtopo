# Progress

_Last updated: 2026-12-25. Current state only; the dated log is in [archive/progress-2026-12.md](archive/progress-2026-12.md)._

## Where things stand
- **Live:** https://fishtopo.com (ADR-043), region `norcal`, the **full planned area**: Cape Mendocino → Point Sur, 100+ nm out, SF Bay to the Benicia bridge, land map 10 miles inland (ADR-057).
- **Data on R2:** build `20261223T060405Z` live, `20261223T005055Z` the only one to roll back to; 4.6 GB. Each full publish adds up to ~4.6 GB: prune after a few (ADR-085; `prune --delete` not yet used on R2).
- **Works:** depth on tap, MPAs with take rules, hazards and aids, low-confidence hatching, measure, marks with GPX, sun times, links to a view, Plain / Topo / Photo land map, live location sharing.
- **Cloudflare:** a rate limiting rule guards `/live/` (ADR-083).
- **Tests:** pipeline 182, app 108, all pass (2026-12-25). Smoke tests pass on the live site in both browsers (last full run 2026-12-24).
- **Not tested:** Firefox, Brave, Android phones.
- **Local only:** test regions `pacifica-hmb` and `pedro-point`; earlier stages in `data/out/norcal-sfbay`, `-south`, `-north` and `data/scratch/work-norcal-south`, `-north`. Helpers in `pipeline/data/scratch/` (`run_stage.sh`, `gmrt_prefetch.py`, `app-scripts/`: run those from `app/`); `bathy-relief-z10.pmtiles` there can go when Krishna is happy.

## Recent
- 2026-12-25: docs and instructions reorganized, pipeline checks in CI (ADR-086).
- 2026-12-25: R2 cleaned up, 17.6 → 4.6 GB; `fishtopo prune` (ADR-085).
- 2026-12-24: live sharing reviewed for security and bugs, fixed, live, tried on two phones (ADR-083, ADR-084).
- 2026-12-23: live location sharing (ADR-082), Layers sheet (ADR-080), audit before launch (ADR-081), deploys need approval (ADR-075), checks before publishing (ADR-077).

## To check
- On real phones, before a wider launch (ADR-072): iPhone and Android on mobile data; the course triangle while moving; the sheet's swipe down in Safari; how long a first visit takes on an iPhone 13 (~7 s before ADR-065).
- Dependabot: one moderate alert, probably Pillow 13.0.0 (`ImageMath`, which we don't use): update when a fix is out.

## Next
PLAN §Suggested order: 1 and 3 are done (land map; launch spots still open).
0. Full area done. Left over: depth colours past 3,000 ft (options for Krishna); a faint box west of Point Reyes at z7 (two deep sources meeting?); GMRT source to fetch NetCDF (GeoTIFF requests now come back empty; `data/scratch/gmrt_prefetch.py` did it by hand) at the next full re-merge; other archived CSMP blocks (02, 03, 05, 06, 09–11) not yet compared with USGS's; coastline (7 MB raw) as vector tiles?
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

Flaws in the map: [KNOWN-ISSUES.md](KNOWN-ISSUES.md).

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
