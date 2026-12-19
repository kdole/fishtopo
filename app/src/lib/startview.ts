/** The first view: as far out as the region still fills the screen, with no empty sea at any edge. */

export type LonLat = [number, number];

const ROWS = 400;
const mercX = (lon: number) => (lon + 180) / 360; // world = 0…1, y down, as MapLibre
const mercY = (lat: number) => (1 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / Math.PI) / 2;

/**
 * Largest screen-shaped rectangle inside the region, as a map centre and zoom. The region's outline
 * follows the coast on its east side, where the base map has land to show, so there the rectangle may
 * reach the outline's easternmost point; on the other sides it stays inside the outline.
 */
export function startView(outline: LonLat[], widthPx: number, heightPx: number): { center: LonLat; zoom: number } {
  const pts = outline.map(([lon, lat]) => [mercX(lon), mercY(lat)] as const);
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  const east = Math.max(...xs);
  const top = Math.min(...ys);
  const step = (Math.max(...ys) - top) / ROWS;

  // The outline's west edge along the middle of each row.
  const west = Array.from({ length: ROWS }, (_, i) => {
    const y = top + (i + 0.5) * step;
    let x = east;
    pts.forEach(([x1, y1], k) => {
      const [x2, y2] = pts[(k + 1) % pts.length]!;
      if (y1 > y !== y2 > y) x = Math.min(x, x1 + ((y - y1) / (y2 - y1)) * (x2 - x1));
    });
    return x;
  });

  // Every run of rows: the rectangle it allows is limited by its height or by its narrowest row.
  const aspect = widthPx / heightPx;
  let best = { h: 0, x: 0, y: 0 };
  for (let i = 0; i < ROWS; i++) {
    let w = -Infinity;
    for (let j = i; j < ROWS; j++) {
      w = Math.max(w, west[j]!);
      const h = Math.min((j - i + 1) * step, (east - w) / aspect);
      if (h > best.h) best = { h, x: (w + east) / 2, y: top + ((i + j + 1) / 2) * step };
    }
  }
  const lat = (Math.atan(Math.sinh(Math.PI * (1 - 2 * best.y))) * 180) / Math.PI;
  return { center: [best.x * 360 - 180, lat], zoom: Math.log2(heightPx / (best.h * 512)) };
}
