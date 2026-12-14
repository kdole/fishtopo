"""NAVD88 → MLLW (ADR-004)."""

from __future__ import annotations

import numpy as np


def mllw_offset(datum_cfg: dict, lat: float) -> float:
    """MLLW − NAVD88 (m) at a latitude, linearly interpolated between tide stations (clamped)."""
    if datum_cfg["method"] != "station_offset":
        raise NotImplementedError(datum_cfg["method"])
    st = sorted(datum_cfg["stations"], key=lambda s: s["lat"])
    return float(
        np.interp(lat, [s["lat"] for s in st], [s["mllw_minus_navd88_m"] for s in st])
    )


def navd88_to_mllw(z_navd88: np.ndarray, offset: float) -> np.ndarray:
    """Elevation above MLLW = elevation above NAVD88 − (MLLW − NAVD88)."""
    return z_navd88 - offset
