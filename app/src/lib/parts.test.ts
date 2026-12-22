import { describe, expect, it } from "vitest";
import { HeadSource, PartsSource, ranges } from "./parts";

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

describe("HeadSource", () => {
  const file = Uint8Array.from({ length: 25 }, (_, i) => i);
  const source = (fail = false) => {
    const asked: [number, number][] = [];
    const getBytes = async (o: number, n: number) => {
      asked.push([o, n]);
      if (fail && asked.length === 1) throw new Error("offline");
      return { data: file.slice(o, o + n).buffer, etag: "e" };
    };
    return { asked, getBytes, getKey: () => "k" };
  };
  it("answers from one request inside the head, and asks for the rest", async () => {
    const s = source();
    const h = new HeadSource(s, 10);
    expect([...new Uint8Array((await h.getBytes(2, 3)).data)]).toEqual([2, 3, 4]);
    expect((await h.getBytes(0, 10)).etag).toBe("e");
    expect([...new Uint8Array((await h.getBytes(9, 3)).data)]).toEqual([9, 10, 11]);
    expect(s.asked).toEqual([[0, 10], [9, 3]]);
  });
  it("asks for a range the head came back too short to hold", async () => {
    const s = source();
    const short = { ...s, getBytes: async (o: number, n: number) => s.getBytes(o, o === 0 ? 6 : n) };
    const h = new HeadSource(short, 10);
    expect([...new Uint8Array((await h.getBytes(1, 2)).data)]).toEqual([1, 2]);
    expect([...new Uint8Array((await h.getBytes(4, 4)).data)]).toEqual([4, 5, 6, 7]);
    expect(s.asked).toEqual([[0, 6], [4, 4]]);
  });
  it("works range by range when the head can't be read", async () => {
    const s = source(true);
    expect([...new Uint8Array((await new HeadSource(s, 10).getBytes(2, 3)).data)]).toEqual([2, 3, 4]);
  });
});
