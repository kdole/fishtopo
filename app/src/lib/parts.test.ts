import { describe, expect, it } from "vitest";
import { PartsSource, ranges } from "./parts";

describe("ranges", () => {
  it("stays in one piece or crosses into the next", () => {
    expect(ranges(3, 4, 10, 3)).toEqual([[0, 3, 4]]);
    expect(ranges(10, 5, 10, 3)).toEqual([[1, 0, 5]]);
    expect(ranges(8, 14, 10, 3)).toEqual([
      [0, 8, 2],
      [1, 0, 10],
      [2, 0, 2],
    ]);
  });
  it("stops at the last piece", () => {
    expect(ranges(18, 10, 10, 2)).toEqual([[1, 8, 2]]);
  });
});

describe("PartsSource", () => {
  const file = Uint8Array.from({ length: 25 }, (_, i) => i);
  const piece = (a: number, b: number) => ({
    getBytes: async (o: number, n: number) => ({ data: file.slice(a, b).slice(o, o + n).buffer, etag: `${a}` }),
  });
  const src = new PartsSource("k", 10, [piece(0, 10), piece(10, 20), piece(20, 25)]);
  it("reads the same bytes as the whole file, without an ETag", async () => {
    for (const [o, n] of [[0, 5], [5, 10], [8, 15], [20, 5]] as const) {
      const r = await src.getBytes(o, n);
      expect([...new Uint8Array(r.data)]).toEqual([...file.slice(o, o + n)]);
      expect(r.etag).toBeUndefined();
    }
  });
});
