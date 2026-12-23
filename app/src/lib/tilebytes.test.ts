import { PMTiles, type Source, zxyToTileId } from "pmtiles";
import { describe, expect, it } from "vitest";
import { hasTile, shareTiles } from "./tilebytes";

/** A `get` answered by hand. */
function manual() {
  const calls: { key: string; signal: AbortSignal; res: (b: ArrayBuffer | null) => void; rej: (e: Error) => void }[] = [];
  const get = (z: number, x: number, y: number, signal: AbortSignal) =>
    new Promise<ArrayBuffer | null>((res, rej) => calls.push({ key: `${z}/${x}/${y}`, signal, res, rej }));
  return { calls, get };
}
const live = () => new AbortController().signal;

describe("shareTiles", () => {
  it("asks once for a tile several want, and not again while it's kept", async () => {
    const { calls, get } = manual();
    const share = shareTiles(get);
    const both = Promise.all([share(15, 1, 2, live()), share(15, 1, 2, live())]);
    const b = new ArrayBuffer(3);
    calls[0]!.res(b);
    expect(await both).toEqual([b, b]);
    expect(await share(15, 1, 2, live())).toBe(b);
    expect(calls.length).toBe(1);
  });

  it("cancels only when everyone has given up, then asks anew", async () => {
    const { calls, get } = manual();
    const share = shareTiles(get);
    const [a, b] = [new AbortController(), new AbortController()];
    const first = share(15, 1, 2, a.signal);
    const second = share(15, 1, 2, b.signal);
    a.abort();
    await expect(first).rejects.toThrow("aborted");
    expect(calls[0]!.signal.aborted).toBe(false);
    b.abort();
    await expect(second).rejects.toThrow("aborted");
    expect(calls[0]!.signal.aborted).toBe(true);
    void share(15, 1, 2, live());
    expect(calls.length).toBe(2);
  });

  it("doesn't keep a failure", async () => {
    const { calls, get } = manual();
    const share = shareTiles(get);
    const p = share(15, 1, 2, live());
    calls[0]!.rej(new Error("offline"));
    await expect(p).rejects.toThrow("offline");
    void share(15, 1, 2, live());
    expect(calls.length).toBe(2);
  });

  it("drops the tiles used longest ago", async () => {
    let n = 0;
    const share = shareTiles(async () => (n++, null), 2);
    for (const x of [1, 2, 1, 3]) await share(1, x, 0, live()); // 2 goes
    await share(1, 1, 0, live());
    expect(n).toBe(3);
    await share(1, 2, 0, live());
    expect(n).toBe(4);
  });
});

describe("hasTile", () => {
  it("looks tiles up in the directory without reading them", async () => {
    // A minimal file: header, then an uncompressed root directory with one run of two tiles.
    const id = zxyToTileId(3, 2, 5);
    const varint = (v: number): number[] => (v < 128 ? [v] : [(v % 128) + 128, ...varint(Math.floor(v / 128))]);
    const dir = [1, id, 2, 10, 1].flatMap(varint); // entries, id, run length, length, offset + 1
    const file = new Uint8Array(16384);
    file.set(new TextEncoder().encode("PMTiles"));
    file[7] = 3;
    const v = new DataView(file.buffer);
    v.setUint32(8, 127, true); // root directory's offset, length
    v.setUint32(16, dir.length, true);
    file.set([1, 1, 1, 4, 3, 3], 96); // clustered, no compression twice, webp, zooms 3–3
    file.set(dir, 127);
    const reads: number[] = [];
    const src: Source = {
      getKey: () => "t",
      getBytes: async (offset, length) => (reads.push(offset), { data: file.buffer.slice(offset, offset + length) }),
    };
    const pm = new PMTiles(src);
    expect(await hasTile(pm, 3, 2, 5)).toBe(true);
    expect(await hasTile(pm, 3, 0, 0)).toBe(false);
    expect(await hasTile(pm, 4, 2, 5)).toBe(false);
    expect(reads).toEqual([0]);
  });
});
