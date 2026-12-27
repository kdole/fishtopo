# Known issues

Flaws in the map we know about and haven't fixed. Remove one when it's fixed; add one with its position when it's found. Questions waiting for Krishna are in [PROGRESS.md](PROGRESS.md).

- Boat-heave bars (~5 cm in southern Monterey Bay, 0.1–0.3 m south of Point Lobos) show again since the build of 2026-12-22 16:58: the filter also removed real ledges, so the config no longer uses it (ADR-069). **Come back to it:** adjust it so real detail stays; ideas and test spots are in the ADR.
- Steps of up to 20 m at some block edges in BlueTopo's deep tiles near 300 and 1,000 m, e.g. 40.303° N, 124.552° W; also in the live build (found 2026-12-22 with `block_seams.py`).
- Leftover beach lumps where no survey measured the surf, e.g. 37° 17.76′ N, 122° 24.50′ W: Krishna checked, no rocks there; left for now (ADR-053).
- A straight-edged ledge ~100 m long in the fill between lidar and sonar near 37.5726° N, 122.5188° W: not real.
- A small gap in the bathymetry relief beside the rocks at the south end of Montara State Beach: the relief is transparent where our land outline isn't land, so the plain base shows.
- On topo, OSM's sand areas run slightly past our coastline in places and stop short of it in others (the cream strip). Tried a fix 2026-12-20 and dropped it: not worth the code (ADR-050).
- Pillar Point Harbor's 1930s fill on the 4 m level shows faint facets at z17 (ADR-031).
- The depth data puts part of the Pillar Point marina above MLLW, so the drying-strip red (and the photo overlay) covers it.
- North Farallones: one breaking patch in the 2024 photo (37.7655° N, 123.0985° W) is in no chart rock we use; the map shows ~60 ft.
