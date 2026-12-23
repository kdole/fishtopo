import { describe, expect, it } from "vitest";
import { blank, decodeElevations, dryingAlpha } from "./drying";

describe("decodeElevations", () => {
  it("decodes Terrarium and marks transparent pixels as no data", () => {
    // 0 m = 32768 → r 128, g 0, b 0; −1 m → r 127, g 255.
    const e = decodeElevations(new Uint8ClampedArray([128, 0, 0, 255, 127, 255, 0, 255, 128, 0, 0, 0]));
    expect(e[0]).toBe(0);
    expect(e[1]).toBe(-1);
    expect(e[2]).toBeNaN();
  });
});

describe("dryingAlpha", () => {
  it("is opaque above MLLW, clear below, soft across the line", () => {
    // 2 × 1 grid: −1 m | +1 m, sampled across at 4 px.
    const a = dryingAlpha(new Float32Array([-1, 1]), 2, 1, 0, 0, 0.5, 4);
    const row = Array.from(a.slice(0, 4));
    expect(row[0]).toBe(0);
    expect(row[3]).toBe(255);
    expect(row[1]).toBe(0); // −0.5 m
    expect(row[2]).toBe(255); // +0.5 m
  });

  it("treats no data as not drying", () => {
    const a = dryingAlpha(new Float32Array([NaN, NaN, NaN, NaN]), 2, 2, 0, 0, 1, 2);
    expect(Array.from(a)).toEqual([0, 0, 0, 0]);
  });

  it("gives half alpha at exactly 0 m", () => {
    const a = dryingAlpha(new Float32Array([0]), 1, 1, 0, 0, 1, 1);
    expect(a[0]).toBe(128);
  });
});

describe("blank", () => {
  it("clears the marked squares of the tile's part only", () => {
    // 4 × 4 grid, the tile in its lower right 2 × 2: its second and third squares go.
    const e = new Float32Array(16);
    blank(e, 4, 2, 2, 2, [false, true, true, false]);
    expect([...e.keys()].filter((i) => Number.isNaN(e[i]))).toEqual([11, 14]);
  });
});
