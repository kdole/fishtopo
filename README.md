# FishTopo

High-resolution shaded-relief bathymetry for the Northern and Central California coast (Cape Mendocino → Point Sur, including SF Bay), as an offline-capable map
for boaters and kayak anglers. https://fishtopo.com

**Not for navigation.**

- `pipeline/` — builds the bathymetry tilesets (Python + GDAL → PMTiles)
- `app/` — the map (Vite + MapLibre GL JS)
- `styles/` — map style and depth color ramps
- `docs/` — plan, architecture, decisions, data sources, progress
