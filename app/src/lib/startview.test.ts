import { expect, test } from "vitest";
import { type LonLat, startView } from "./startview";

/** Edges of the view in degrees (near the equator, where Mercator is square to 0.1 %). */
function edges(outline: LonLat[], w: number, h: number) {
  const { center, zoom } = startView(outline, w, h);
  const deg = 360 / (512 * 2 ** zoom);
  return {
    west: center[0] - (w / 2) * deg,
    east: center[0] + (w / 2) * deg,
    south: center[1] - (h / 2) * deg,
    north: center[1] + (h / 2) * deg,
  };
}

const box: LonLat[] = [[0, -1], [0, 1], [2, 1], [2, -1], [0, -1]];

test("a box is filled edge to edge in its tighter direction", () => {
  const wide = edges(box, 1000, 500);
  expect(wide.west).toBeCloseTo(0, 2);
  expect(wide.east).toBeCloseTo(2, 2);
  expect(wide.north - wide.south).toBeCloseTo(1, 2);
  const tall = edges(box, 500, 1000);
  expect(tall.south).toBeCloseTo(-1, 2);
  expect(tall.north).toBeCloseTo(1, 2);
  expect(tall.east - tall.west).toBeCloseTo(1, 2);
});

test("a slanted seaward side stays off screen", () => {
  // West edge runs from lon 0 at the top to lon 1 at the bottom.
  const slanted: LonLat[] = [[0, 1], [2, 1], [2, -1], [1, -1], [0, 1]];
  for (const [w, h] of [[1300, 800], [390, 750], [800, 800]] as const) {
    const e = edges(slanted, w, h);
    expect(e.west).toBeGreaterThan((1 - e.south) / 2 - 0.01); // the edge's lon at the view's south side
    expect(e.east).toBeLessThan(2.01);
    expect(e.south).toBeGreaterThan(-1.01);
    expect(e.north).toBeLessThan(1.01);
  }
});

test("a wide screen opens on the middle of the region, not where the sea is widest", () => {
  const slanted: LonLat[] = [[0, 1], [2, 1], [2, -1], [1, -1], [0, 1]];
  expect(startView(slanted, 1440, 800).center[1]).toBeCloseTo(0, 2);
});
