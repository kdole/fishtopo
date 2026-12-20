/** Which part of a map tile is land: geometry for clipping raster land maps to the coastline. */

export type Ring = [number, number][];

/** Polygon or MultiPolygon coordinates → every ring in Web Mercator world units (0..1, y down), with its bbox. */
export interface WorldRing {
  pts: Float64Array; // x0, y0, x1, y1, …
  box: [number, number, number, number]; // min x, min y, max x, max y
}

export function worldRings(polygons: Ring[][]): WorldRing[] {
  return polygons.flat().map((ring) => {
    const pts = new Float64Array(ring.length * 2);
    const box: WorldRing["box"] = [Infinity, Infinity, -Infinity, -Infinity];
    ring.forEach(([lon, lat], i) => {
      const x = (lon + 180) / 360;
      const y = (1 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / Math.PI) / 2;
      pts[2 * i] = x;
      pts[2 * i + 1] = y;
      box[0] = Math.min(box[0], x);
      box[1] = Math.min(box[1], y);
      box[2] = Math.max(box[2], x);
      box[3] = Math.max(box[3], y);
    });
    return { pts, box };
  });
}

/** Rings touching tile z/x/y as pixel paths in a `size` px tile; fill them with the even-odd rule.
 * Empty when the tile is all sea. Runs of points past the same side of the tile are thinned to their
 * ends, so a long coast costs little in a tile that sees a small piece of it. */
export function tilePaths(rings: WorldRing[], z: number, x: number, y: number, size: number): number[][] {
  const n = 2 ** z;
  const pad = 4 / size;
  const out: number[][] = [];
  for (const { pts, box } of rings) {
    if (box[0] * n > x + 1 + pad || box[2] * n < x - pad || box[1] * n > y + 1 + pad || box[3] * n < y - pad) continue;
    const path: number[] = [];
    const side = (i: number) => {
      const u = pts[i]! * n - x;
      const v = pts[i + 1]! * n - y;
      return (u < -pad ? 1 : u > 1 + pad ? 2 : 0) | (v < -pad ? 4 : v > 1 + pad ? 8 : 0);
    };
    let run = 0; // sides shared by every point since the last one kept
    let cur = side(0);
    for (let i = 0; i < pts.length; i += 2) {
      const next = i + 2 < pts.length ? side(i + 2) : 0;
      // Drop a point only while the whole run, up to the next point, lies beyond one common side:
      // the line that replaces it then can't cross the tile.
      run &= cur;
      if (!(run & next)) {
        path.push((pts[i]! * n - x) * size, (pts[i + 1]! * n - y) * size);
        run = cur;
      }
      cur = next;
    }
    if (path.length >= 6) out.push(path);
  }
  return out;
}
