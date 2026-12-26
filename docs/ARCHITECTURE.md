# FishTopo — Architecture

_As built. How each part works: [pipeline](architecture/pipeline.md) · [publishing and deploying](architecture/publishing.md) · [app](architecture/app.md). What must stay true for security: [SECURITY.md](SECURITY.md)._

## Overview

```
 sources (data-sources.md) ──▶ pipeline/  (Python + GDAL, run by hand on a local machine)
                                 fetch → normalize → datum (→ MLLW) → merge → mask
                                 → derive (hillshade, bands, contours, DEM) → tile → publish
                                        │
                                        ▼
               Cloudflare R2, public at https://data.fishtopo.com (CORS, Range)
                 tiles/<region>/<build-id>/{*.pmtiles, land.geojson, manifest.json}  (immutable)
                 tiles/<region>/manifest.json  (60 s: points at the current build, ADR-042)
                                        ▲  HTTP range requests (pmtiles protocol)
                                        │
               app/ (Vite + MapLibre GL JS) on a Cloudflare Worker (static assets + live location relay) → https://fishtopo.com
               later: same build in Capacitor (iOS/Android), PMTiles stored on-device
```

The bathymetry pipeline is a **batch build** run when sources or styling change, not a schedule. Later
recurring jobs (tide predictions, ENC updates) can use GitHub Actions.

## Layout
- `pipeline/src/fishtopo/`: `cli.py` (commands), `build.py` (the merge, block by block), one module per later step or layer, `sources/` (one module per data source). Data in `pipeline/data/` (gitignored): `raw/<source>/`, `work/<region>/`, `out/<region>/`.
- `app/src/`: `main.ts` (map, layers, tap for depth), `lib/` (logic without the page, with tests), `ui/` (what's on screen). `app/worker/`: the live location relay. `app/scripts/`: browser and build checks.
- `styles/ramps/depth-ft.txt`: the depth bands, read by the pipeline and the app.
- Every module says what it does at its top, so there is no file list to keep here.

## Secrets
R2 credentials (ADR-042): bucket-scoped API token's access key id and secret, and the account id, in the macOS Keychain, service `fishtopo-r2`, accounts `access-key-id`, `secret-access-key`, `account-id` (or env `FISHTOPO_R2_ACCESS_KEY_ID`, `FISHTOPO_R2_SECRET_ACCESS_KEY`, `FISHTOPO_R2_ACCOUNT_ID`). `publish.credentials` reads them with `security find-generic-password … -w`; never logged. App deploy token: GitHub environment `production` secrets only, main branch only (ADR-043). Expiry in PROGRESS's credentials log.
