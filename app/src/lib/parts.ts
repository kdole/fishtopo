/** A PMTiles file published in pieces (ADR-061: Cloudflare doesn't cache files over 512 MB): byte ranges
 * read across the pieces, so the rest of the app sees one file. */

import { FetchSource, type Header, PMTiles, type RangeResponse, SharedPromiseCache, type Source } from "pmtiles";
import { retrying } from "./retry";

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

/** A file whose ranges must come back whole. Now and then Chrome and Safari hand back a cut-off body for
 * a range request (2,116 of a photo tile's 12,094 bytes, 2026-12-21; the server sent them all), likely a
 * cache entry left by a request cancelled mid-download. A short answer is asked for once more under
 * another URL (a query string), which no cache holds. Reads from the start may be short (a small file).
 * A dropped connection is asked again too (ADR-081). */
export class WholeSource implements Source {
  constructor(
    private url: string,
    private src: Source = new FetchSource(url),
    private retry: (url: string) => Source = (u) => new FetchSource(u),
  ) {}

  getKey() {
    return this.src.getKey();
  }

  async getBytes(offset: number, length: number, signal?: AbortSignal, etag?: string): Promise<RangeResponse> {
    const r = await retrying(() => this.src.getBytes(offset, length, signal, etag), { signal });
    if (offset === 0 || r.data.byteLength >= length) return r;
    console.warn(`${this.url} ${offset}+${length}: ${r.data.byteLength} bytes; asking again`);
    const again = await this.retry(`${this.url}?whole=${Date.now()}`).getBytes(offset, length, signal);
    if (again.data.byteLength < length) throw new Error(`${this.url} ${offset}+${length}: ${again.data.byteLength} bytes, twice`);
    return { ...r, data: again.data };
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

/** PMTiles' cache of headers and directories, without what failed to arrive: it keeps those failures, so one
 * dropped request would blank a layer, or an area of it, until the page is reloaded (ADR-081). */
export class FreshCache extends SharedPromiseCache {
  private async forget<T>(key: string, asked: Promise<T>): Promise<T> {
    const entry = this.cache.get(key); // set by the call that made `asked`
    try {
      return await asked;
    } catch (e) {
      if (entry && this.cache.get(key) === entry) {
        this.cache.delete(key);
        this.pendingFetches.delete(key);
      }
      throw e;
    }
  }

  override getHeader(source: Source) {
    return this.forget(source.getKey(), super.getHeader(source));
  }

  override getDirectory(source: Source, offset: number, length: number, header: Header, signal?: AbortSignal) {
    const key = `${source.getKey()}|${header.etag || ""}|${offset}|${length}`; // as PMTiles makes it
    return this.forget(key, super.getDirectory(source, offset, length, header, signal));
  }
}

/** The file at `url`, or its pieces read as one. `base`: what the pieces' paths are relative to;
 * `head`: bytes to read ahead from the start (`HeadSource`). */
export function openTiles(url: string, base: string, parts?: Parts, head = 0): PMTiles {
  const src = parts
    ? new PartsSource(url, parts.bytes, parts.paths.map((p) => new WholeSource(base + p)))
    : new WholeSource(url);
  return new PMTiles(head ? new HeadSource(src, head) : src, new FreshCache());
}
