# Decisions (ADR log)

Format: number, date, status (Proposed / Accepted / Superseded by N), context, decision, consequences.
Append new entries; don't rewrite old ones — supersede them.

---

## ADR-001 — Monorepo: pipeline/, app/, styles/
**2026-12-10 · Accepted** (Krishna's brief)
**Context:** One developer; the pipeline and the app share color ramps, zoom ranges, and tile layouts.
**Decision:** One repo with `pipeline/` (Python + GDAL), `app/` (Vite + MapLibre GL JS, later Capacitor), `styles/` (MapLibre style + ramps), `docs/`.
**Consequences:** Ramps and style live in one place and are used by both sides.

## ADR-002 — Static PMTiles, no tile server
**2026-12-10 · Accepted** (Krishna's brief)
**Context:** Tiles change only when sources or styling change. Offline use needs whole-region files.
**Decision:** All layers ship as PMTiles archives; the app reads them with HTTP range requests (`pmtiles` JS protocol) online, and from on-device files offline.
**Consequences:** No backend; immutable, cacheable files. One file per layer per region doubles as the offline download unit.

## ADR-003 — Host tiles on Cloudflare R2 under versioned keys
**2026-12-10 · Accepted** (storage: Krishna's brief) / **Proposed** (key layout)
**Context:** Same reasoning as TunaTemp ADR-002: no egress fees, custom domain, CORS.
**Decision:** Bucket served at `data.fishtopo.com`. Keys `tiles/<region>/<build-id>/<layer>.pmtiles`, immutable; `manifest.json` (short TTL) points at the current build. CORS must allow `Range` and expose `Content-Range`, `ETag`.
**Consequences:** Rebuilds never invalidate cached tiles; old builds can be pruned by lifecycle rule.

## ADR-004 — All elevations on MLLW, converted before merging
**2026-12-10 · Accepted** (datum: Krishna's brief) / **Proposed** (method)
**Context:** The three sources are published on NAVD88 (to verify per file). Charts and anglers use MLLW. Merging grids on different datums makes seams.
**Decision:** Convert each source to MLLW per pixel using NOAA VDatum grids (NAVD88 → LMSL → MLLW, regional GTX grids) before merging. Check against NOAA tide-station datum sheets. Elevation positive up; depth is negative.
**Consequences:** Depths match NOAA charts and tide predictions. VDatum grids must cover the offshore extent; where they don't, fall back to the nearest station offset (record where).
**Update 2026-12-10 · Accepted for Phase 1:** `vdatum.noaa.gov` refuses automated downloads (403), and on the outer coast the shift is tiny: MLLW is +0.013 m above NAVD88 at Pillar Point (9414131) and +0.018 m at San Francisco (9414290). Phase 1 uses a constant offset interpolated between those two stations by latitude (≈ 0.015 m at Pedro Point), set in `config.yaml`. VDatum grids (Krishna downloads the CAsfbay package in a browser) are required before any SF Bay interior data is merged (Phase 2), where the shift varies much more.
**Update 2026-12-13 (ADR-020):** Phase 1 applies one offset at the region's centre latitude. For Cape Mendocino → Point Sur that's wrong: the offset must be per pixel, interpolated along the coast between more open-coast stations (e.g. North Spit 9418767, Arena Cove 9416841, Point Reyes 9415020, Monterey 9413450, values to fetch from the CO-OPS datums API), with VDatum grids inside bays (Humboldt, Tomales, SF Bay, Elkhorn Slough) where they cover. VDatum packages for the region are manual browser downloads.

## ADR-005 — Track licence per source; per-pixel source raster
**2026-12-10 · Proposed**
**Context:** Brief says CSMP is non-commercial. A first search (2026-12-10) found the SF-area DS 781 bathymetry records marked US public domain, so the restriction may apply to specific (CSUMB-produced?) datasets: to confirm.
**Decision:** `data-sources.md` has a licence row per source; nothing publishes from an unverified source. The merge writes a source-ID raster so a "commercial-safe" build can drop restricted sources and refill from the next priority.
**Consequences:** Small extra raster; licence status is never guesswork.
**Update 2026-12-10 · Accepted:** FishTopo is personal use (Krishna), so non-commercial terms don't block anything now. CSMP Offshore of Pacifica's own metadata says public domain, with a request to credit USGS and the CSUMB Seafloor Mapping Lab and to share derived products with USGS (data-sources.md). Credits go in the app's attribution.

## ADR-006 — Working CRS NAD83(2011) / UTM 10N (EPSG:6339)
**2026-12-10 · Superseded same day** (see update below)
**Context:** Merging, hillshade and contouring need a metric, conformal grid with square pixels. The region is all in UTM 10.
**Decision:** Normalize every source to EPSG:6339 at native resolution; reproject to EPSG:3857 only at tiling.
**Consequences:** One reprojection per source plus one at tiling. NAD83(2011) vs WGS84 (~1 m) is accepted for Phase 1 (below a pixel at z16).
**Update 2026-12-10 · Accepted:** use **EPSG:26910 (NAD83 / UTM 10N)** instead: it is the native CRS of both CSMP and BlueTopo, so normalizing needs no datum transform (PROJ has no exact NAD83 → NAD83(2011) path without NADCON5 grids, and the shift here is < 1 m). Value in `config.yaml` `work_crs`.

## ADR-007 — Mixed resolution: 1 m in the bay DEM's footprint, 2 m elsewhere
**2026-12-10 · Proposed**
**Context:** Upsampling all of the coast to 1 m quadruples size and adds no detail; downsampling the bay loses detail.
**Decision:** Merge per resolution zone; raster tiles go to z17 where 1 m data exists and z16 elsewhere (MapLibre overzooms). Confirm in Phase 1 by looking at it.
**Consequences:** Max zoom varies by area; the pyramid builder must handle it.

## ADR-008 — Ship a DEM tileset alongside the baked relief
**2026-12-10 · Accepted** (Krishna: build both, decide from measurements)
**Context:** Baked RGB relief (what the brief asks for) looks best and is simplest. MapLibre GL JS 5.x can also draw multidirectional hillshade and color relief on the client from a `raster-dem` source, which enables tap-to-read depth, adjustable color ramps, ft/fathom switching, and later tide-adjusted depth (like TunaTemp ADR-010's client-side coloring).
**Decision:** Phase 1 builds both `bathy-relief.pmtiles` (baked WebP) and `bathy-dem.pmtiles` (Terrarium PNG), compares look, size and phone performance, then picks the default (or keeps DEM for readout only).
**Consequences:** Small extra build step; the choice is made from measurements, not guesses.
**Update 2026-12-10 (measured, Pedro Point, 21 km², z10–16):** relief 0.15 MB (0.007 MB/km², WebP q85); DEM 1.3 MB (0.06 MB/km², Terrarium lossless WebP rounded to 1/32 m, land capped; 0.2 MB/km² as raw-precision PNG). Look at z16: pre-rendered has the stronger, smoother relief (per-zoom gdaldem hillshade); device-drawn has crisper bands but flatter relief (MapLibre's `hillshade-exaggeration` tops out at 1). Both are in the app for Krishna to compare on a phone. The DEM tiles stay either way: they power the tap-for-depth readout.
**Update 2026-12-13:** Settled by ADR-026: pre-rendered only; the DEM tiles are kept at one zoom for the readout. (The tiles had been written as PNG, not the lossless WebP measured here; fixed.)

## ADR-009 — Phase 1 region: Pedro Point → Mori Point
**2026-12-10 · Accepted** (Krishna: start smaller, Pedro Point and just north/inshore of it)
**Context:** A small area makes each full build take seconds to minutes, so styling and merge rules can be iterated quickly. Pedro Point's reefs, Linda Mar Bay and Rockaway are kayak water with a seam between CSMP and BlueTopo's inshore data, so the hard parts are all present.
**Decision:** Region `pedro-point` in `pipeline/config.yaml` (≈ 4.5 × 4.7 km). The SF Bay 1 m DEM doesn't reach this far, so Phase 1 merges two sources (CSMP 2 m, BlueTopo 4 m).
**Consequences:** The bay DEM and VDatum grids move to Phase 2. Tile-size numbers from Phase 1 are scaled per km² for the budget (ADR-015).

## ADR-010 — Merge priority by survey quality, not only by source
**2026-12-10 · Proposed; priority order superseded by ADR-018; ranking method generalized by ADR-019; feathering superseded by ADR-021/022; low-confidence handling superseded by ADR-022** (from the Phase 0 coverage plot)
**Context:** In the Phase 1 box, CSMP covers 93 % of the water. BlueTopo is 4 m, built from many surveys: 2009 NOAA multibeam and 2014/2016 lidar (good), NOAA chart-derived surfaces (rough), and 1929–34 lead-line surveys with interpolation between soundings (54 % of the box's water, mostly offshore; smooth and wrong in detail). Where CSMP and modern BlueTopo overlap they agree (median −0.08 m, IQR −0.21…+0.02 m).
**Decision:** Priority (high → low): CSMP 2 m → BlueTopo modern (survey ≥ 1990, not `.interpolated`) → BlueTopo chart/generalized → BlueTopo pre-1990/interpolated. The class comes from BlueTopo's contributor band + RAT. Feathering only across class boundaries, never into nodata.
**Consequences:** The source-class raster can later drive a "low confidence" overlay. Rules live in `config.yaml`.
**Update 2026-12-10:** The first render showed triangular facets in BlueTopo's chart-derived surface next to Pedro Point (a TIN interpolated between chart soundings), and multidirectional hillshade made them look like real structure. Chart and old classes are now Gaussian-smoothed (σ 20 m, `smooth_sigma_m` in `config.yaml`) before merging, so they read as plain slopes. Better data there comes from the native lidar/multibeam (PLAN Phase 2).
**Update 2026-12-10 (as built):** Splitting BlueTopo into one merge layer per class (or per contributing survey) and feathering between them left seam lines and round bumps (sparse 1929 sounding pixels each became a disc). BlueTopo is already one surface merged by NOAA, so it is now **one merge layer** below CSMP, cleaned in place (`build.bluetopo_surface`): (1) where the class is chart/old, blend toward a σ 20 m smoothed surface, ramping in over `feather_m` from modern data; (2) blur ±10 m across seams between contributing surveys; (3) survey fragments < 200 m² join the survey around them. CSMP loses 4 m along its edges (noisy edge-of-swath pixels) before feathering into BlueTopo. The merge's lower surface is extended past its edge with a Gaussian-weighted fill, so layers that only touch still blend. Parameters in `config.yaml`. Result at z16 around Pedro Point: no visible seams, facets or bumps.

## ADR-011 — Land mask from OSM land polygons
**2026-12-10 · Proposed** (Krishna: mask land, unsure which shoreline)
**Context:** Land is drawn by the base map's own layer, so the bathymetry must stop where the base map's coastline is; otherwise slivers or overlaps show. The base map is built from OpenStreetMap (ADR-013). NOAA's CUSP shoreline (MHW) is closer to the chart's shoreline but wouldn't line up with the base map's land.
**Decision:** Mask with OSM land polygons (osmdata.openstreetmap.de, split, WGS84), buffered seaward by ~0 m and tuned visually. Keep data inside the water polygon even where elevation is above MLLW (drying areas).
**Consequences:** ODbL attribution (already needed for the base map). Revisit if OSM's coastline is visibly off against the relief at Pedro Point.
**Update 2026-12-10 · Accepted (as built):** Instead of the large land-polygons download, the build fetches `natural=coastline` ways for the padded bbox from Overpass and builds the land polygon itself (open ways split the box, land on the left; closed ways are islands). The app draws that same polygon over the bathymetry in the base map's background colour, so the coast matches the mask exactly. Matches the base-map coastline at Linda Mar and Pedro Point by eye.
**Update 2026-12-13 (ADR-020):** Overpass per box doesn't scale to the whole coast. Switch to the OSM land-polygons download (osmdata.openstreetmap.de, split, WGS84), cut per processing block.

## ADR-012 — Depth style: chartplotter-style bands, fine in 0–100 ft
**2026-12-10 · Proposed** (Krishna: feet; bands OK if fine variation still shows; safer to look like Navionics; most attention 0–100 ft, then to 300)
**Context:** Anglers are used to commercial chartplotter maps: shallow water in deeper blues fading to pale blue/white offshore, with stepped colour bands, contours and soundings. Bands make a depth readable at a glance; hillshade keeps the fine structure visible inside each band.
**Decision:** Our own palette in that familiar convention (not a copy of any product's palette): stepped bands, darkest blue at the shoreline lightening with depth; band edges every 5 ft to 30 ft, 10 ft to 100 ft, 25–50 ft to 300 ft, one colour beyond. A slight gradient within each band, and multidirectional hillshade blended over everything. Ramp in `styles/ramps/depth-ft.txt`, tuned by eye in Phase 1.
**Consequences:** One ramp file feeds both the baked tiles and the app legend; with the DEM tiles (ADR-008) the bands could become user-adjustable later.
**Update 2026-12-11:** The hillshade part (multidirectional) is superseded by ADR-017; the bands are unchanged.
**Update 2026-12-13:** The colours (dark blue → white) are superseded by ADR-023 (spectral, red at the shoreline); the band edges are unchanged.

## ADR-013 — Base map: OpenFreeMap now, Protomaps extract for offline
**2026-12-10 · Accepted** (Krishna: my call)
**Context:** Phase 1 needs land, roads and place names online; Phase 3 needs them offline in one file. OpenFreeMap is free, keyless and already used in TunaTemp. A Protomaps basemap extract for the region is a single PMTiles file, so it can be stored on the phone.
**Decision:** OpenFreeMap style in Phase 1–2; switch to a Protomaps extract (self-hosted on R2) in Phase 3.
**Consequences:** Both are OSM-based, so the land mask (ADR-011) lines up with either.

## ADR-014 — Infra: public GitHub repo, Cloudflare Pages, R2 at the end of Phase 1
**2026-12-10 · Accepted** (Krishna: public repo; fishtopo.com is on Cloudflare; Pages and bucket timing my call)
**Decision:** Public repo `fishtopo`. App on Cloudflare Pages (same account as R2 and DNS; one place for headers and caching). Develop against local files; create the R2 bucket (`fishtopo-data`, `data.fishtopo.com`, CORS with Range) when Phase 1 is ready to look at on a phone.
**Consequences:** Nothing hosted until there's something worth hosting. Everything committed, docs included, is public.

## ADR-015 — Offline size budget
**2026-12-10 · Proposed** (Krishna: "whatever's reasonable for a semi-chunky app")
**Decision:** Target ≤ 500 MB for the full SF Bay + coast region (all layers, including the offline base map), with a lower-zoom "lite" download if that's exceeded. Phase 1 measures MB/km² per layer and zoom to check it.
**Consequences:** Max zoom and WebP quality get chosen from measurements.
**Update 2026-12-10:** Phase 1 rates scaled to ~4,700 km² (SF Bay + coast, Bodega → Pillar Point, ~20 nm out): relief ~35 MB, DEM ~280 MB, contours ~10 MB → ~330 MB before the base map. Inside budget; Pedro Point is shallow and detailed, so offshore will likely be cheaper per km².
**Update 2026-12-11:** With ADR-017 (stronger shading, relief to z17) relief is 1.04 MB for Pedro Point (0.049 MB/km², z17 = 68 %) → ~230 MB scaled, ~520 MB total before the base map: just over budget. Re-measure on an offshore block in Phase 2; if still over, drop z17 from the offline download (online only, offline overzooms z16) or lower its WebP quality.
**Update 2026-12-13:** With the NOAA 2009 multibeam (ADR-018), Pedro Point relief is 1.84 MB (z17 1.30 MB): the sharper data compresses worse. Scaled naively that's ~400 MB of relief alone, but most of the full region is deeper and has no 1 m survey, so re-measure on an offshore block before deciding.
**Update 2026-12-13 (encoder effort):** Relief WebP now uses `method` 4 instead of 6 (`tiles.relief_webp_method`): 13× faster to encode (z17: 24 s → 1.8 s), tiles 2.4 % bigger, same quality (PSNR 40.98 vs 40.95 dB on Pedro Point z17). Worth flipping back to 6 for a final publish if size gets tight.
**Update 2026-12-13 (ADR-020):** The target is now Cape Mendocino → Point Sur (~17,000 km², ~3.6× the SF Bay + coast area this budget was set for). One download for all of it won't fit 500 MB. Offline becomes area packs the user picks (e.g. SF Bay, Pacifica–Half Moon Bay, Monterey Bay), each within the 500 MB budget; the online map covers everything. Pack boundaries follow processing blocks. Phase 3 designs the pack picker.

## ADR-016 — Render raster tiles per zoom in Python, write PMTiles directly
**2026-12-10 · Accepted**
**Context:** The planned route (one RGB GeoTIFF → GDAL MBTiles with overviews → `pmtiles convert`) has two problems: (1) a hillshade computed once at 2 m and then averaged down goes grey and noisy at low zooms, and (2) Terrarium-encoded DEM pixels can't be averaged for overviews (averaging the encoded bytes gives wrong elevations).
**Decision:** For each zoom, warp the float DEM (average) onto that zoom's whole-tile Web-Mercator grid, then render (bands × `gdaldem hillshade -multidirectional` with a per-zoom z-factor, or Terrarium encoding), cut 256 px tiles and write them with the `pmtiles` Python writer. Contours still use `gdal_contour` + tippecanoe.
**Consequences:** Correct hillshade and DEM at every zoom; the whole region is held in memory per zoom, which is fine for Phase 1 (21 km²) but must be chunked by tile blocks before Phase 2's ~4,700 km².
**Update 2026-12-11:** Hillshade lighting and the relief's extra zoom are now set by ADR-017 (bilinear instead of average past the data's zoom).
**Update 2026-12-13 (ADR-020):** Chunking now covers the whole pipeline, not just the tiler: each processing block runs normalize → merge → tiles with an overlap margin.

## ADR-017 — Relief: one NW light, stronger shading, one zoom past the data
**2026-12-11 · Accepted** (Krishna, after a phone look: "a great start", but less fine detail than Navionics, which has no coverage we lack)
**Context:** Shading the raw 2 m CSMP grid directly shows rocks and sand ridges that our tiles flattened. The merge kept that detail; the rendering lost it: multidirectional light (four lights average out small slopes), z-factor 3 at 85 % strength under the colour bands, and 256 px tiles ending at z16, which a 2–3× phone screen magnifies at close zoom. WebP q85 made no visible difference.
**Decision:** `gdaldem hillshade` with a single light from 315° at 35° altitude, z-factor 5 at the data's zoom, strength 1. The z-factor grows by 1.3 per zoom out (was 1.5; more made the survey-line streaks dominate at z13–14). Relief gets one zoom past the data (`relief_max_zoom`, z17 here), with the DEM bilinear-interpolated there instead of averaged; the DEM and contour tiles stay at the data's zoom. The device-drawn mode uses MapLibre's `basic` hillshade with the same light. Settings in `pipeline/config.yaml`; `multidirectional: true` brings back the old look.
**Consequences:** Rock texture and sand ridges show clearly at z15–17. Survey-line streaks and fine noise in the CSMP data show too. Relief tiles are ~7× bigger (ADR-015 update). Device mode stays flatter than pre-rendered (MapLibre's exaggeration tops out at 1). The smooth faceted inshore patches (chart-derived BlueTopo) are a data limit, fixed by the Phase 2 inshore sources.
**Update 2026-12-13:** The light direction (NW, 315°) is superseded by ADR-023 (NE, 45°); altitude, z-factor and strength are unchanged.

## ADR-018 — NOAA 2009 multibeam (native BAGs) above CSMP in the merge
**2026-12-13 · Accepted** (Krishna: "make NOAA first and rebuild"). Supersedes ADR-010's priority order; ADR-010's BlueTopo clean-up still applies.
**Context:** Navionics shows soft-bottom texture our map lacks, with sand features in other places, so it uses another survey. The CSUMB files Krishna has are the same survey as CSMP. NOAA H12113/H12110 (July–August 2009 multibeam, 1 m shallower than ~20 m, 2 m deeper, MLLW) were already in BlueTopo but resampled to 4 m and ranked below CSMP. Their native BAGs cover 61 % of the `pedro-point` water (north of Pedro Point only). Against CSMP: depths agree (median −0.04 m); sand edges have moved; fine-scale relief is ~4× CSMP's and mostly survives at 2 m, so CSMP's 2 m grid is smoothed. The texture is patchy and stops at sediment edges, so it's real (data-sources.md).
**Decision:** New source `noaa_bag`. Each BAG is downloaded whole, cropped to the region grid + 200 m, and deleted. Each grid is despiked at native resolution (`noaa_bag.despike`: local-median outliers above max(0.3 m, 6 × local robust spread)), averaged onto the 2 m region grid, and blended with the others in config order (1 m before 2 m, 10 m feather). Holes ≤ 25 px are filled. Priority (high → low): NOAA BAG → CSMP → BlueTopo. Each source declares its vertical datum; NOAA is already MLLW, so it isn't shifted. `source_class.tif` code 5 = NOAA BAG. The region grid stays at 2 m.
**Consequences:** At z16, sand texture and the 2009 sand edges show north of Pedro Point; no visible step where NOAA meets CSMP (60 m feather). NOAA 56 %, CSMP 30 %, BlueTopo 14 % of the water. Relief tiles grow 1.04 → 1.84 MB (ADR-015 update). The faceted strip against the rocks at Pedro Point is still BlueTopo chart fill: neither survey reaches it. A 1 m region grid would keep the rest of the 1 m detail, at about 4× the tile size: not done.

## ADR-019 — Rank surveys, not products; check native data before choosing
**2026-12-13 · Accepted** (Krishna asked how we ended up preferring the weaker source). Generalizes ADR-010 and ADR-018.
**Context:** Phase 0 ranked CSMP (2 m) over BlueTopo (4 m) by the products' grid size. BlueTopo's contributor table already showed NOAA 2009 multibeam, recorded natively at 1–2 m, behind 61 % of the water; it was filed as an inshore gap-filler, not as a rival to CSMP. The CSMP–BlueTopo cross-check (median −8 cm) tested datum agreement, not detail. After the first phone look, the missing detail was blamed on rendering alone, checked only against CSMP. Navionics, using the 2009 survey, showed what we were missing (ADR-018).
**Decision:** (1) For every area, list the surveys behind every product (BlueTopo's contributor band + RAT is the index), with date, method (multibeam / lidar / lead line / chart), native resolution and where the native data lives. (2) Fetch the best native data and compare it with the alternatives before setting priority: datum agreement and detail (high-pass relief, hillshade crops of rock and of sand). (3) Merge priority comes from survey attributes (method, native resolution, date), with per-source overrides in `config.yaml` only where a comparison justifies them. (4) When a reference chart (Navionics, NOAA ENC) shows detail or features we lack, assume better data exists until shown otherwise.
**Consequences:** Phase 2a builds survey discovery from BlueTopo and fetchers for NCEI BAGs and Digital Coast lidar; `priority` in config becomes rules plus overrides. More downloads per area (download → crop → delete keeps disk use flat).

## ADR-020 — Target region: Cape Mendocino → Point Sur; pipeline works block by block
**2026-12-13 · Accepted** (Krishna: "Mendocino to Point Sur"). Replaces the earlier target "SF Bay + nearby coast" (PLAN, ADR-015).
**Context:** The coast from Cape Mendocino (~40.4° N) to Point Sur (~36.3° N), with SF Bay and ~20 nm offshore, is ~17,000 km², ~800× Phase 1. At 2 m that's ~4×10⁹ pixels, ~34 GB per float64 array. Phase 1 holds the whole region in memory in every step, defines regions as lon/lat boxes (mostly land or open sea along a diagonal coast), applies one MLLW offset at the region's centre latitude, names sources by hand, and fetches the coastline from Overpass per box. The local disk has ~25 GB free.
**Decision:**
- Every step from normalize to tiles runs per processing block (a few km, aligned to the region grid and to tile boundaries), with an overlap margin wider than the merge feather, the BlueTopo smoothing and the hillshade kernel; results are cut back to the block before writing. Blocks build independently and can be rebuilt one at a time. This extends ADR-016's chunked tiler to the whole pipeline.
- A region is a polygon (coastline buffered to the offshore limit, plus bays), not a box; blocks outside it are skipped. Sub-regions (bay, south coast, north coast) build in stages (PLAN 2b).
- NAVD88 → MLLW per pixel (ADR-004 update).
- Survey discovery and ranking per ADR-019.
- Land mask from the OSM land-polygons download (ADR-011's original plan).
- Builds run on an external disk or a cloud runner; raw downloads are cropped per block and deleted; work files are deleted after each block's tiles are written.
- Offline downloads are area packs (ADR-015 update).
- Working CRS stays EPSG:26910: the whole region is in UTM zone 10 (ADR-006). All of California would need a per-region CRS (zone 11 east of ~120° W) and VDatum packages for southern California; not planned.
**Consequences:** A restructured build (Phase 2a), proved on `pedro-point` (same output) and one more small region before growing. Build time grows from minutes to hours per full region, but stays minutes per block. The tile and size numbers measured on Pedro Point are a poor guide for the deep offshore, so each stage re-measures.

## ADR-021 — Feather outside the better layer, by the extended difference
**2026-12-13 · Accepted; correction field superseded by ADR-022** (Krishna: rock ridges near shore in the cove north of Pedro Point show in CSUMB's images but are blank on the map). Supersedes ADR-010's feathering (the merge ramped each layer in from its own edge).
**Context:** The old merge gave a higher-priority layer a weight rising 0 → 1 over 60 m inward from its edge. Near shore, a survey's edge is where the reefs and ridges are, and the layer below there is BlueTopo's smoothed chart fill. Measured on CSMP: the map kept 43–55 % of CSMP's fine relief within 40 m of its edge, and the ridges in the cove became a pale smear. Blending toward the higher surface extended past its edge instead left a crack along every edge: a smoothed extension sits off the edge value by slope × smoothing width.
**Decision:** Each layer is used unchanged everywhere it has data (after `erode_edge_m`). Outside it, within `feather_m`, the lower surface is shifted by w × D: D is the difference (higher − lower) measured where both exist and extended outward by Gaussian-weighted fill, and w falls 1 → 0 with distance from the edge. Slopes cancel in the difference, so the edge stays continuous. To measure D where layers only touch, the lower surface is first extended under the higher one. Nothing is feathered into nodata (`merge.feather_merge`, tests in `test_merge.py`).
**Consequences:** Full survey detail up to the survey's edge (detail ratio 1.00 from 10 m in); the near-shore ridges show. The lower layer absorbs the transition, so chart fill bends toward the survey within 60 m of it. A faint line remains where a rough survey edge meets smooth fill (the difference has short-scale texture the extension doesn't carry); a narrow inner taper (~4 m) would soften it if it bothers on a phone. The NOAA/CSMP boundary shows as a change of texture (different surveys and dates), no step.

## ADR-022 — Seams and low-confidence areas by spline solves
**2026-12-13 · Accepted** (Krishna, phone look after ADR-021: noticeable seams at many survey boundaries with intermittent black pixels; the filled area north of Pedro Point showing as a large polygon; an artefact along the beach at the north end of Linda Mar). Supersedes ADR-021's correction field and ADR-010's low-confidence ramp; ADR-021's "use each layer unchanged up to its edge" stands.
**Context:** Three causes, found by profiling the merged DEM against each source:
1. *Seams:* ADR-021 extended a smoothed difference past each edge. The real difference varies over metres (sand waves, survey noise), so the first pixel outside jumped by tens of centimetres; jagged edges broke the line into black pixels. Where the lower layer had no data under the edge, it was extended by a Gaussian average, which is biased on slopes (a step again; e.g. CSMP's inshore edge against the 2014 lidar).
2. *Beach artefact:* a 20 m-wide sliver of the 1929 lead-line survey (H04977, interpolated, ±2.2 m) between the 2009 multibeam and the 2014 lidar, 2 m too shallow. The old ramp smoothed old data only in proportion to its distance from modern data, so a sliver next to modern data stayed as it was. BlueTopo's seam blur and its bilinear resampling also mixed the sliver into the neighbouring modern pixels.
3. *Cove polygon:* a 1929 / chart-derived TIN triangle, smoothed but still lit as flat facets and not tied to the surveys around it.
**Decision:**
- `fill.py`: sparse solves for harmonic, biharmonic and tension-spline (∇⁴u − τ∇²u = 0) interpolation into masked areas; each area solved on its own; free boundaries where there is no data.
- *Merge bands:* outside each higher layer, the lower surface is shifted by a correction solved as a tension spline that equals the actual difference at the higher layer's edge pixels (value and slope) and is 0 (value and slope) at `feather_m`. Where the lower layer has no data under the edge, it is extended there by the same spline (continues its slope).
- *BlueTopo low-confidence* (chart-derived, pre-1990, interpolated): not a merge layer. It contributes only a trend (σ `low_confidence_sigma_m` smoothing). After the merge, those areas are filled as trend + a tension-spline correction tied to the merged surface around them, so small or enclosed areas follow the surveys around them and large open ones keep the trend's broad shape. Modern BlueTopo pixels within 2 px of low-confidence ones (part-mixed by resampling) are filled too, and BlueTopo's seam blur uses modern pixels only.
- Tension `fill_tension_per_m2` = 0.01 (≈ 10 m): biharmonic (0) dug pits next to rough rock; ≥ 0.04 drew rays from the reef into fills. Smoothing the boundary the fill is tied to was tried and dropped (one-sided smoothing is biased on slopes: a line along straight edges).
**Consequences:** At z17 the survey seams show only as a change of texture; the beach sliver is gone (smooth profile from the multibeam to the lidar); the cove is a smooth fill without facets. Left: a soft ridge where the 2006 and 2014 beach profiles cross (real change between surveys), a small dark spot at the tip of the land in the cove. Merge + fill take ~7 s for Pedro Point; the solves are per connected area, so the full coast needs them per processing block (ADR-020), and very large low-confidence areas offshore may need a coarser solve. Tests: `test_fill.py`, `test_merge.py` (incl. a slope case).

## ADR-023 — Region `pacifica-hmb`, NE light, spectral depth colours
**2026-12-13 · Accepted** (Krishna: extend south to 3 nm past Pillar Point Harbor; light from the NE; asked for something better than a red→purple rainbow and chose candidate E from a side-by-side preview)
**Context:** Pedro Point (ADR-009) stops north of Pillar Point. Krishna wanted the light from the NE and a more colourful depth scheme than ADR-012's dark-blue → white. A plain rainbow has problems: yellow looks brighter and wider than its neighbours, the greens from 40 to 70 ft blur together, saturated red, blue and purple go nearly black in shadow and hide texture, and red-green colour blindness merges bands. Previewed: current, plain rainbow, soft spectral, spectral weighted to 0–150 ft, and a yellow → indigo "sand to sea" ramp (its pale shallows blend into the land colour).
**Decision:**
- New region `pacifica-hmb` (Mori Point → 37.445° N, 3 nm south of the harbour mouth); `pedro-point` stays as the quick test region, and the app picks one with `?region=` (default `pacifica-hmb`). New source `csmp_halfmoonbay` (CSMP Offshore of Half Moon Bay, data-sources.md) ranked after `csmp_pacifica` (same surveys; they agree to 0.00 m median). The ADR-019 check found no modern NOAA survey south of Pedro Point (BlueTopo there is 1929–34 lead-line). Merge priority entries apply only to a region's own sources.
- Tile rendering runs in blocks of 8 × 8 tiles with an 8 px margin (a first piece of ADR-020); a test checks that blocks give the same tiles as a whole zoom.
- Light: azimuth 45° (NE) in the pipeline and the device mode; altitude, z-factor and strength as ADR-017.
- Colours: spectral ramp red (shoreline) → orange → yellow → green → teal → blue → violet, slightly muted, interpolated in OKLab, with most of the hues spent on 0–150 ft. Band edges as ADR-012. The device mode's hillshade shadow and the contour lines and labels are now neutral dark grey instead of navy.
**Consequences:** 199 km² box, 83 km² of water: merge 450 s from empty (incl. ~2 min of downloads), peak 2.7 GB; tiles 138 s, peak 1.4 GB. Relief 14.1 MB (0.071 MB/km², the same density as Pedro Point), DEM 13 MB, contours 0.9 MB. The Half Moon Bay block only goes in to about the 10 m isobath, so water shallower than ~33 ft in the bay and along the beaches is filled from the 1930s trend: smooth, with no detail (8.9 % of the water south of 37.52° N). Better inshore data (the native USACE 2014 / NOAA 2016 topobathy lidar) is a candidate. A NE light is less conventional than NW but still comes from the top of the screen, so relief doesn't look inverted.

## ADR-024 — 1 m region grid aligned to the NOAA cells (`pedro-point` trial)
**2026-12-13 · Accepted** (Krishna, after seeing it: "beautiful"; extend to the bigger region, PLAN 2a)
**Origin:** Krishna: reef relief still a bit smoother than Navionics, sent a screenshot of the patch reef north-east of Pedro Point; "maybe just the pedro region for speed".
**Context:** The reef (−122.5187, 37.6058, ~16 m deep) is in NOAA H12113's 1 m grid. Shaded at 1 m it shows much finer rock texture than our tiles. Two losses: (1) the 2 m region grid averaged the 1 m data down (ADR-018 left this open); (2) our grid's pixel edges were on multiples of the resolution (as CSMP's), but the NOAA 1 m cells have their edges at x.5 m (and the 2 m ones on odd metres), so even a 1 m grid averaged 2×2 cells: on a 1 m grid the merged DEM kept only half the raw fine-scale relief (high-pass σ 0.7 px: 0.032 vs 0.065 m). WebP q85 against PNG made no visible difference.
**Decision:** Per-region `resolution_m: 1.0` and new `grid_offset_m` (pixel edges at offset + k·res; 0.5 for a 1 m grid puts the NOAA 1 m cells onto it one for one). `pedro-point` only for now; 2 m sources (CSMP, NOAA 2 m, BlueTopo) are interpolated (bilinear). DEM and contour tiles still stop at z16 and relief at z17 (z17 pixels are 0.94 m, so the 1 m grid fills them); z-factors unchanged.
**Consequences:** On the reef the merged DEM now keeps ~95 % of the raw fine relief (0.062 vs 0.065 m; the rest is despiking and the blend between the two NOAA grids). Rocks and sand texture in NOAA areas are visibly crisper at z16–17; CSMP areas look the same; no new seams at NOAA/CSMP boundaries. One side effect: the low-confidence 1929 fill shifts by up to ~0.25 m, enough to close a small 40 ft band ring south-east of Pedro Point. Cost for `pedro-point`: build 39 → 117 s (cached downloads), peak 2.0 GB; relief 1.82 → 2.51 MB (+38 %), DEM 1.57 → 1.72 MB. Not yet applied to `pacifica-hmb` (4× the merge memory: ~11 GB at today's whole-region merge, so it waits for the block-wise pipeline, ADR-020) or to the full-region size estimate (ADR-015). A 2 m grid also has a half-cell offset against NOAA's 2 m grids (and CSMP would be off if we moved it): with mixed grids, align to the highest-priority source that has the finest cells. If the trial holds, Phase 2a's survey discovery picks resolution and offset per block from its best survey.

## ADR-025 — z18 relief where the data has 1 m cells, as an overlay file
**2026-12-13 · Accepted** (Krishna, after a z17 / z18 comparison: "it makes a big difference visually. Add it where it would make a difference.")
**Context:** With the 1 m grid (ADR-024), z17 relief pixels (0.95 m) match the data, but at map zoom 18 the app stretches them 2×, which blurs the light/shadow edges. Relief rendered at z18 (0.47 m pixels) has no new depths, but hillshading is nonlinear in slope, so shading the interpolated surface at finer pixels keeps rock and ripple edges crisp, unlike stretching an already-shaded image. Over 2 m data the features are ≥ 4 m wide and stretching z17 loses little. MapLibre draws a tile missing from a raster source as a hole (the PMTiles protocol returns no data); it doesn't fall back to the parent tile.
**Decision:** The merge writes `cell_m.tif`, the native cell size of the source used per pixel (NOAA per grid, others from their files, never finer than the region grid). The relief step writes `bathy-relief-hd.pmtiles` with z18 tiles only where ≥ 5 % of the tile has cells ≤ 1 m (`tiles.relief_hd`); the manifest lists it if present. The app draws it as a second raster layer over the z17 relief, which shows through where there's no z18 tile. Same rendering, light and z-factor as z17.
**Consequences:** `pedro-point`: 486 of the 1,008 z18 tiles, 4.9 MB (relief total 2.5 → 7.4 MB); all z18 would be 6.0 MB, as smooth tiles compress small. Relief step +14 s. Regions on a 2 m grid get no overlay (`pacifica-hmb` until ADR-024 reaches it). At map zoom 18 on a 2× screen, NOAA sand and rocks are visibly crisper than without it; seen in the app's headless screenshot. Offline area packs (ADR-015) include the overlay by default (Krishna, 2026-12-13: "for now"); revisit if packs run over budget.

## ADR-026 — Drop device-drawn relief; DEM tiles at one zoom for tap-for-depth
**2026-12-13 · Accepted** (Krishna: device mode "looks like garbage"; "make it so"). Settles ADR-008.
**Context:** The device-drawn mode (MapLibre `color-relief` + `hillshade` from the DEM tiles) can't match the pre-rendered relief: MapLibre's hillshade exaggeration tops out at 1, and the DEM stops at z16 (1.9 m) while the pre-rendered relief is shaded from the full grid at every zoom and reaches z18 (ADR-017, ADR-024, ADR-025). Its benefits (live ramp / unit changes, tide-shifted colours, 3D terrain) don't help find fishing structure. The tap-for-depth readout reads only one DEM zoom, so z10–15 existed only for the device mode; DEM tiles were ~85 % of the ADR-015 full-region estimate. Readout error against the 1 m grid (`pedro-point`, all water pixels): z16 99 % within 0.3 ft, z15 0.7 ft, z14 1.2 ft.
**Decision:** Remove the device mode from the app (panel option, layers, `raster-dem` source). Build DEM tiles at one zoom, `tiles.dem_zoom` = 15 (3.8 m pixels); manifest `dem.zoom`. Write them in `tiles.dem_format` (lossless WebP), which the code had ignored in favour of PNG.
**Consequences:** DEM tiles `pedro-point` 1.72 → 0.26 MB, `pacifica-hmb` 13 → 2.1 MB; offline size is now dominated by relief. On rough rock a tap can read about 1 ft off the 1 m cell under it (whole-foot display). Tide-adjusted or unit-switched colouring would need a rebuild of the relief, or bringing a DEM pyramid back (code in git history). Depth under the boat (Phase 3) can use the same one-zoom tiles.
