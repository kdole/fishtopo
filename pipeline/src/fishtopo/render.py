"""Per-zoom rendering: hillshade, depth bands, Terrarium DEM (ADR-008, ADR-012)."""

from __future__ import annotations

import subprocess
import tempfile
from pathlib import Path

import numpy as np
import rasterio
from affine import Affine

FT_PER_M = 1 / 0.3048


def load_ramp(path: Path) -> tuple[np.ndarray, np.ndarray]:
    """(upper depth edges in ft, colors uint8 Nx3) from styles/ramps/depth-ft.txt."""
    edges, colors = [], []
    for line in path.read_text().splitlines():
        line = line.split("#")[0].strip()
        if not line:
            continue
        d, r, g, b = line.split()
        edges.append(float(d))
        colors.append((int(r), int(g), int(b)))
    return np.array(edges), np.array(colors, dtype="float64")


def band_colors(
    depth_ft: np.ndarray, edges: np.ndarray, colors: np.ndarray, gradient: float
) -> np.ndarray:
    """RGB float (H,W,3) for depths (ft, positive down). Stepped bands, slightly lighter toward each band's
    deep edge so variation inside a band still shows. Above MLLW (drying) uses the first band."""
    d = np.nan_to_num(depth_ft, nan=0.0)
    idx = np.clip(np.searchsorted(edges, d, side="left"), 0, len(edges) - 1)
    lo = np.where(idx > 0, edges[np.maximum(idx - 1, 0)], np.minimum(d, 0))
    hi = edges[idx]
    span = np.where(np.isfinite(hi - lo) & (hi - lo > 0) & (hi < 1e4), hi - lo, 1.0)
    t = np.clip((d - lo) / span, 0, 1)[..., None]
    base = colors[idx]
    return base + (255 - base) * gradient * t


def fill_nearest(z: np.ndarray) -> np.ndarray:
    """NaN → nearest data value, so data edges aren't shaded as cliffs."""
    from scipy.ndimage import distance_transform_edt

    nan = np.isnan(z)
    if not nan.any() or nan.all():
        return np.nan_to_num(z)
    _, (iy, ix) = distance_transform_edt(nan, return_indices=True)
    return z[iy, ix]


def soft_limit_deg(s_deg: np.ndarray, knee: float, top: float) -> np.ndarray:
    """Slope angles unchanged up to `knee`, then bending smoothly towards `top` (never reached):
    knee + (top − knee)·tanh((s − knee)/(top − knee)). Continuous with slope 1 at the knee."""
    w = top - knee
    return np.where(s_deg <= knee, s_deg, knee + w * np.tanh((s_deg - knee) / w))


def hillshade(
    z: np.ndarray,
    cell: float,
    z_factor: float,
    altitude: float = 45.0,
    azimuth: float = 315.0,
    multidirectional: bool = False,
    slope_limit: tuple[float, float] | None = None,
) -> np.ndarray:
    """Hillshade 0..1 (flat ≈ sin(alt)), quantized like `gdaldem hillshade` (identical output for one
    light). One light at `azimuth` (Horn's gradient, edges replicated), or `-multidirectional` via gdaldem
    (lights at 225/270/315/360°, USGS OF 92-422, softer). `slope_limit` = (knee, top) degrees: the
    exaggerated slope is bent by `soft_limit_deg`, keeping its direction, so steep ground shaded at a big
    z-factor isn't black (ADR-038)."""
    zz = fill_nearest(z).astype("float32").astype("float64")  # as gdaldem read it
    if multidirectional:
        return gdaldem_hillshade(zz, cell, z_factor, altitude, ["-multidirectional"])
    p = np.pad(zz, 1, mode="edge")
    a, b, c = p[:-2, :-2], p[:-2, 1:-1], p[:-2, 2:]
    d, f = p[1:-1, :-2], p[1:-1, 2:]
    g, h, i = p[2:, :-2], p[2:, 1:-1], p[2:, 2:]
    # Gradient (Horn): dz/d(east), dz/d(north); rows run south.
    ze = z_factor * ((c + 2 * f + i) - (a + 2 * d + g)) / (8 * cell)
    zn = z_factor * ((a + 2 * b + c) - (g + 2 * h + i)) / (8 * cell)
    if slope_limit is not None:
        mag = np.hypot(ze, zn)
        s = np.degrees(np.arctan(mag))
        lim = np.tan(np.radians(soft_limit_deg(s, *slope_limit)))
        k = np.divide(lim, mag, out=np.ones_like(mag), where=mag > 0)
        ze, zn = ze * k, zn * k
    alt, az = np.radians(altitude), np.radians(azimuth)
    cang = (np.sin(alt) - np.cos(alt) * (ze * np.sin(az) + zn * np.cos(az))) / np.sqrt(
        1 + ze**2 + zn**2
    )
    return np.round(1 + 254 * np.clip(cang, 0, 1)) / 255.0


def gdaldem_hillshade(
    zz: np.ndarray, cell: float, z_factor: float, altitude: float, light: list[str]
) -> np.ndarray:
    """`gdaldem hillshade` with `light` (["-multidirectional"] or ["-az", "315"]), 0..1; only the cell
    size matters, so a dummy CRS is used."""
    with tempfile.TemporaryDirectory() as td:
        src, dst = Path(td) / "z.tif", Path(td) / "hs.tif"
        prof = {
            "driver": "GTiff",
            "width": zz.shape[1],
            "height": zz.shape[0],
            "count": 1,
            "dtype": "float32",
            "crs": "EPSG:3857",
            "transform": Affine(cell, 0, 0, 0, -cell, 0),
        }
        with rasterio.open(src, "w", **prof) as d:
            d.write(zz.astype("float32"), 1)
        subprocess.run(
            [
                "gdaldem",
                "hillshade",
                "-q",
                *light,
                "-compute_edges",
                "-alt",
                str(altitude),
                "-z",
                str(z_factor),
                str(src),
                str(dst),
            ],
            check=True,
        )
        with rasterio.open(dst) as d:
            return d.read(1).astype("float64") / 255.0


def relief_rgb(
    z_m: np.ndarray, cell: float, ramp, hs_cfg: dict, z_factor: float, gradient: float
) -> np.ndarray:
    edges, colors = ramp
    rgb = band_colors(-z_m * FT_PER_M, edges, colors, gradient)
    hs = hillshade(
        z_m,
        cell,
        z_factor,
        hs_cfg["altitude"],
        hs_cfg.get("azimuth", 315),
        hs_cfg.get("multidirectional", False),
        slope_limit(hs_cfg),
    )
    flat = np.sin(np.radians(hs_cfg["altitude"]))
    f = np.clip(hs / flat, 0, 1.6)[..., None]
    s = hs_cfg["strength"]
    out = rgb * ((1 - s) + s * f)
    return np.clip(out, 0, 255).astype("uint8")


def slope_limit(hs_cfg: dict) -> tuple[float, float] | None:
    """(knee, top) degrees from the hillshade config, or None when `slope_limit_deg` isn't set."""
    v = hs_cfg.get("slope_limit_deg")
    return None if v is None else (float(v[0]), float(v[1]))


def terrarium(z_m: np.ndarray) -> np.ndarray:
    """Terrarium encoding: elevation = R*256 + G + B/256 − 32768. NaN → 0 m."""
    v = np.nan_to_num(z_m, nan=0.0) + 32768.0
    r = np.floor(v / 256)
    g = np.floor(v - r * 256)
    b = np.floor((v - np.floor(v)) * 256)
    return np.stack([r, g, b], axis=-1).clip(0, 255).astype("uint8")
