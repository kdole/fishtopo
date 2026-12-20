/** The drying strip (ground between low and high water) as an alpha mask, from the depth tiles: where
 * the photo shows through the bathymetry's red. Elevations in metres, positive up relative to MLLW. */

import { decodeTerrarium } from "./depth";

/** Terrarium RGBA pixels → elevations; transparent pixels (no data) → NaN. */
export function decodeElevations(rgba: Uint8ClampedArray): Float32Array {
  const out = new Float32Array(rgba.length / 4);
  for (let i = 0; i < out.length; i++) {
    out[i] = rgba[4 * i + 3] ? decodeTerrarium(rgba[4 * i]!, rgba[4 * i + 1]!, rgba[4 * i + 2]!) : NaN;
  }
  return out;
}

/**
 * Alpha (0–255) of a `size` px output tile: 255 where the ground is above MLLW, 0 below, a soft edge
 * of ±`softM` across the line. Each output pixel samples `elev` (w × h, row-major) bilinearly at
 * (x0 + (i + ½) · step − ½, y0 + (j + ½) · step − ½), clamped to the grid; NaN counts as not drying.
 */
export function dryingAlpha(
  elev: Float32Array,
  w: number,
  h: number,
  x0: number,
  y0: number,
  step: number,
  size: number,
  softM = 0.1,
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(size * size);
  const at = (x: number, y: number) => elev[Math.min(h - 1, Math.max(0, y)) * w + Math.min(w - 1, Math.max(0, x))]!;
  for (let j = 0; j < size; j++) {
    const v = y0 + (j + 0.5) * step - 0.5;
    const y = Math.floor(v);
    const fy = v - y;
    for (let i = 0; i < size; i++) {
      const u = x0 + (i + 0.5) * step - 0.5;
      const x = Math.floor(u);
      const fx = u - x;
      const e =
        (at(x, y) * (1 - fx) + at(x + 1, y) * fx) * (1 - fy) + (at(x, y + 1) * (1 - fx) + at(x + 1, y + 1) * fx) * fy;
      if (!(e > -softM)) continue; // NaN too
      out[j * size + i] = Math.min(255, Math.round(((e + softM) / (2 * softM)) * 255));
    }
  }
  return out;
}
