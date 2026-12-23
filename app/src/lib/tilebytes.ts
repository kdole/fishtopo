/** Tile bytes for the land map with as few requests as possible: a look in the directory before asking,
 * and one request for a tile that several map tiles need. */

import { findTile, type PMTiles, zxyToTileId } from "pmtiles";

export type TileBytes = (z: number, x: number, y: number, signal: AbortSignal) => Promise<ArrayBuffer | null>;

/** Whether the file has tile z/x/y, from its directories alone (kept in memory once read). */
export async function hasTile(pm: PMTiles, z: number, x: number, y: number, signal?: AbortSignal): Promise<boolean> {
  const header = await pm.getHeader();
  if (z < header.minZoom || z > header.maxZoom) return false;
  const id = zxyToTileId(z, x, y);
  let [offset, length] = [header.rootDirectoryOffset, header.rootDirectoryLength];
  for (let depth = 0; depth <= 3; depth++) {
    const entry = findTile(await pm.cache.getDirectory(pm.source, offset, length, header, signal), id);
    if (!entry) return false;
    if (entry.runLength > 0) return true;
    [offset, length] = [header.leafDirectoryOffset + entry.offset, entry.length];
  }
  return false;
}

/** `get` with one request per tile at a time, however many ask, and the last `keep` tiles held in memory.
 * The request is cancelled once everyone who asked has given up. */
export function shareTiles(get: TileBytes, keep = 64): TileBytes {
  interface Entry {
    data: Promise<ArrayBuffer | null>;
    abort: AbortController;
    users: number;
    done: boolean;
  }
  const entries = new Map<string, Entry>(); // least recently used first
  return (z, x, y, signal) => {
    if (signal.aborted) return Promise.reject(new DOMException("aborted", "AbortError"));
    const key = `${z}/${x}/${y}`;
    let e = entries.get(key);
    if (!e) {
      const abort = new AbortController();
      const made: Entry = { data: get(z, x, y, abort.signal), abort, users: 0, done: false };
      made.data.then(
        () => {
          made.done = true;
          for (const [k, old] of entries) {
            if (entries.size <= keep) break;
            if (old.done) entries.delete(k);
          }
        },
        () => entries.get(key) === made && entries.delete(key), // asked again next time
      );
      e = made;
    }
    entries.delete(key);
    entries.set(key, e);
    const entry = e;
    entry.users++;
    return new Promise((res, rej) => {
      const giveUp = () => {
        rej(new DOMException("aborted", "AbortError"));
        if (--entry.users > 0 || entry.done) return;
        if (entries.get(key) === entry) entries.delete(key);
        entry.abort.abort();
      };
      signal.addEventListener("abort", giveUp, { once: true });
      entry.data.then(res, rej).finally(() => {
        signal.removeEventListener("abort", giveUp);
      });
    });
  };
}
