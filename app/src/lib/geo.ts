/** Distances and courses along rhumb lines (ADR-049): the straight line the Mercator map draws, and the
 * one a boat holding a constant compass course follows. */

export type LonLat = [number, number];

const R = 6_371_008.8; // mean Earth radius, as MapLibre's distanceTo
const M_PER_NM = 1852;
const M_PER_YD = 0.9144;
const YARDS_BELOW_NM = 0.25; // as the scale bar
const rad = (d: number) => (d * Math.PI) / 180;

/** Length (metres) and true course (0 ≤ degrees < 360) of the leg from a to b. */
export function leg(a: LonLat, b: LonLat): { m: number; course: number } {
  const p1 = rad(a[1]);
  const p2 = rad(b[1]);
  const dPhi = p2 - p1;
  const dLon = rad(((b[0] - a[0] + 540) % 360) - 180);
  const dPsi = Math.asinh(Math.tan(p2)) - Math.asinh(Math.tan(p1));
  const q = Math.abs(dPsi) > 1e-9 ? dPhi / dPsi : Math.cos(p1); // due east / west: 0 / 0
  return {
    m: Math.hypot(dPhi, q * dLon) * R,
    course: ((Math.atan2(dLon, dPsi) * 180) / Math.PI + 360) % 360,
  };
}

/** Where a leg of `m` metres on a true course ends: the inverse of `leg`. */
export function along([lon, lat]: LonLat, course: number, m: number): LonLat {
  const p1 = rad(lat);
  const dPhi = (m / R) * Math.cos(rad(course));
  const p2 = p1 + dPhi;
  const dPsi = Math.asinh(Math.tan(p2)) - Math.asinh(Math.tan(p1));
  const q = Math.abs(dPsi) > 1e-9 ? dPhi / dPsi : Math.cos(p1); // due east / west: 0 / 0
  return [lon + (((m / R) * Math.sin(rad(course))) / q) * (180 / Math.PI), (p2 * 180) / Math.PI];
}

/** Whether a point lies inside a ring (even-odd rule). */
export function inRing([x, y]: LonLat, ring: LonLat[]): boolean {
  let inside = false;
  ring.forEach(([x1, y1], i) => {
    const [x2, y2] = ring[(i + 1) % ring.length]!;
    if (y1 > y !== y2 > y && x < x1 + ((y - y1) / (y2 - y1)) * (x2 - x1)) inside = !inside;
  });
  return inside;
}

/** "0.04 nm", "12.3 nm": of tracks, always in one unit (Krishna) */
export const formatNm = (m: number) => `${(m / M_PER_NM).toFixed(m / M_PER_NM < 9.995 ? 2 : 1)} nm`;

/** "180 yd", "0.42 nm", "12.3 nm" */
export function formatDistance(m: number): string {
  const nm = m / M_PER_NM;
  if (nm < YARDS_BELOW_NM) return `${Math.round(m / M_PER_YD)} yd`;
  return formatNm(m);
}

/** "045° T": three digits, true north (no-break space). */
export function formatCourse(deg: number): string {
  return `${String(Math.round(deg) % 360).padStart(3, "0")}°\u00a0T`;
}
