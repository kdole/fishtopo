import { describe, expect, it } from "vitest";
import { FreshCache, HeadSource, PartsSource, ranges, WholeSource } from "./parts";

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

describe("WholeSource", () => {
  const file = Uint8Array.from({ length: 25 }, (_, i) => i);
  const fake = (cut: number) => {
    const asked: string[] = [];
    const make = (u: string) => ({
      getKey: () => u,
      getBytes: async (o: number, n: number) => {
        asked.push(`${u.split("?")[1] ? "again" : "first"} ${o}+${n}`);
        return { data: file.slice(o, o + Math.min(n, u.includes("?") ? n : cut)).buffer, etag: "e" };
      },
    });
    return { asked, src: new WholeSource("f", make("f"), make) };
  };
  it("passes whole answers through", async () => {
    const { asked, src } = fake(99);
    expect([...new Uint8Array((await src.getBytes(3, 4)).data)]).toEqual([3, 4, 5, 6]);
    expect(asked).toEqual(["first 3+4"]);
  });
  it("asks again past the cache when an answer comes back short", async () => {
    const { asked, src } = fake(2);
    const r = await src.getBytes(3, 4);
    expect([...new Uint8Array(r.data)]).toEqual([3, 4, 5, 6]);
    expect(r.etag).toBe("e");
    expect(asked).toEqual(["first 3+4", "again 3+4"]);
  });
  it("lets a read from the start be short (a small file)", async () => {
    const { asked, src } = fake(2);
    expect((await src.getBytes(0, 10)).data.byteLength).toBe(2);
    expect(asked).toEqual(["first 0+10"]);
  });
});

describe("FreshCache", () => {
  it("asks again for a header or directory that failed to arrive", async () => {
    let asked = 0;
    const src = { getKey: () => "k", getBytes: async () => (asked++, Promise.reject(new Error("offline"))) };
    const c = new FreshCache();
    for (const n of [1, 2]) {
      await expect(c.getHeader(src)).rejects.toThrow("offline");
      expect(asked).toBe(n);
    }
    for (const n of [3, 4]) {
      await expect(c.getDirectory(src, 100, 10, { etag: "e" } as never)).rejects.toThrow("offline");
      expect(asked).toBe(n);
    }
    expect(c.cache.size + c.pendingFetches.size).toBe(0);
  });
});
