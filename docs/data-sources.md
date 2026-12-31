# Data sources

**Status key:** ✅ verified (downloaded; datum + licence confirmed from the file's own metadata) · 🔎 found in a catalogue, not yet downloaded · ⚠️ to verify · ❌ rejected
**Rule:** nothing is published from a source whose licence isn't ✅. One exception stands since 2026-12-20: the 2024 aerial photos (⚠️ below).

## Everything we publish, at a glance
Add a row before publishing anything built from a new source. Details and quotes are in the sections below.

| Source | Config / step | Licence | Credit | |
|---|---|---|---|---|
| NOAA surveys H12113, H12110 | `noaa_bag` | CC0 | NOAA | ✅ |
| CSMP map areas (USGS DS 781) | `csmp_*` | public domain | USGS, CSUMB Seafloor Mapping Lab | ✅ |
| CSUMB grids: San Gregorio, Big Sur, Point Cabrillo, Cordell Bank | `csumb_*` | not copyrighted; **for-profit use needs permission** | CSUMB Seafloor Mapping Lab | ✅ |
| USACE lidar 2010, 2014 | `usace_*` | free to use | JALBTCX | ✅ |
| USGS SF Bay models | `usgs_sfbay` | public domain | USGS | ✅ |
| USGS survey grids: Rittenburg Bank, Farallon Escarpment | `usgs_rittenburg`, `usgs_escarpment` | public domain | USGS | ✅ |
| USGS survey grid: Tomales Bay | `usgs_tomales` | no access constraints; credit | USGS | ✅ |
| NOAA merged topobathy 2009–2011 | `noaa_topobathy` | no access constraints | NOAA | ✅ |
| NOAA BlueTopo | `bluetopo` | CC0 | NOAA | ✅ |
| GMRT | `gmrt` | CC BY 4.0 | Ryan and others 2009 | ✅ |
| OpenStreetMap coastline, landmarks | `land`, `land-topo` | ODbL | OpenStreetMap contributors | ✅ |
| OpenFreeMap base map | app | free; OSM data ODbL | OpenMapTiles, OpenStreetMap | ✅ |
| NOAA ENC | `navaids` | free, with NOAA's user agreement | NOAA, "not an official ENC" | ✅ |
| CDFW marine protected areas | `mpa` | CC BY 4.0 | California Department of Fish and Wildlife | ✅ |
| NOAA Fisheries groundfish closures | `mpa` | public domain | NOAA Fisheries | ✅ |
| USGS 3DEP elevation | `land-topo` | public domain | USGS National Geospatial Program | ✅ |
| NAIP photos, 2024 | `land-photo` | public domain according to USDA's catalogue; not stated for 2024 | USDA | ⚠️ |

## Bathymetry in use

### CSMP — USGS DS 781, Offshore of Pacifica ✅ (checked 2026-12-10)
- **Download:** `https://pubs.usgs.gov/ds/781/OffshorePacifica/data/Bathymetry_OffshorePacifica.zip` (14 MB zip → 194 MB GeoTIFF + overviews). Catalogue: [data_catalog_OffshorePacifica](https://pubs.usgs.gov/ds/781/OffshorePacifica/data_catalog_OffshorePacifica.html); report OFR 2014-1260.
- **Grid:** float32, 2 m, 8964 × 8961, EPSG:26910 (NAD83 / UTM 10N), nodata −3.4028e38. Map-area bounds −122.65…−122.40, 37.54…37.70.
- **Vertical:** NAVD88, metres, negative down (processing notes: "projected horizontally from WGS 1984 relative to NAVD 1988 to NAD 1983 relative to NAVD 1988"; no `altdatum` tag). In the Phase 1 box: −45.1 to −2.7 m.
- **Surveys:** CSMP blocks CC-01, CC-02, CC-03, CC-05 and Entrance to SF Bay; Fugro Pelagos and CSUMB, 2005–2007; tides from kinematic GPS.
- **Licence:** "USGS-authored or produced data and information are in the public domain. Acknowledge the U.S. Geological Survey and California State University, Monterey Bay, Seafloor Mapping Lab in products derived from these data. Share data products developed using these data with the U.S. Geological Survey." Not for navigation. "Uses of these data should not violate the spatial resolution of the data."
- **Coverage (Phase 0 plot box, lon −122.545…−122.49, lat 37.565…37.615):** 93 % of the water; missing a thin inshore strip and around the rocks off Pedro Point.

### CSMP — USGS DS 781, Offshore of Half Moon Bay ✅ (checked 2026-12-13; region `pacifica-hmb`, ADR-023)
- **Download:** `https://pubs.usgs.gov/ds/781/OffshoreHalfMoonBay/data/Bathymetry_OffshoreHalfMoonBay.zip` (117 MB zip). Catalogue: [data_catalog_OffshoreHalfMoonBay](https://pubs.usgs.gov/ds/781/OffshoreHalfMoonBay/data_catalog_OffshoreHalfMoonBay.html); report OFR 2014-1214.
- **Grid:** float32, 2 m, 8971 × 8981, EPSG:26910, nodata −3.4028e38. Bounds −122.598…−122.394, 37.385…37.548 (overlaps the Pacifica block's southern edge).
- **Vertical:** NAVD88, metres, negative down (same processing as Pacifica).
- **Surveys:** CSMP blocks CC-03, CC-05, CC-06, CC-07; Fugro Pelagos and CSUMB, 2006–2007, Reson 7125 / 8101; KGPS tides. Vertical accuracy "no less than 20 cm".
- **Coverage:** "from about the 10-m isobath" to past 3 nm: **no data in water shallower than ~10 m (33 ft)**, so inside Half Moon Bay and along the beaches only BlueTopo (mostly 1929–34 lead-line, interpolated) is left.
- **Licence:** same as Pacifica: public domain; acknowledge USGS and CSUMB; share derived products with USGS; not for navigation; don't violate the spatial resolution.

### CSMP — USGS DS 781, Offshore of San Francisco and Offshore of Bolinas ✅ (checked 2026-12-16; region `duxbury-pigeonpt`, was `duxbury-hmb`)
- **Download:** `https://pubs.usgs.gov/ds/781/OffshoreSanFrancisco/data/Bathymetry_OffshoreSanFrancisco.zip` (116 MB zip), `https://pubs.usgs.gov/ds/781/OffshoreBolinas/data/Bathymetry_OffshoreBolinas.zip` (50 MB zip). Catalogues: [San Francisco](https://pubs.usgs.gov/ds/781/OffshoreSanFrancisco/data_catalog_OffshoreSanFrancisco.html), [Bolinas](https://pubs.usgs.gov/ds/781/OffshoreBolinas/data_catalog_OffshoreBolinas.html).
- **Grid:** both float32, 2 m, 8845 × 8850, EPSG:26910, nodata −3.4028e38, edges on even metres (same lattice as Pacifica / Half Moon Bay). San Francisco −122.62…−122.42, 37.70…37.86 (Golden Gate → Pacifica, reaches inside the Gate); Bolinas −122.78…−122.58, 37.81…37.97 (Point Bonita → past Duxbury Reef).
- **Vertical:** NAVD88, metres (same processing notes as Pacifica: WGS84 grids re-projected to NAD83 relative to NAVD88).
- **Surveys:** San Francisco: CSMP blocks CC-00, CC-01, "SF West Bay", "San Francisco Mouth" (processed 2011); Bolinas: CSMP 2 m grids from CSUMB (2012).
- **Other DS 781 map areas nearby:** see "Other CSMP map areas" below. A "BolinasToPescadero" catalogue exists with no bathymetry zip. Map areas south of San Gregorio aren't in DS 781: they're under `https://cmgds.marine.usgs.gov/data/csmp/` (Pigeon Point, Scott Creek, Santa Cruz, Aptos, Monterey, …).
- **Licence (both metadata files, read 2026-12-16):** "Please recognize the U.S. Geological Survey (USGS) and California State University, Monterey Bay, Seafloor Mapping Lab (CSUMB). USGS-authored or produced data and information are in the public domain. This information is not intended for navigational purposes." Plus the same resolution caveat, acknowledgement and share-back requests as Pacifica.

### CSMP — Offshore of San Gregorio and Offshore of Pigeon Point ✅ (checked 2026-12-16; region `duxbury-pigeonpt`)
- **Download:** San Gregorio `https://pubs.usgs.gov/ds/781/OffshoreSanGregorio/data/Bathymetry_OffshoreSanGregorio.zip` (14 MB zip, 161 MB tif); Pigeon Point `https://cmgds.marine.usgs.gov/data/csmp/OffshorePigeonPoint/data/Bathymetry_OffshorePigeonPoint.zip` (80 MB zip, re-released 2026-03; DOI 10.5066/F7513W80, report OFR 2015-1232). Pigeon Point's zip nests the tif one folder deeper.
- **Grid:** both float32, 2 m, nodata −3.4028e38. San Gregorio 4444 × 8931, −122.508…−122.406, 37.230…37.392, **labelled WGS 84 / UTM 10N (EPSG:32610) with its corner off the even-metre lattice: misplaced by 2.53 m E / 4.26 m S; corrected in config (ADR-036)**. **North of ~37.28° N (74 of its 107 km²) it's 25 m grids enlarged to 2 m by nearest neighbour** (runs of 12–13 equal values; two lattices, cell edges at x mod 25 = 4.5 / 23.5 m, probably CC-07 and CC-08): smoothed and merged on the 4 m level (ADR-037). Native 2 m CC-07 / CC-08 grids may exist at CSUMB. Pigeon Point 8880 × 8885, EPSG:26910, even metres, −122.487…−122.285, 37.074…37.235 (to Año Nuevo).
- **Vertical:** NAVD88, metres.
- **Surveys:** San Gregorio CSMP blocks CC-07…09; Pigeon Point CC-09…11 plus USGS SWATHplus, 2006–2009 (CSUMB, Fugro Pelagos, USGS). Both "from about the 10-m isobath" to past 3 nm: no data shallower than ~10 m. In their overlap they hold the same CC-09 soundings.
- **Licence:** San Gregorio as Pacifica/Bolinas (public domain; recognise USGS and CSUMB; share derived products with USGS; not for navigation; don't violate the spatial resolution). Pigeon Point: "USGS-authored or produced data and information are in the public domain from the U.S. Government and are freely redistributable with proper metadata and source attribution. Please recognize and acknowledge the U.S. Geological Survey and California State University, Monterey Bay, Seafloor Mapping Lab as the originator(s) of the dataset and in products derived from these data."

### NOAA BlueTopo ✅ (checked 2026-12-10)
- **Find tiles:** tile-scheme GeoPackage in `s3://noaa-ocs-nationalbathymetry-pds/BlueTopo/_BlueTopo_Tile_Scheme/` (public, anonymous HTTPS listing; filename is dated and changes, so list the prefix). **Pinned** to `scheme` in config: the release of 2026-12-24 lost 43 km² and gained nothing, and old releases are deleted (ADR-093). Columns: `tile, GeoTIFF_Link, RAT_Link, Delivered_Date, Resolution, UTM, GeoTIFF_SHA256_Checksum, RAT_SHA256_Checksum`; geometry EPSG:4326.
- **South of Pedro Point** (tiles `BH44F5CX`, `BH44G5CX`, `BH44F5CZ`, checked 2026-12-13 for `pacifica-hmb`): no modern multibeam. Water is 93–99 % 1929–34 lead-line surveys (H04977/H04978/H05345/H05365/H05395, interpolated), plus slivers of 2014 USACE and 2016 El Niño lidar at the shore. No native NOAA survey to add there (ADR-019 check).
- **Spikes:** at least one isolated bad pixel in the lidar part: BH44G5CV, +168 m at −122.4013, 37.3422 on the beach (neighbours 1.5–3 m; contributor 116077, USACE 2014). No despike is applied to BlueTopo yet.
- **Miramontes Point → Año Nuevo** (checked 2026-12-16 for `duxbury-pigeonpt`, ADR-019): no modern survey inside ~3 nm. Inshore water is 1929–34 lead-line (H05245, H05287, H05366, H05473, interpolated) plus thin 2014 USACE / 2016 El Niño lidar at the shore. Past CSMP's 3 nm: W00614 (2018 NOAA multibeam, off Pigeon Point, 37.05–37.20), W00478 (2019) and Ocean Exploration Trust 2016–17 surveys on the slope, GMRT on the 16 m tiles. W00614 doesn't reach CSMP Pigeon Point, so it couldn't check ADR-036.
- **Tiles near Pedro Point:** `BH44F5D2` (−122.55…−122.475, 37.575…37.65) covers the whole Phase 1 region; `BH44F5CZ` is just south (37.5…37.575). Delivered 2026-09-15, 4 m, ~6 MB each. West neighbours `BH44D5CZ`, `BH44D5D2`.
- **Lidar contributors at the shore** (checked 2026-12-17, all 85 `duxbury-pigeonpt` tiles): the **2016 West Coast El Niño** lidar (`west_coast_2016_el_nino_dem_*`, NOAA NGS RSD) holds no seabed. Its 798 ha below +2 m NAVD88 all lie between −0.5 and +2 m: a flat sheet at the water level of the flight (+0.3…+0.8 m MLLW at Pescadero), with rocks standing out of it, 150–250 m wide off beaches (up to ~400 m off Pedro Point, over CSMP depths of −9 to −11 m), ending in a 2–6 m step down to the next survey. Its dry beach and cliffs are real. The **USACE NCMP 2014/2015 topobathy** lidar (`ca201x_usace_ncmp_ca_dem_*`, JALBTCX) is real surf-zone bathymetry: of its 888 ha below +2 m, 66 % is below −2 m and 20 % below −5 m (to ~−8 m). The RAT can't tell them apart: both have `bathy_coverage` 1 and 5 m / 1 m uncertainty. BlueTopo keeps one contributor per pixel, so where El Niño wins, nothing lies under it.
- **Coverage to 100 nm** (tile scheme of 2026-12-15, rough polygon Monterey → Bodega, coast → 100 nm, SF Bay not included, ~39,300 km²): 9 tiles at 16 m cover 31,000 km², 293 tiles at 4 m cover 8,100 km²; only ~100 km² without a tile. From the scheme only: the offshore tiles aren't downloaded, and how much of them is real survey rather than GMRT or interpolation is unchecked. 🔎
- **Full extent** (`norcal`'s `final_polygon`, 2026-12-20): 453 tiles, 5.8 GB, all downloaded; the westernmost are in UTM zone 9. The deep water west of the surveys is mostly GMRT.
- **Grid:** 3 bands `Elevation`, `Uncertainty`, `Contributor`; float32, NaN nodata; compound CRS NAD83 / UTM 10N + NAVD88 (rasterio `to_epsg()` → None).
- **Vertical:** NAVD88 (`VERTICALDATUMWKT`; built with VDatum region `CAsanfrb12_8301`, geoid12b). Includes land elevations from lidar (up to ~294 m here): positive = above NAVD88.
- **Contributor band + RAT** (`.tiff.aux.xml`): per-pixel survey ID with dates, institution, coverage flags. In the Phase 1 tiles: NOAA H04977/H04978/H05345/H05365/H05395 (1929–34 lead-line, many `.interpolated`); **NOAA H12110, H12113 multibeam (2009, 1 m/2 m MLLW natively)**; **USACE NCMP 2014 topobathy lidar DEM**; NOAA 2016 El Niño lidar; chart 18645/18682-derived surfaces; "NBS Generalization".
- **Licence:** CC0-1.0 (`TIFFTAG_COPYRIGHT`). Not for navigation.
- **Agreement with CSMP** (4 m grid, overlap with BlueTopo modern surveys only): median CSMP − BlueTopo = −0.08 m, IQR −0.21…+0.02 m, n = 364 k.

### GMRT — Global Multi-Resolution Topography ✅ (checked 2026-12-21; deep water in `norcal`, ADR-060)
- Lamont-Doherty's synthesis of ship multibeam. GridServer `https://www.gmrt.org/services/GridServer` (bbox, `layer=topo-mask` = measured cells only, `format=geotiff`, `resolution=max`): ~50 m cells here, lon/lat, float metres. A 1° square is ~18 MB.
- **Licence:** CC BY 4.0; credit Ryan and others 2009, doi:10.1029/2008GC002332. "Should not be used for navigation purposes."
- **Vertical datum:** not stated; about mean sea level.
- **Outage, 2026-12-21:** GridServer answered full 1° squares as GeoTIFF with HTTP 200 and 0 bytes. `format=netcdf` works and gives the same grid, cell for cell. The download now stops on an empty file, but still asks for GeoTIFF: switch to NetCDF at the next full re-merge (it is merge code).
- Unlike the `GMRT_61m_*` pieces inside BlueTopo (waffle pattern, ADR-040), this grid looks clean in the canyon trial.

### NOAA surveys H12113, H12110 — native BAGs ✅ (checked 2026-12-13; top merge priority, ADR-018)
- **Download:** `https://data.ngdc.noaa.gov/platforms/ocean/nos/coast/H12001-H14000/<survey>/BAG/` (plain HTTPS listing). Each survey has `<survey>_MB_1m_MLLW_1of2.bag` and `<survey>_MB_2m_MLLW_2of2.bag`; sizes H12113 358 MB + 53 MB, H12110 2.6 MB + 150 MB. Whole files only (HDF5): the pipeline downloads, crops to the region and deletes them (`data/raw/noaa_bag/<grid>.<region>.tif`).
- **Grid:** float32, 1 m (shallower than ~20–23 m) and 2 m (deeper than ~20 m); NAD83 / UTM 10N; nodata 1e6; band 1 elevation, band 2 uncertainty (~0.3–0.4 m). GDAL warns "cornerPoints not consistent with resolution" on H12110 2 m; the extent looked right.
- **Vertical:** MLLW, elevation positive up (already our internal convention; no datum shift).
- **Surveys:** NOAA OCS multibeam, July–August 2009. These are the "modern" contributors inside BlueTopo, which resamples them to 4 m.
- **Licence:** CC0-1.0: NOAA's Coast Survey dedicates all data it acquires to the public domain ([data licensing](https://nauticalcharts.noaa.gov/data/data-licensing.html), read 2026-12-25). Credit is good practice, not required. The BAGs' own metadata (H12110 1 m, H12113 2 m) names one limit: "not a standalone navigational product".
- **Coverage (`pedro-point` water):** 1 m 48 %, 2 m 22 %, together 61 %: Linda Mar bay and offshore north of Pedro Point; reaches further onto the Pedro Point reef than CSMP, but not the strip right against the rocks. Nothing south of Pedro Point.
- **Against CSMP** (overlap, 1 m grid, CSMP shifted to MLLW): median CSMP − NOAA = −0.04 m, IQR −0.20…+0.05 m, n = 8.0 M. Sand-edge and ribbon positions differ between the surveys (sand moved 2006 → 2009).
- **Detail:** high-pass std on the overlap (Gaussian σ = 1.5 m) is NOAA 1 m 0.023 m, the same NOAA averaged to 2 m 0.024 m, CSMP 0.006 m. CSMP's 2 m grid is smoothed; most of NOAA's extra detail survives at 2 m. In sand and gravel the NOAA grids show patchy bedform texture bounded by sediment edges (real), and CSMP shows survey-line streaks instead. A few isolated spikes (about 450 px deviate > 1 m from a 5 × 5 median); the pipeline's despike removed 221 px in H12113 1 m, none elsewhere.

### CSUMB Seafloor Mapping Lab — Block 03 images (shared by email; checked 2026-12-13)
- **What:** `CC_Blk03_2m_GeoTiffs.zip` (2008), sent to Krishna by CSUMB because their site is down; kept in `data/raw/csumb/` (gitignored), extracted to `extracted/GeoTiffs/`.
- **Contents:** rendered images, not depth grids: `_gs` 8-bit grey hillshade, `_10clr` 8-bit RGB colour-shaded relief, each also as `_interp` (gaps filled with a 3 × 3 neighbourhood interpolation, per the `.tif.xml` metadata). 2 m, WGS 84 / UTM 10N, extent 530 302…550 512 E, 4 153 823…4 166 503 N.
- **Use:** visual reference only (can't be merged). Same survey as CSMP Offshore of Pacifica (CC-03): around Pedro Point the coverage matches the USGS grid, gaps included. Useful to spot where our map loses detail the survey has (ADR-021).

### CSMP — the other map areas ✅ (Drakes Bay → Salt Point, Scott Creek → Monterey; ADR-059)
- **Other CSMP map areas** (2 m, NAVD88, EPSG:26910, public domain; `pubs.usgs.gov/ds/781/<area>/data/` or `cmgds.marine.usgs.gov/data/csmp/<area>/data/`). **All used** (ADR-059): DrakesBay, OffshorePointReyes (both off the 2 m lattice), OffshoreTomalesPoint, OffshoreBodegaHead; OffshoreFortRoss, OffshoreSaltPoint, OffshoreScottCreek, OffshoreSantaCruz; OffshoreAptos (A 2 m, B 3 m) and OffshoreMonterey (2 m, 5 m), off the lattice (its 2 m grid was resampled twice by nearest neighbour before USGS published it: rows and columns repeated, undone in ADR-068); MontereyCanyon (A 2 m in EPSG:6339, B 5 m to −1,747 m). `PuntaGordaToPointArena` and `PigeonToMonterey` have no bathymetry grid. ✅
- **Licence, each area's own metadata file (read 2026-12-25):** public domain, credit USGS and mostly also CSUMB, not for navigation. Offshore of Fort Ross's leaves out the words "public domain": it asks for credit to USGS and to share derived products, and names no restriction.

### USGS SF Bay models ✅ (checked 2026-12-21; ADR-058)
- **USGS SF Bay DEMs** (Fregoso, Jaffe & Foxgrover 2021, DOI 10.5066/P9TJTS8M) ✅ in `norcal` (ADR-058): three 1 m models, EPSG:26910 (NAD83 2011), NAVD88 (MLLW copies exist), public domain (acknowledge USGS), not for navigation. Built from sonar of 1999–2020, mostly narrow OPC swaths of 2014–15, interpolated between them.
  - *South* (`607df17bd34e8564d67e3af0`): zip, 1.05 GB, downloads directly.
  - *North*, San Pablo Bay to part of Suisun (`5e1cb737e4b0ecf25c5f0bf6`): the 4.4 GB grid can't be downloaded: the server sends only its size minus 4 GiB (95 MB). We use its `.tif.ovr` (1.5 GB, first level 2 m; georeferencing from the `.tfw`). The server is slow (~0.3–1 MB/s).
  - *Central* (`607df15ad34e8564d67e3ae9`): `CentralSFBay_DEM_Mosaic_NAVD88_1M.zip` (0.96 GB) opens only in a browser. Saved by Krishna 2026-12-21 as `pipeline/data/raw/usgs_sfbay/CentralSFBay_NAVD88.zip`.

### USACE coastal lidar ✅ (checked 2026-12-20; ADR-053)
- **USACE NCMP coastal lidar DEMs** (JALBTCX), NOAA Digital Coast, bucket `noaa-nos-coastal-lidar-pds` under `dem/`: 1 m grids, NAD83 geographic, NAVD88, holes where nothing was measured. **Used (ADR-053):** 2014 (`USACE_California_Topobathy_DEM_2014_5189`; SHOALS-1000T + RIEGL VQ-480; stated vertical accuracy ±0.095 m for the topographic part; 18 files / 1.8 GB in `duxbury-pigeonpt`) and 2010 (`USACE_CA_DEM_2010_9438`; SHOALS-1000T + Leica ALS60, first returns, ±0.15 m RMSE; 22 files / 0.3 GB). Looked at, not used: 2015 (`…_2015_8482`, CZMIL), 2011 (`…_2011_9432`), the merged 2009–2011 grid (used since ADR-090, below). **Licence:** free to use; "acknowledgement of JALBTCX would be appreciated" (2014, 2015); not for critical applications without knowing its limits (2010). Quirk: docks and piers are in the 2014 "bare earth" grid.

### CSUMB Seafloor Mapping Lab — Big Sur 2005–06 multibeam ✅ (checked 2026-12-21; `csumb_bigsur`, ADR-064)
- **Why:** Carmel Point → Point Sur is outside the USGS map areas and has no NOAA survey with a BAG: our 3–90 m water there is 1930s soundings, interpolated (class 4). Krishna noticed that Navionics shows good surveys.
- **What:** 2 m grids in `BigSur2006update/`: YankeePt, SoberanesPt, HurricanePt, PointSur, CooperPt (more to the south), plus `MontPen2006update/PointLobos`. UTM 10N on WGS 84, **MLLW from predicted tides**, depth positive. Listed at http://seafloor.otterlabs.org/SFMLwebDATA_mb.htm.
- **Access:** the lab's server (arcims.csumb.edu) no longer answers. web.archive.org holds the `*_2mbathy_*` zips of YankeePt, SoberanesPt, HurricanePt, PointSur and CooperPt (all opened; CooperPt starts just south of `norcal`, so it is not used); PointLobos's is there under the timestamp 20100716. Full list of what the archive kept: `https://web.archive.org/cdx/search/cdx?url=arcims.csumb.edu/DATA_DOWNLOAD/*` (~1,800 files). NOAA NCEI has the raw soundings of all of them (`data.ngdc.noaa.gov/platforms/ocean/ships/ventresca/`), which need MB-System to grid. Data requests: contact on https://csumb.edu/undersea/sfml-data-library/
- **Licence:** not copyrighted, credit requested; **for-profit use needs the lab's express permission**. FishTopo is non-commercial (Krishna, 2026-12-21).
- **Fit** (trial merge, 36.30–36.53° N): sonar covers 38 % of the 3–90 m water, was 0 %. Median 0.2–1.2 m deeper than the interpolation; Soberanes and Yankee agree to −0.08 m where they overlap (5–95 %: −0.55…+0.34 m).
- **CSMP blocks at their native 2 m, NAVD88** (`NCCMP_CentralCoastMapping/Phase1/CC02…CC11_KML/`, and `Phase2/CC2_A…B…` for Bolinas → Point Arena): `CC_Blk07_2m_ArcViewGrids.zip` (57 km²) and `CC_Blk08_…` (46 km²) are used (`csumb_sangregorio`, ADR-064). Each zip also holds a 25 m grid, which USGS used by mistake for San Gregorio. Blocks 02, 03, 05, 06 and 09–11 are there too; not checked against USGS's versions.

### Survey grids that fill the gaps ✅ (checked 2026-12-27; ADR-090)
Compared with modern surveys for depth and sideways shift. Test scripts and pictures: `pipeline/data/scratch/survey-gaps/`.
- **NOAA merged topobathy, 2009–2011** (`noaa_topobathy`; 2013 merge; Digital Coast `dem/California_Topobathy_DEM_2011_2616`, [InPort 49417](https://www.fisheries.noaa.gov/inport/item/49417)): 1 m cells, NAVD88, UTM 10N, 1.5 km tiles, 37 GB for the whole state; its `.vrt` lists the tiles. Lidar plus the CSMP, CSUMB and NOAA sonar of the day, to 3 nm. Gaps were filled, then cut out again (metadata: "Smoothed with Voids"), so only narrow ones hold interpolation. Not at the Farallones, Cordell or Rittenburg. Where we have surveys: +0.02…−0.20 m, no shift. **Licence:** "Access Constraints: None"; not for critical applications without knowing its limits; no warranty. Credit NOAA.
- **CSUMB Cordell Bank 2005–06**, 3 m (`csumb_cordell`): `CordellBank2006/CordellBank06_3mbathy_hill_slope.zip` (101 MB, web.archive.org, as `csumb_bigsur`). Datum not stated; taken as MLLW: −0.5…−0.6 m against NOAA's modern sonar on its flanks. The 1985 sonar (B00012, B00016, B00017) that BlueTopo has there is 3–6 m deeper than all modern sonar next to it.
- **CSUMB Point Cabrillo 2001**, 1 m (`csumb_cabrillo`): `ptcab_1mbathy.zip` (14 MB, same archive). Cells are 0.9995 m. NOAA's H11968 leaves a hole exactly here; +0.2…+0.4 m against it. MLLW assumed (predicted tides).
- **CSUMB Kasler Point 2004**, 2 m (in `csumb_bigsur`): `BigSur2006update/KaslerPt/KaslerPt_2mbathy_hill_slope.zip` (26 MB). The block between `soberanes` and `hurricane`; −0.17 m against them.
- **USGS Rittenburg Bank 2011**, 2 m, and Farallon Escarpment, 10 m (`usgs_rittenburg`, `usgs_escarpment`): OFR 2014-1234, `https://pubs.usgs.gov/of/2014/1234/data/USGS_rittenburgbank_bathy_2m.zip` and `USGS_escarpment_bathy_10m.zip`; ASCII grids, NAVD88, NAD83. −0.02 and −0.13 m against NOAA. **Licence:** public domain, credit USGS.
- **USGS Tomales Bay 2004–06**, 4 m (`usgs_tomales`): OFR 2008-1237, `https://pubs.usgs.gov/of/2008/1237/data/tb_bathy_asc.zip`; NAVD88, WGS 84 / UTM 10N. Swath sonar in the north and middle, single-beam (interpolated) in the shallow south. +0.3 m against NOAA's 1994 soundings. **Quirk:** in the right place south of 38.18° N (within ~12 m), but toward the mouth it slides up to 70 m south, so it is cut there. Its metadata says WGS 84 but gives the Clarke 1866 ellipsoid (NAD27's), and that three surveys were blended. **Licence** (`tomalesg.txt` in the zip): "Access_Constraints: None"; "not to be used for navigation"; "Please recognize the U.S. Geological Survey (USGS) as the source".
- **`csmp_tomales` inside the bay** has the same survey in the right place but 1.7 m too deep (against the OFR grid 1.55–1.82 m, the 2015 lidar 1.69, NOAA's 1994 soundings 1.2–1.9): raised by that.

## Vertical datum
| Station | MLLW − NAVD88 | Source |
|---|---|---|
| Pillar Point Harbor 9414131 (37.5025, −122.4822) | +0.013 m | CO-OPS datums API, epoch 1983–2001 ✅ |
| San Francisco 9414290 (37.8063, −122.4659) | +0.018 m | same ✅ |
| Point Reyes 9415020 | −0.008 m | same ✅ (checked 2026-12-15) |
| Bay stations (2026-12-15): Sausalito 9414806 +0.052, Point San Quentin 9414873 +0.051, Richmond 9414863 +0.005, Rincon Point 9414317 −0.006, Yerba Buena I. 9414782 +0.027, Berkeley 9414816 +0.040, Alameda 9414750 −0.070, Oakland Inner Harbor 9414764 −0.038, Oakland Airport 9414711 −0.073, San Leandro Marina 9414688 −0.187, Redwood City 9414523 −0.360, Pinole Point 9415056 −0.019, Petaluma R. entrance 9415252 +0.089, Mare Island 9415218 +0.110, Crockett 9415143 +0.118, Benicia 9415111 +0.195, Martinez 9415102 +0.175, Port Chicago 9415144 +0.335 | | same ✅ |
| Not used (muted tides): Bolinas Lagoon 9414958 +0.341, Sonoma Creek 9415338 +0.303, Petaluma R. upper drawbridge 9415584 −0.095 | | same |

API: `https://api.tidesandcurrents.noaa.gov/mdapi/prod/webapi/stations/<id>/datums.json?units=metric` (station list: `…/stations.json?type=tidepredictions`). Ocean Beach 9414275 and SE Farallon 9414262 have no datums there. No station south of Redwood City publishes NAVD88 (Coyote Creek 9414575, San Mateo Bridge, Dumbarton have tidal datums only): the south bay needs VDatum. The build fetches the values itself (ADR-030); config holds only the ids.

**NOAA VDatum** — regional package "California – San Francisco Bay Inland, v01" (`CAsfdel00_8301`, released 2024-03-26, epoch 1983–2001), from https://vdatum.noaa.gov/download.php; Krishna downloaded it in a browser 2026-12-20 → `pipeline/data/raw/vdatum/CAsfdel00_8301.zip` (7 MB). The site refuses scripts (403). Not "San Francisco Bay Vicinity" (`CAsfbay13`), which we named before; not downloaded.
- GTX grids (big-endian float32, 0.0006° ≈ 53 × 67 m, longitudes 0–360, nodata −88.8888; 4 stray bytes at the end of each file). Has values at every bay tide station in our config, and at spot checks at Dumbarton, Coyote Creek, Alviso, San Pablo Bay, Carquinez and the lower Napa and Petaluma rivers. None at Point Reyes, Pillar Point or just outside the Golden Gate: the open coast keeps the station field.
- ⚠️ `tss` is not relative to NAVD88: `mllw − tss` is lower than CO-OPS's MLLW − NAVD88 by 0.81 m on average at the 19 bay stations (0.76–0.86, scatter ~0.03 m). Probably relative to NOAA's newer geoid (the package says IGS14); not confirmed. The build adds the stations' mean difference (ADR-058). Other water bodies in it (Tomales Bay, Bolinas Lagoon, Bodega Harbor) aren't used: no station fixes their level.
- With +0.81 m: MLLW − NAVD88 ≈ −0.39 m at Dumbarton, −0.50 m at Coyote Creek / Alviso, against the station field's −0.36 m south of Redwood City (ADR-030).

## Land mask ✅ (ADR-011)
OSM `natural=coastline` ways via Overpass (`https://overpass-api.de/api/interpreter`, POST `data=[out:json];way["natural"="coastline"](S,W,N,E);out geom;`), ODbL. For the padded Phase 1 box: 13 ways, 851 nodes; the query took ~1 min on 2026-12-10. Cached in `data/raw/osm/coastline_<region>.json`.

## Hazards and aids to navigation
### NOAA ENC (S-57) ✅ (checked 2026-12-18; ADR-046)
- **Catalogue:** `https://charts.noaa.gov/ENCs/ENCProdCat.xml` (~10 MB XML, regenerated daily): per cell `name`, `cscale`, `status` (Active / Cancelled), `edtn`, `updn`, `zipfile_location` (`https://www.charts.noaa.gov/ENCs/<cell>.zip`), coverage panels (`cov/panel`, type E, lon/lat vertices). 7,114 active cells on 2026-12-18 (NOAA's re-scheming into gridded cells, names like `US4CA1AJ`, `US5OAKAF`; the third character is the usage band: 1 overview … 5 harbour, 6 berthing).
- **Zip layout:** `ENC_ROOT/<cell>/<cell>.000` plus update files `.001`, `.002` … (GDAL applies them with `OGR_S57_OPTIONS=UPDATES=APPLY`, also through `/vsizip/`), `CATALOG.031`, `README.TXT`, `USERAGREEMENT.TXT`.
- **Licence / terms (user agreement):** download, use and redistribute without restriction or payment; redistributed or derived data are not official NOAA ENCs and don't meet carriage rules; the maker of a product incorporating them assumes liability and should refer users to NOAA's site and agreement (`https://charts.noaa.gov/ENCs/ENC_Agreement.shtml`). "NOAA ENC" is a registered trademark. NOAA warns much charted depth comes from surveys before 1940.
- **Updates:** weekly for Notices to Mariners ("best efforts").
- **Datum:** horizontal WGS 84; soundings and `VALSOU` in metres below chart datum (MLLW), positive down; drying heights negative.
- **`duxbury-pigeonpt`** (bands 3–5, 27 cells, 5 MB; bands 1–2 not needed): band 5 covers Half Moon Bay (`US5OAKAF`, `AG`, `BF`, `BG`), the Golden Gate approaches (`US5OAKED` … `FG`) and SE Farallon (`US5CA11M`); band 4 (`US4CA1AH` … `US4CA2CJ`) most of the coast; band 3 (`US3CA1GE` 94 % of the region, `FE`, `FF`, `GF`) the rest. In all cells: 1,226 rocks, 351 obstructions, 104 wrecks, 155 kelp areas, 328 lights, 171 buoys, 248 beacons, 1,478 seabed-type points, 13,812 soundings; after keeping one band per spot and cutting to the region: 399 rocks, 48 obstructions, 18 wrecks, 27 kelp, 29 buoys, 7 beacons, 11 lights without a buoy or beacon.
- **Quirks:** lighthouse names sit on the landmark (`LNDMRK`) under the light, not on `LIGHTS`. Rocks often have no `VALSOU` (`QUASOU` 2, depth unknown). Many inshore objects' `SORIND` is a paper chart ("graph, Chart 18682"), `SORDAT` 2002–2013. List attributes (`COLOUR`, `QUASOU`) come back from GDAL as lists of strings.

## Protected areas
### CDFW California Marine Protected Areas [ds582] ✅ (checked 2026-12-18; ADR-045)
- **Service:** `https://services2.arcgis.com/Uq9r85Potqm3MfRV/ArcGIS/rest/services/biosds582_fpu/FeatureServer/0` (ArcGIS feature layer, no key; `query?where=1=1&outFields=*&outSR=4326&f=geojson`; maxRecordCount 2000). File geodatabase: `https://filelib.wildlife.ca.gov/Public/BDB/GIS/BIOS/Public_Datasets/500_599/ds582.zip`. Metadata: `https://filelib.wildlife.ca.gov/Public/BDB/GIS/BIOS/metadata/DS0582.html`.
- **Licence:** CC BY 4.0; credit "California Department of Fish and Wildlife" (BIOS citation standard satisfies it).
- **Content:** 155 polygons statewide (SMCA 61, SMR 49, Special Closure 14, SMCA (No-Take) 10, FMR 8, SMP 7, SMRMA 5, FMCA 1). Fields used: `FULLNAME`, `NAME` (short, e.g. "Montara SMR"), `Type`, `CCR` (Title 14 §632 subsection), `Study_Regi` (NCSR, NCCSR, SFBSR, CCSR, SCSR). Statewide GeoJSON at 6 decimals: 2.4 MB.
- **Dates:** "MPAs as of January 1, 2019"; metadata revision 2023-03-01; service data last edited 2024-01-09 (`editingInfo.dataLastEditDate` 1704833473570). Decadal-review petitions (2023–) may change MPAs; check CDFW / Fish and Game Commission rulemaking before trusting a boundary for fishing.
- **Take rules** (ADR-055; read 2026-12-20): not in ds582; CCR Title 14 §632(b), numbered as in `CCR`. Text from `https://www.law.cornell.edu/regulations/california/14-CCR-632` (history to Register 2024 No. 11, operative 2024-07-01); the official Westlaw copy (`https://wildlife.ca.gov/CCR-T14-MPAs`) refuses automated downloads. State regulations are public law. CDFW's per-area pages (e.g. `…/MPAs/Montara-Pillar-Point`) agree and add that the abalone fishery is closed until at least 2036. Layer names have typos ("Managment") and other dashes, so names are matched loosely.
- **Disclaimer (CDFW):** "solely intended as a visual representation … do not replace or supersede the legal definitions"; "not intended for navigational use or defining legal boundaries". Legal text: CCR Title 14 §632.
- **In `duxbury-pigeonpt` (inside the polygon):** Duxbury Reef SMCA; North Farallon Islands SMR and Special Closure; Southeast Farallon Island SMR, SMCA and Special Closure; Egg (Devil's Slide) Rock to Devil's Slide Special Closure; Montara SMR; Pillar Point SMCA; Año Nuevo SMR (its northern part). Point Reyes SMCA, Double Point / Stormy Stack Rock and the SF Bay parks lie outside it.
- **Rules pages** (per study region; ds582 has no link per area; some areas have their own page): `https://wildlife.ca.gov/Conservation/Marine/MPAs/Network/{North-Coast,North-Central-California,Central-California,South-Coast}`, `https://wildlife.ca.gov/Conservation/Marine/MPAs/San-Francisco-Bay`.

### NOAA Fisheries groundfish closed areas ✅ (checked 2026-12-21; ADR-062)
- Page: https://www.fisheries.noaa.gov/west-coast/sustainable-fisheries/west-coast-groundfish-closed-areas, with a corner list per kind of area (exclusion areas: `geas-updated-06-23-2026.csv`; the Federal Register wins over it). Rules: 50 CFR 660.70 (corners) and 660.360 (recreational). US government work, public domain.
- eCFR's API and Cornell's copy refused or blocked automated reads; the Federal Register notice (FR Doc. 2026-12566) has the full text.
- CDFW's groundfish summary (updated 2026-06-23) names Cordell Bank as the only area closed to groundfish in the management areas from Cape Mendocino south past Point Sur (Southern California's come after): https://wildlife.ca.gov/Fishing/Ocean/Regulations/Groundfish-Summary

## Base map
**OpenFreeMap** (ADR-013) — style `https://tiles.openfreemap.org/styles/positron`, OSM data (ODbL), no key. ✅ in the app (one style request timed out on 2026-12-10, fine on retry). Phase 3: Protomaps basemap extract. ⚠️

**OpenFreeMap offline and self-hosted** ✅ (read 2026-12-19 at openfreemap.org and /tos): free, commercial use allowed. An app may let users save areas from the public server: each download ≤ 3,000 tiles and ≤ 50 MB, ≤ 4 parallel requests, with a User-Agent naming the app. Weekly planet files are offered as PMTiles (`https://btrfs.openfreemap.com/files.txt` lists them; 88 GB, 2026-12-14), and `pmtiles extract --bbox/--region` cuts an area over range requests: same tile schema as the style we use. Required credit: "© OpenMapTiles Data from OpenStreetMap". Dry-run sizes, all zooms (0–14): `pacifica-hmb` 4.5 MB, a 5 km coastal strip Cape Mendocino → Point Sur 65 MB.

**USGS The National Map, hosted tiles** ✅ (checked 2026-12-19): no key, CORS `*`, `https://basemap.nationalmap.gov/arcgis/rest/services/{USGSImageryOnly,USGSTopo,USGSShadedReliefOnly}/MapServer/tile/{z}/{y}/{x}`.
- **Licence:** public domain, "There are no restrictions" ([USGS FAQ](https://www.usgs.gov/faqs/what-are-terms-uselicensing-map-services-and-data-national-map)), so offline copies and tiles we host are fine. Credit is requested, not required: "Map services and data available from U.S. Geological Survey, National Geospatial Program."
- **Sharpest zoom 16** (1.9 m pixels here); z17+ answers 404. The services list zooms to 23, but the tiles don't exist.
- **Dates:** imagery refreshed June 2024, topo September 2026, shaded relief September 2025. The imagery service doesn't give the photo date of a tile.

**NAIP aerial photos** (USDA) ✅ (checked 2026-12-19): 0.6 m, natural colour + infrared; California about every two years (2020, 2022, 2024 here).
- **Licence:** [USDA's data.gov entry](https://catalog.data.gov/dataset/national-agriculture-imagery-program-naip-imagery) (Farm Production and Conservation Business Center, updated July 2025) gives the US public domain label, as does USGS's; credit USDA. **The year we use, 2024:** its metadata (one California file read 2026-12-25) names USDA as the source and has no constraints section: no restriction, but no licence either. A move to licensed imagery after 2019 was under discussion; nothing found says it happened, and the 2024 files are openly distributed by Microsoft (whose catalogue says only "proprietary"). Written confirmation from USDA would settle it. ⚠️
- **USGSNAIPPlus** image server (`https://imagery.nationalmap.gov/arcgis/rest/services/USGSNAIPPlus/ImageServer`, `exportImage`): the test area is 18–19 May 2022. Slow (~20 s per 2048 px block) and fails under more than ~3 requests at once.
- **Microsoft Planetary Computer** copy (`naip` collection, cloud-optimised GeoTIFFs, free token): also has **29 May 2024** for all five files of the test area; roughly 3× faster to read, ~400 MB per 6 × 7 km file. Better for a full build. ⚠️ (20 and 29 May 2024 cover all the land of `duxbury-pigeonpt`, 72 files; ✅ used by step `land-photo`: 1.6 GB kept locally, ~25 min to download and build)
- Useful zoom: 18 (0.47 m pixels). The gain over the hosted z16 is large: cars, stairs and single rocks show.

**USGS 3DEP elevation** ✅ (checked 2026-12-19): same USGS terms; credit "Data available from U.S. Geological Survey, National Geospatial Program." 1 m lidar, project CA_CaliforniaGaps_B23 (flown 5 Sep – 11 Dec 2023), NAVD88, UTM 10N, cloud-optimised GeoTIFFs of 10 × 10 km on `prd-tnm.s3.amazonaws.com` (a window can be read without the whole file). Covers 99.9 % of the test area's land. 10 m everywhere. We read only the 2 m overviews (topo to z16; z17 from the 1 m data was tried and dropped, ADR-050). Gaps in the 1 m tiles (13 km² around SF Bay) are filled from the seamless 10 m model in the same bucket (`StagedProducts/Elevation/13/TIFF/current/n38w123/…`, checked 2026-12-21; ADR-050).

**ESA WorldCover 2021 v200** ✅ (checked 2026-12-19): land cover, 10 m, cloud-optimised GeoTIFFs in 3° tiles on AWS (`esa-worldcover` bucket, no key; `N36W123` covers the test area). Tried for colouring the topo, not used (ADR-050).
- **Licence:** [CC BY 4.0](https://esa-worldcover.org/en/data-access), "free of charge, without restriction of use". Required credit: "© ESA WorldCover project 2021 / Contains modified Copernicus Sentinel data (2021) processed by ESA WorldCover consortium".
- Test area's land: 70 % trees, 14 % grass, 12 % built, 2 % crops, 1 % shrubs. Much coastal scrub is labelled trees, so it can't separate woods from scrub. OSM has only scattered woods here.

**OSM landmarks via Overpass** ✅ (ODbL, as the base map): peaks with heights, towers, tanks, lighthouses, beach names, parking, boat ramps. The OpenFreeMap tiles have no towers or beaches.

**Measured sizes** (2026-12-19, our own WebP test tiles, Pedro Point → Pillar Point, 64 km² of land; "strip" = land within 5 km of the sea, Cape Mendocino → Point Sur incl. SF Bay, 5,344 km², of which 1,215 km² within 1 km; "area" = `pacifica-hmb`, 132 km² of such land, 26 km² within 1 km). Strip figures are corrected with a sample of 240 hosted tiles along it (photo × 1.10, topo × 0.77); expect ± 30 %.

| Layer | MB per km² at its last zoom | Strip | Area |
|---|---|---|---|
| Roads, trails, names, buildings (vector) | – | 65 MB | 4.5 MB |
| Topo relief to z16 (as built; z17 dropped, ADR-050; measured over `duxbury-pigeonpt`) | 0.029 (z16) | ~155 MB | ~4 MB |
| Land contours, 40 ft | 0.006 (z15) | 54 MB | 2 MB |
| Photo to z16 | 0.042 (z16) | 339 MB | 8 MB |
| Photo to z18 | 0.39 (z18) | 3,460 MB | 78 MB |
| Photo to z16, z17–18 only within 1 km of the sea | 0.46 (z18) | 1,210 MB | 24 MB |
| USGS topo (hosted JPEG, z16 sampled, lower zooms estimated) | 0.08 (z16) | ~460 MB | ~14 MB |

Built for the whole published region (`duxbury-pigeonpt`, 1,535 km² of land; 2026-12-19): topo relief to z16 44 MB, contours 18 MB. z17 topo from the 1 m lidar was built for the test area (5 MB for 64 km²) and dropped (ADR-050). 1 m lidar tiles cover it all (six or so 3DEP projects, 2018–2023; order of preference in `pipeline/config.yaml` `landmap`); their first overviews (2 m) are a 1.1 GB download. Photos (NAIP 2024): z8–16 141 MB, z17–18 within 1 km of the region's sea and over the drying strip 127 MB.

## Water temperature ✅ (ADR-108)
Made by TunaTemp's hourly job; its `docs/data-sources.md` holds the details until the pipeline moves here.
- Readings: NOAA ACSPO, GOES-18 (hourly) and VIIRS on NOAA-20 and NOAA-21, 0.02°, about 1 to 3 h behind. The skin of the water: warm on calm sunny afternoons. GOES can drop the cold side of upwelling breaks.
- Gaps: MUR v4.1 (NASA JPL), daily, 0.01° but heavily smoothed.

## Launch spots (PLAN Phase 7; looked at 2026-12-19) 🔎
- **YourCoast** (California Coastal Commission): official JSON API of public coastal access points (1,500+ per its docs), `https://coastal.ca.gov/open-data/api-docs`. `api.coastal.ca.gov` didn't answer on 2026-12-19; fields and "Conditions of Use" not read. ⚠️
- **SF Bay Area Water Trail** launch sites: `https://sfbaywatertrail.org/about-us/about-the-map/` says partner-produced data is public domain and may be used for non-commercial purposes; photos need written permission. Download location not found yet. ⚠️
- **BASK Trip Planner** (Bay Area Sea Kayakers): `https://www.bask.org/trip_planner/6.74/`. Put-ins, destinations and restricted areas (Mendocino → Monterey), offered as `trip_planner_points.kmz`; it also shows the two sources above, CO-OPS and SFBOFS currents. No reuse licence found, so all rights reserved: ask BASK before using its points (`https://www.bask.org/contact-us/`). A link to it is fine. ❌ until they agree

## Candidates, not used
### Looked for, not used yet (checked 2026-12-27) 🔎
- **Farallon Islands 2007** (Fugro, gridded by CSUMB), 2 m: the only survey found that covers the islands; NOAA's H11965 is a ring around it. `FarallonIslands2007/Farallons2007_2mall_bathygrids.zip` (519 MB) is listed at http://seafloor.otterlabs.org/SFMLwebDATA_c.htm, but the server is gone and the Internet Archive has no copy: ask CSUMB for it by that name. ❌ no download
- **Finer than 2 m:** NCEI has 1 m grids of the 2007 and 2009 *Pacific Star* surveys (H11730–H11739, H11965–H11976, H12109–H12113; ~4 GB in all), but 1 m only in the shallows: in five of the 2009 surveys, 1 m covers 4–14 % of the area, 2 m 5–23 %, the rest is 4 m or coarser. Two rocky spots ~18 m deep off Tomales Point: about twice the fine relief of CSMP's 2 m grid, depths within 0.02 m.
- **How to look for surveys:** NCEI's map service answers by box: `https://gis.ngdc.noaa.gov/arcgis/rest/services/web_mercator/nos_hydro_dynamic/MapServer/0/query` (surveys with grids; 68 in `norcal`) and `…/multibeam_dynamic/MapServer/0/query` (raw cruises). Files marked `_VR_` have mixed cell sizes: open with GDAL's `MODE=RESAMPLED_GRID` and a box; read plainly they give only a coarse overview.

- **SF Bay sonar 2014–15** (California Ocean Protection Council, Fugro): 80 native 1 m grids, NAVD88 (survey report), on NOAA Digital Coast (`dem/SF_mbs_areaA_2014_8500`, `dem/SF_sss_areaA_2014_9715`; 7 GB). Not used: contained in the USGS models. Terms: "Use of these products is to be determined by the California Ocean Protection Council." ❌
- **SAF2010** (found 2026-12-28): Reson 8101 multibeam of the northern San Andreas Fault, *Derek M. Baylis*, 2010 (Goldfinger, OSU, for NOAA Ocean Exploration), [NCEI](https://www.ngdc.noaa.gov/ships/derek_m_baylis/SAF2010_mb.html). 39.38–39.98° N, mostly outside state waters, where we interpolate 1930s soundings; its lines would cover roughly 75–90 % of that within 5 km of the reef at 39.9398° N, 124.0707° W. Raw files only (201, ~11 GB, MB-System format 201): needs cleaning, tides and gridding, or a finished grid from OSU. Licence to check. 🔎
- **No modern sonar found** at the reef near 37.3550° N, 122.6172° W (69 m deep): nearest multibeam track in NCEI's index 4 km away (2026-12-28).
- **NOAA survey BAGs beyond H12110/H12113**: discover from BlueTopo's contributor band per tile, fetch from NCEI (same layout as data-sources §NOAA surveys) (ADR-019). 🔎
- **MBARI Monterey Bay / Monterey Canyon multibeam**: high-resolution, licence and datum to check. 🔎
- **OSM land polygons** (osmdata.openstreetmap.de, split, WGS84), ODbL: land mask at scale (ADR-011 update). 🔎
- **NOAA CO-OPS** tide/current predictions (Phase 5). Public domain. 🔎
