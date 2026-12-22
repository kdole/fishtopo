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

/** Reads the first `bytes` of a file in one request, at once, and answers from them (ADR-065). A PMTiles
 * file starts with its directories and its lowest zooms: all the first view needs, else dozens of requests,
 * one after another in Chrome (it does one request per URL at a time). */
export class HeadSource implements Source {
  private head: Promise<RangeResponse | null>;

  constructor(
    private rest: Source,
    private bytes: number,
  ) {
    this.head = rest.getBytes(0, bytes).catch(() => null); // then every range on its own
  }

  getKey() {
    return this.rest.getKey();
  }

  async getBytes(offset: number, length: number, signal?: AbortSignal, etag?: string): Promise<RangeResponse> {
    if (offset + length <= this.bytes) {
      const head = await this.head;
      // Only when the read-ahead really holds the range (a short answer would cut a tile).
      if (head && offset + length <= head.data.byteLength) return { ...head, data: head.data.slice(offset, offset + length) };
    }
    return this.rest.getBytes(offset, length, signal, etag);
  }
}

/** The file at `url`, or its pieces read as one. `base`: what the pieces' paths are relative to;
 * `head`: bytes to read ahead from the start (`HeadSource`). */
export function openTiles(url: string, base: string, parts?: Parts, head = 0): PMTiles {
  const src = parts
    ? new PartsSource(url, parts.bytes, parts.paths.map((p) => new FetchSource(base + p)))
    : new FetchSource(url);
  return new PMTiles(head ? new HeadSource(src, head) : src);
}
