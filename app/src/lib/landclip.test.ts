import { expect, test } from "vitest";
import { isLand, type Ring, tilePaths, worldRings } from "./landclip";

const lonOf = (x: number) => x * 360 - 180;
const latOf = (y: number) => (Math.atan(Math.sinh(Math.PI * (1 - 2 * y))) * 180) / Math.PI;
const ring = (pts: [number, number][]): Ring => pts.map(([x, y]) => [lonOf(x), latOf(y)]);

/** Even-odd test of a pixel against all paths, as canvas fill("evenodd") does. */
function inside(paths: number[][], px: number, py: number): boolean {
  let odd = false;
  for (const p of paths) {
    for (let i = 0, j = p.length - 2; i < p.length; j = i, i += 2) {
      const [xi, yi, xj, yj] = [p[i]!, p[i + 1]!, p[j]!, p[j + 1]!];
      if (yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) odd = !odd;
    }
  }
  return odd;
}

test("a square in pixels of its tile", () => {
  const r = worldRings([[ring([[0.5, 0.5], [0.625, 0.5], [0.625, 0.625], [0.5, 0.625], [0.5, 0.5]])]]);
  const [p] = tilePaths(r, 2, 2, 2, 256); // tile covers world 0.5–0.75
  expect(p!.slice(0, 6).map((v) => Math.round(v))).toEqual([0, 0, 128, 0, 128, 128]);
  expect(tilePaths(r, 2, 0, 0, 256)).toEqual([]);
});

test("thinning points outside the tile doesn't change what is inside", () => {
  // A wiggly coast with a hole and an island, and a tile in the middle of it.
  const coast: [number, number][] = [];
  for (let i = 0; i <= 4000; i++) coast.push([0.5 + 0.02 * Math.sin(i / 37) + 0.004 * Math.sin(i / 5), 0.2 + (0.6 * i) / 4000]);
  const land = [...coast, [0.9, 0.8], [0.9, 0.2], coast[0]!] as [number, number][];
  const lake: [number, number][] = [[0.53, 0.5], [0.54, 0.5], [0.54, 0.51], [0.53, 0.5]];
  const isle: [number, number][] = [[0.472, 0.49], [0.474, 0.49], [0.474, 0.493], [0.472, 0.49]];
  const r = worldRings([[ring(land), ring(lake)], [ring(isle)]]);
  for (const [z, x, y] of [[4, 8, 8], [4, 7, 7], [6, 31, 32], [8, 130, 128], [8, 200, 128]] as const) {
    const n = 2 ** z;
    const full = r.map(({ pts }) => Array.from(pts, (v, i) => (v * n - (i % 2 ? y : x)) * 256));
    const thin = tilePaths(r, z, x, y, 256);
    for (let px = 3.3; px < 256; px += 17) {
      for (let py = 2.7; py < 256; py += 17) expect(inside(thin, px, py)).toBe(inside(full, px, py));
    }
  }
  expect(tilePaths(r, 8, 200, 128, 256).flat().length).toBeLessThan(400); // was 8,000 numbers
});

test("tells land from water, also inland of where the coastline ends", () => {
  const box = (w: number, s: number, e: number, n: number): [number, number][] => [[w, s], [e, s], [e, n], [w, n], [w, s]];
  // An island, and a coast with a bay in it
  const rings = worldRings([[box(-123.1, 37.6, -123, 37.7)], [box(-122.5, 37, -121.8, 38), box(-122.4, 37.4, -122.2, 37.8)]]);
  const at = (lon: number, lat = 37.65) => isLand(rings, lon, lat);
  expect([-124, -123.05, -122.7, -122.45, -122.3, -122, -121].map((x) => at(x))).toEqual([false, true, false, true, false, true, true]);
  expect(at(-121, 36)).toBe(false); // south of the file: nobody knows
});
