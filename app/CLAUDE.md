# App: commands, gotchas, conventions

How it works: `docs/architecture/app.md`; deploying: `docs/architecture/publishing.md`; security rules: `docs/SECURITY.md`. Run everything from `app/`.

## Commands
- `npm run dev` → http://localhost:5173 (serves `pipeline/data/out` at `/data/`) · `npm test` · `npm run typecheck`
- Phone on the same Wi-Fi: `npm run dev -- --host`, then open the printed network URL.
- With the dev server running: `npm run smoke:tools` (measure, marks, tracks, folders, GPX, recording, sun) and `npm run smoke -- [--url …] [--screenshot f.png --zoom 16 --center=-122.5175,37.5975]`; both also with `--browser webkit`. `smoke:tools` in six parts side by side: `-- --part tools`, `library`, `record`, `trips` (GPS after a lock, reminders, trim), `view` and `water` (temperature, from made-up files); at most two browsers at once (four time out).
- Production build under its real headers (ADR-071; port 5174):
  - `npm run build && node scripts/check-build.mjs && npm run smoke:security` (~15 s)
  - `npm run smoke:launch` (ADR-072): first visit, and the map with OpenFreeMap cut off
  - `node scripts/serve-dist.mjs` serves that build for the other smoke tests
- Live location (ADR-082): `npm run build && npm run smoke:live` (~2 min, port 5174: relay and two simulated boats; ~1 min side by side with `--browser chromium` and `--browser webkit --port 5173`). By hand on the dev server: also `npm run live` (relay on port 8787; needs a `dist/`). Both use wrangler from `app/deploy`: `npm ci --ignore-scripts --prefix deploy` once.
- `node scripts/requests.mjs [--url …]` (~45 s): data requests of a restless phone user, Photo and Topo (ADR-076).
- `node scripts/make-images.mjs`: icons and link preview. `node scripts/landmap-shots.mjs OUT_DIR`: land map screenshots.
- Deploy: push to main, then Krishna approves the run on GitHub (Actions → Cloudflare Worker, ADR-043, ADR-075). Pushing app changes is outward-facing: **ask Krishna first**.

- iOS app (ADR-106), in `app/native/`: `npm ci --ignore-scripts` once; `npm run build` in `app/`, then `npm run sync` and `npm run open` (Xcode) in `app/native/`; `npm test` there checks the test page's sums. If `xcodebuild` asks for Xcode: `export DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer`. Compile only: `xcodebuild -quiet -project ios/App/App.xcodeproj -scheme App -destination 'generic/platform=iOS' -derivedDataPath ../../pipeline/data/scratch/ios-build CODE_SIGNING_ALLOWED=NO build`.

## Gotchas
- `?region=` and `?data=` work only on the dev server (ADR-071). `?land=topo|photo|plain` overrides the saved land map everywhere.
- MapLibre GL JS 6: no default export (use named imports), and the worker URL must be set (`setWorkerUrl(workerUrl)` with `?url` import) or Vite breaks it. Generate icons with `map.setMissingStyleImageResolver`, not the `styleimagemissing` event (too late: icons stay missing).
- Cross-origin fetches to `data.fishtopo.com` must send only headers the R2 CORS policy allows (`pipeline/r2-cors.json`): no `cache:` modes on `fetch` (Safari adds `Cache-Control`, the preflight gets 403, "Load failed"). Check app changes with `npm run smoke -- --browser webkit` too.
- The smoke test taps a fixed point (−122.515, 37.600); with `--center`/`--zoom` keep it on screen and clear of the buttons on the right, or the readout wait times out. The full area opens at z6.8, too far out for that tap: pass `--zoom 13 --center=-122.5175,37.5975` (also for `?region=` copies of other stages).
- If port 5173 is taken, Vite moves to 5174: pass `--url http://localhost:5174/…` to `npm run smoke`.
- Run `smoke:security` and `smoke:launch` on their own: they timed out with six runs at once. On the live site, wait a few minutes after a deploy, and turn off Cloudflare's rate limiting rule for `/live/` while `smoke:live` runs (then on again; Krishna).
- No test here has iOS's touch scrolling: changes to sheets need a look on a real iPhone.

## Conventions
- TypeScript strict, `npm`, no UI framework unless a decision says otherwise.
- Logic that doesn't need the page goes in `src/lib/` with a test beside it.
