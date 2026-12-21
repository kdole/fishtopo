/** A PMTiles file published in pieces (ADR-061: Cloudflare doesn't cache files over 512 MB): byte ranges
 * read across the pieces, so the rest of the app sees one file. */

import { FetchSource, PMTiles, type RangeResponse, type Source } from "pmtiles";

/** A manifest's `parts` entry: every piece is `bytes` long but the last. */
export interface Parts {
  bytes: number;
  paths: string[];
}

/** [piece, offset in it, length] for each piece that [offset, offset + length) touches. */
export function ranges(offset: number, length: number, size: number, count: number): [number, number, number][] {
  const out: [number, number, number][] = [];
  for (let at = offset; at < offset + length; ) {
    const i = Math.floor(at / size);
    if (i >= count) break;
    const end = Math.min(offset + length, (i + 1) * size);
    out.push([i, at - i * size, end - at]);
    at = end;
  }
  return out;
}

export class PartsSource implements Source {
  constructor(
    private key: string,
    private size: number,
    private pieces: Pick<Source, "getBytes">[],
  ) {}

  getKey() {
    return this.key;
  }

  /** No ETag in the answer: each piece has its own, and PMTiles expects one per file. The pieces' URLs
   * never change content (ADR-042). */
  async getBytes(offset: number, length: number, signal?: AbortSignal): Promise<RangeResponse> {
    const got = await Promise.all(
      ranges(offset, length, this.size, this.pieces.length).map(([i, o, n]) =>
        this.pieces[i]!.getBytes(o, n, signal),
      ),
    );
    if (got.length === 1) return { data: got[0]!.data };
    const all = new Uint8Array(got.reduce((n, r) => n + r.data.byteLength, 0));
    let at = 0;
    for (const r of got) {
      all.set(new Uint8Array(r.data), at);
      at += r.data.byteLength;
    }
    return { data: all.buffer };
  }
}

/** The file at `url`, or its pieces read as one. `base`: what the pieces' paths are relative to. */
export function openTiles(url: string, base: string, parts?: Parts): PMTiles {
  if (!parts) return new PMTiles(url);
  return new PMTiles(new PartsSource(url, parts.bytes, parts.paths.map((p) => new FetchSource(base + p))));
}
