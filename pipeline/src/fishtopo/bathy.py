"""What the bathymetry tiles show: `Relief` (ADR-008, ADR-017, ADR-031) and `Dem` (ADR-026), as
`render` functions for `tiles.write_pyramid`. Plain objects, so they can be sent to its workers."""

from __future__ import annotations

from dataclasses import dataclass
from functools import cached_property
from pathlib import Path

import numpy as np

from . import render, stack, tiles


def relief_zoom(tcfg: dict, lat: float, cell):
    """Last relief zoom for data of this cell size: one past its data's zoom (ADR-017, ADR-025,
    ADR-031: 2 m → z17, 1 m → z18, 4 m → z16), at most `relief_hd.zoom`."""
    z = tiles.data_zoom(cell, lat, tcfg["tile_size"]) + tcfg["relief_zooms_past_data"]
    return np.minimum(z, tcfg["relief_hd"]["zoom"])


@dataclass(frozen=True)
class CellSize:
    """Native cell size of the data on a tile grid (`tiles.tile_fractions` source)."""

    work: Path

    def __call__(self, tr, shp) -> np.ndarray:
        return stack.read(self.work, "cell", "EPSG:3857", tr, shp)


@dataclass(frozen=True)
class Depth:
    """Metres below MLLW on a tile grid (`tiles.tile_fractions` source)."""

    work: Path

    def __call__(self, tr, shp) -> np.ndarray:
        return -stack.read(self.work, "dem_full", "EPSG:3857", tr, shp)


@dataclass(frozen=True)
class Below:
    limit: float

    def __call__(self, v: np.ndarray) -> np.ndarray:
        return v < self.limit


@dataclass(frozen=True)
class FineEnough:
    """Whether data of these cell sizes gets relief at zoom `z`."""

    tcfg: dict
    lat: float
    z: int

    def __call__(self, cell: np.ndarray) -> np.ndarray:
        return relief_zoom(self.tcfg, self.lat, cell) >= self.z


@dataclass
class Relief:
    work: Path
    shore: object  # land polygon of the outputs (ADR-039), lon/lat
    area: object | None  # region polygon, lon/lat (None: a bbox region)
    lat: float
    max_zoom: int  # the data's zoom: base z-factor from here on
    full_zoom: int  # every tile is written up to here
    ramp: tuple
    cfg: dict

    @cached_property
    def shore_merc(self):
        return tiles.to_mercator(self.shore)

    @cached_property
    def area_merc(self):
        return tiles.to_mercator(self.area, densify=True)

    def _read(self, key: str, tr, shp) -> np.ndarray:
        return stack.read(self.work, key, "EPSG:3857", tr, shp)

    def _z_factor(self, z: int) -> float:
        hs = self.cfg["derive"]["hillshade"]
        out = max(self.max_zoom - z, 0)
        return hs["z_factor"] * hs["z_factor_per_zoom_out"] ** out

    def __call__(self, z: int, tr, shp, px: float) -> np.ndarray:
        dcfg = self.cfg["derive"]
        hs, gradient = dcfg["hillshade"], dcfg["band_gradient"]
        # Hillshade from the full DEM (land included) so the coast edge isn't a false cliff.
        # Levels coarser than the pixels are interpolated (averaging would give blocky steps),
        # finer ones averaged (`stack.read`).
        zf = np.minimum(self._read("dem_full", tr, shp), hs["land_cap_m"])
        zfac = self._z_factor(z)
        rgb = render.relief_rgb(zf, px, self.ramp, hs, zfac, gradient)
        if zfac != hs["z_factor"] and z >= self.full_zoom:
            # Areas whose relief ends at this zoom are shaded as at the max zoom (ADR-031): the
            # app shows their last tiles enlarged next to max-zoom tiles of finer areas.
            cl = render.fill_nearest(self._read("cell", tr, shp))
            ends = relief_zoom(self.cfg["tiles"], self.lat, cl) <= z
            if ends.any():
                from scipy.ndimage import gaussian_filter

                wgt = gaussian_filter(
                    ends.astype("float64"), self.cfg["fine_blend_m"] / 2 / px
                )[..., None]
                alt = render.relief_rgb(zf, px, self.ramp, hs, hs["z_factor"], gradient)
                rgb = (rgb * (1 - wgt) + alt * wgt).round().astype("uint8")
        a = tiles.water_alpha(self.shore_merc, tr, shp)
        if (
            self.area is not None
        ):  # cut at the polygon (outputs are stored a little past it)
            a = tiles.inside_alpha(self.area_merc, a, tr)
        a[np.isnan(zf)] = 0  # no data (the water-only DEM is NaN wherever this is)
        return np.dstack([rgb, a])


@dataclass
class Dem:
    work: Path
    cap_m: float
    quantum_m: float

    def __call__(self, z: int, tr, shp, px: float) -> np.ndarray:
        # Land capped (the app draws land on top; avoids cliff noise), rounded (compression).
        zz = stack.read(self.work, "dem_full", "EPSG:3857", tr, shp)
        zz = np.minimum(zz, self.cap_m)
        return render.terrarium(np.round(zz / self.quantum_m) * self.quantum_m)
