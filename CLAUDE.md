# FishTopo

Offline-capable boating/kayak map for the California coast from Cape Mendocino to Point Sur, including SF Bay (ADR-020). Killer feature: high-resolution
shaded-relief bathymetry for fishing. Also nav aids, MPAs, marks with GPX, measuring, a land map and live location sharing. Later: iOS and Android apps, offline areas, tracks,
launch spots, tides/currents. Served at https://fishtopo.com. Single developer (Krishna); used by others too (ADR-048).

## Start / end of every session
- Read `docs/PROGRESS.md` first. Before working in `pipeline/` or `app/`, read that folder's `CLAUDE.md` (commands and gotchas; it loads by itself only once a file there is read).
- Before ending, update `docs/PROGRESS.md`: a short current-state page, at most ~80 lines. Finished work gets one line; its details go in the ADR or commit message. Move older lines to `docs/archive/`.
- Any non-trivial choice (library, format, data product, datum, infra) → add an entry to `docs/DECISIONS.md`, and to its index.
- If a decision causes problems, say so and propose superseding it; Krishna wants decisions re-opened rather than worked around.

## Where things live (each fact in one place; elsewhere, link to it)
| Doc | Holds |
|---|---|
| `docs/PLAN.md` | goals, phases as checklists, risks |
| `docs/ARCHITECTURE.md` | how the system works (as built): overview; details in `docs/architecture/` `pipeline.md`, `publishing.md`, `app.md` |
| `docs/SECURITY.md` | what must stay true for security, and the check that guards each rule |
| `docs/DECISIONS.md` | why: one ADR per choice; supersede, never rewrite. Too long to read whole: use its index |
| `docs/data-sources.md` | facts about each source: URLs, resolution, CRS, vertical datum, **licence**, coverage, quirks |
| `docs/PROGRESS.md` | current state, recent work, next steps, **open questions**, credential expiry (older log: `docs/archive/`) |
| `docs/KNOWN-ISSUES.md` | flaws in the map not fixed yet, with positions |
| `pipeline/CLAUDE.md`, `app/CLAUDE.md` | commands and gotchas for that part |
| `pipeline/config.yaml` | region bboxes, source priority, zooms, contour intervals (the docs don't repeat the numbers) |

## Layout
- `pipeline/` — Python + GDAL batch build: fetch → normalize → MLLW → merge → mask → derive → tile → publish
- `app/` — Vite + TypeScript + MapLibre GL JS (PMTiles over HTTP range requests); later Capacitor for iOS/Android
- `styles/` — depth color ramps, shared by pipeline and app

## Check before calling a change done
| Changed | Run |
|---|---|
| any Python | in `pipeline/`: `uv run pytest`, `uv run ruff check .`, `uv run ruff format --check .` (also in CI on push) |
| the merge (`cache.MERGE_CODE`, sources, merge settings) | the above; copy `data/work/<region>/` aside, rebuild a small region, `notebooks/compare_dem.py`, `notebooks/block_seams.py`. A new module that shapes the merge goes into `cache.MERGE_CODE` |
| relief, contours or other tiles | the above; `notebooks/compare_tiles.py` (`--dem` for depths) and look at them with `notebooks/preview.py` |
| any app code | in `app/`: `npm run typecheck`, `npm test`, then `npm run smoke` and `npm run smoke:tools` in Chromium and with `--browser webkit` |
| an outside host, worker, inline script, header, or what's read from the address | also `npm run build && node scripts/check-build.mjs && npm run smoke:security` |
| start-up, base map, first visit | also `npm run smoke:launch` |
| live sharing (`lib/live.ts`, `ui/live*.ts`, `worker/`) | also `npm run build && npm run smoke:live` |
| depth-tile or land-tile loading | also `node scripts/requests.mjs` |
| anything a rule in `docs/SECURITY.md` covers | the check named there |

Say which checks ran and which didn't.

## Ask Krishna first
- `git commit` and `git push` (pushing app changes to main starts a deploy, which Krishna then approves on GitHub, ADR-075).
- `fishtopo publish` (also `--rollback`) and `fishtopo prune --delete`: they change the live data. Also anything else that changes Cloudflare, R2 or GitHub settings.
- `.claude/settings.json` asks before the publish, delete and deploy commands. Pushes don't prompt: auto mode is told (in `~/.claude/settings.json`) to block one Krishna didn't ask for. Both catch slips, not every way to write a command: the rule is this list.

## Gotchas
- Use absolute paths in Bash (`/Users/krishna/Documents/code/fishtopo/...`); the working directory persists between calls.
- Run shell loops that rely on word splitting with `bash -c`; the default shell is zsh.
- Never print secret values; only check whether they're set.

## Conventions
- Internal units: metres, **elevation positive up relative to MLLW** (depth negative). Feet only in the UI and contour labels.
- Coordinates in the UI: degrees and decimal minutes via `app/src/lib/coords.ts` (ADR-047); decimal degrees everywhere else.
- Never hard-code bboxes or source priorities: read `pipeline/config.yaml`.
- Never commit downloaded data, rasters, tiles, or credentials.
- The app and every published tileset say "Not for navigation".
