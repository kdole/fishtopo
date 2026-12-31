# Progress

_Last updated: 2026-12-30. Current state only; the dated log is in [archive/progress-2026-12.md](archive/progress-2026-12.md)._

## Where things stand
- **Live:** https://fishtopo.com (ADR-043), region `norcal`, the **full planned area**: Cape Mendocino → Point Sur, 100+ nm out, SF Bay to the Benicia bridge, land map 10 miles inland (ADR-057).
- **Data on R2:** build `20261228T144353Z` live, `20261223T060405Z` to roll back to; 6.3 GB. Each full publish adds up to ~4.6 GB: prune after a few (ADR-085; `prune --delete` not yet used on R2).
- **Works:** depth on tap, MPAs with take rules, hazards and aids, low-confidence hatching, measure, marks and tracks with folders and GPX, sun times, links to a view, Plain / Topo / Photo land map, live location sharing.
- **Cloudflare:** a rate limiting rule guards `/live/` (ADR-083).
- **Tests:** pipeline 194 (2026-12-28), app 203 (2026-12-30), all pass. Smoke tests pass on the live site in both browsers (last run 2026-12-27, without `smoke:live`).
- **Not tested:** Firefox, Brave, Android phones.
- **Local only:** test regions `pacifica-hmb` and `pedro-point`; earlier stages in `data/out/norcal-sfbay`, `-south`, `-north` and `data/scratch/work-norcal-south`, `-north`. Helpers in `pipeline/data/scratch/` (`run_stage.sh`, `gmrt_prefetch.py`, `app-scripts/`: run those from `app/`); `bathy-relief-z10.pmtiles` there can go when Krishna is happy.

## Recent
- 2026-12-30: contours for deep water and the wide view: tried and set aside (ADR-109): too jagged, and the shelf needs more lines. The try is in `pipeline/data/scratch/contours-adr109/`; `contours-before/` there is a copy of the live file and can go.
- 2026-12-30: TunaTemp moves here in stages (ADR-108). Water temperature and breaks are live, from `sat.fishtopo.com`; Krishna: looks good on the phone.
- 2026-12-30: when the phone's own speed is plainly too low for the way it moved, speed and course come from the positions (ADR-106); tested on Krishna's walk. Pushed, live once Krishna approves the deploy.
- 2026-12-30: order of work: app shell with a GPS test, then satellite data on the web, then the apps (ADR-106, ADR-107). The shell is in `app/native/`. Krishna's test: with the phone locked for 10 minutes a position came every second, and the page got them all. A 25-minute walk, mostly locked: no gaps, 2 to 3 m. Open: a whole trip, battery.
- 2026-12-29: the Live button is blue while sharing, amber without a connection or GPS, like the dot in the bar (ADR-102): live; Krishna: looks good on the phone.
- 2026-12-30: `smoke:tools` no longer fails now and then in WebKit: requests cut off by its own reloads counted as errors. If `trips` still does, look at its second tab being closed (not tested).
- 2026-12-29: reminders to record and to stop, no zig-zag after a lock, land told by the coastline (trim took some land for water), other tracks hidden while trimming, tracks in nm (ADR-105); text under the live sharing form's buttons no longer cut off: live. To try on a trip: both reminders, locking the phone while moving.
- 2026-12-29: Krishna recorded and trimmed a walk on a phone: works.
- 2026-12-29: blank page when loading during a deploy: the page now reloads by itself, then offers Try again (ADR-104): live.
- 2026-12-29: Trim on a track's card: two handles, "Only the time on the water", Undo (ADR-103): live. To try on a real iPhone: dragging the handles, and the suggestion on a real trip.
- 2026-12-29: one own position (arrowhead, course line, new location button) and a bar at the bottom with Record, speed, course, charted depth and sharing, instead of the pills (ADR-102): live. To try on a real iPhone, on the water: following, the arrow while drifting, the bar's height above Safari's toolbar, battery. Next: travel-up.
- 2026-12-29: ADR-096 to ADR-101 pushed; live once Krishna approves the deploy. Then try the mark and track forms and a recording on a real iPhone.
- 2026-12-29: recorded tracks are thinned when saved, to 2.5 m (ADR-101). To check on a real trip: how many points are left.
- 2026-12-29: a dashed line across a track's gaps of up to 15 minutes and half a mile, also while recording (ADR-100).
- 2026-12-29: tracks coloured by day, today's red, wider and on top; gray in the picker (ADR-099).
- 2026-12-29: marks named by type ("Salmon 1"), dates in the list, form, readout and on the map, names from zoom 12 and clear of icons, sort by type, "Fish"; new marks no longer start like an imported one (ADR-098).
- 2026-12-29: every mark has a colour of its own, no "Auto"; folders have none, and those they had went to what is in them (ADR-097).
- 2026-12-29: GPX files carry ids and times of change; an import updates marks, tracks and folders instead of doubling them; same name within 3 m counts as the same mark, also the name and place it was imported with; Undo after an import (ADR-096). Next: "Recently deleted" for 30 days. Next for GPX: export a few marks with different icons from Garmin, Navionics and Gaia GPS, import ours there, then map `<sym>`.
- 2026-12-28: our own mark icons instead of emoji, and types by species (ADR-095): live. 2026-12-29: a default colour per type, and vermilion, indigo and purple: pushed, live once Krishna approves the deploy; then try the form on a real iPhone. Open, not urgent: the squid plate's real source. Drawings and notes: `pipeline/data/scratch/mark-icons/README.md` (this Mac only).
- 2026-12-28: "Mark my position" button, saved at one tap; the library button is now a list (ADR-092); live; try it outdoors on a phone.
- 2026-12-28: new surveys for the gaps Navionics fills (Point Cabrillo, Cordell and Rittenburg Banks, the escarpment, Point Lobos → Point Sur, Tomales Bay, Fort Bragg → Gualala; ADR-090), BlueTopo pinned to one release (ADR-093). Live, after Krishna's look at the before/after pictures. Don't delete `data/raw/bluetopo`: NOAA no longer serves that release.

## To check
- On real phones, before a wider launch (ADR-072): iPhone and Android on mobile data; the sheet's swipe down in Safari; how long a first visit takes on an iPhone 13 (~7 s before ADR-065).
- Dependabot: one moderate alert, probably Pillow 13.0.0 (`ImageMath`, which we don't use): update when a fix is out.

## Next
In [PLAN §Order of work](PLAN.md); first up: satellite data on the web (ADR-108): chlorophyll and the rest. In the app the map loads, but its top button is under the status bar (ADR-106). Marks and recording on the water when Krishna gets out.

**Small to-dos**
- iPhone Safari: the map stops at the clock and the address bar (Krishna, 2026-12-30). Tried on test pages in the iOS 27.3 simulator: a `fixed` map, or one no taller than the page, always does. One as tall as the screen, not `fixed`, with the page scrolled 62 px (the clock's height), shows behind both; `overflow: hidden` afterwards keeps it there. Then buttons, sheets, the map's centre and `clientHeight` sums need the visible part's insets; `env(safe-area-inset-*)` says 0 there.
- Depth colours past 3,000 ft: options for Krishna.
- A faint box west of Point Reyes at z7 (two deep sources meeting?).
- At the next full re-merge: GMRT as NetCDF (data-sources.md; `data/scratch/gmrt_prefetch.py` did it by hand).
- Archived CSMP blocks 02, 03, 05, 06, 09–11: compare with USGS's.
- Coastline (7 MB raw, ~2 MB on every first visit) as vector tiles?
- Dev server: a range request past the end of a file being rebuilt throws instead of answering 416 (`app/vite.config.ts`); harmless.
- The checks before publishing and `--rollback` (ADR-077) haven't been used on a real publish yet: watch them the first time.
- DNS: no CAA record (low).

## Open questions (for Krishna)
0. Sync through the user's Google Drive, after the apps (ADR-091)? Visible file or hidden folder; encrypted or not?
1. Is the privacy note in About right (ADR-072)?
2. The 2024 aerial photos are live, but no licence is stated for that year (data-sources.md). Ask USDA for written confirmation?
3. Offline: draw a box and see its size, or automatically keep what you've looked at? And z17–18 relief and photos: online only, lower quality, or optional (ADR-015)?
4. 37° 36.077′ N, 122° 31.081′ W, the charted rock you say is misplaced: it is kept out of the depths, but its symbol still shows. Hide it?
5. Refresh MPAs on a schedule, or by hand (ADR-045)?
6. Is a 200 m fade right (ADR-034)?
7. Rendering: survey-line streaks in open sand, depth bands distinct enough, contour colour on the red shallows. Last look: "map looks pretty good".
8. NAD83 → WGS84: all layers use the null transformation; pin one explicitly (matters beside OSM / GPS at z18)?

## Waiting for / watch
- Better grids: the Farallon Islands (CSUMB's 2007 survey; Krishna emailed Carrie 2026-12-27) and SAF2010, Fort Bragg → Point Delgada (Krishna emailed Chris Goldfinger, OSU, 2026-12-28; raw files only at NCEI, data-sources.md).
- MPA changes granted in October 2026 are in rulemaking: recheck §632 when they are adopted (ADR-055).
- NOAA's end date for S-57, once announced (ADR-046).
- CSUMB and USGS PCMSC, asked 2026-12-16: 1 m or native 2 m grids for CC-07 / 08 / 09, San Gregorio's 25 m part. Not needed any more for CC-07 / 08 at 2 m (ADR-064).
- Rivers above the bay (Petaluma, Napa): left out for now (Krishna, 2026-12-21).
- DMARC is strict (`p=reject`) because no mail is sent from fishtopo.com: loosen it before ever sending.

Flaws in the map: [KNOWN-ISSUES.md](KNOWN-ISSUES.md).

## Credentials expiry log
| Credential | Expires |
|---|---|
| GitHub fine-grained PAT `fishtopo-push` (kdole/fishtopo: Contents RW, Workflows RW; macOS Keychain) | 2027-12-13 |
| R2 API token `fishtopo-publish` (Object Read & Write, bucket `fishtopo-data`; Keychain service `fishtopo-r2`) | 2027-12-17 |
| Cloudflare API token `fishtopo-deploy` (Workers Scripts: Edit; GitHub environment `production` secret `CLOUDFLARE_API_TOKEN`) | 2027-12-17 |
