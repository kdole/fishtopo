import { describe, expect, it } from "vitest";
import { decodeGrid, type GridHeader, valueAt } from "./valuegrid";

const header = (over: Partial<GridHeader> = {}): GridHeader => ({
  width: 4,
  height: 3,
  dtype: "int16",
  byte_order: "little",
  bbox: [-126.55, 36.2, -121.7, 40.35],
  nodata: -32768,
  scale: 0.001,
  offset: 15,
  transform: null,
  layer: "sst_72h",
  ...over,
});
const bytes = (raw: number[]) => {
  const v = new DataView(new ArrayBuffer(raw.length * 2));
  raw.forEach((r, i) => v.setInt16(2 * i, r, true));
  return v.buffer;
};
const rest = (n: number) => Array<number>(n).fill(0);

describe("value grids", () => {
  it("apply scale, offset and no data", () => {
    const { values } = decodeGrid(header(), bytes([0, 1000, -32768, -1000, ...rest(8)]));
    expect([...values.slice(0, 4)].map((v) => +v.toFixed(3))).toEqual([15, 16, NaN, 14]);
  });
  it("undo a logarithm", () => {
    const { values } = decodeGrid(header({ offset: 0, transform: "log10" }), bytes([0, 1000, -1000, ...rest(9)]));
    expect([...values.slice(0, 3)].map((v) => +v.toFixed(3))).toEqual([1, 10, 0.1]);
  });
  it("refuse a file of the wrong size or kind", () => {
    expect(() => decodeGrid(header(), bytes([1, 2, 3]))).toThrow(/expected 24/);
    expect(() => decodeGrid(header({ dtype: "float32" }), bytes(rest(12)))).toThrow(/float32/);
  });
  it("find the cell of a position, by Mercator rows", () => {
    const g = decodeGrid(header({ scale: 1, offset: 0 }), bytes([...Array(12).keys()]));
    expect(valueAt(g, -126.54, 40.34)).toBe(0); // north-west corner
    expect(valueAt(g, -121.71, 36.21)).toBe(11); // south-east corner
    // A third of the way down in degrees is 38.967°; in Mercator the first row ends at about 38.99°.
    expect(valueAt(g, -126.54, 38.98)).toBe(4);
    for (const [lon, lat] of [[-127, 38], [-122, 41], [-121, 38], [-122, 36]] as const) expect(valueAt(g, lon, lat)).toBeNaN();
  });
});
