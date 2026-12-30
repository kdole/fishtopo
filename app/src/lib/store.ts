/** Where marks, tracks and folders are kept (ADR-089, ADR-092): IndexedDB, behind an async interface that the
 * apps can fill with native storage. */
import { type Added, asFolder, asTrack, type Folder, type Library, type Measured, type NewTrack, ownColors, type Segment, type Track } from "./library";
import { asMark, type Filed, type Mark, movedMarks, readOldMarks } from "./marks";

export type Kind = keyof Library;
export type Ref = { kind: Kind; id: string };
/** Fields to set; undefined takes one away. */
export type Patch = Partial<Filed & Pick<Track, "name" | "note">>;

/** `open`: tracks being recorded, or never finished; they aren't in `tracks`. */
export type Stored = Library & { open: Track[]; unreadable: number };
/** What an import wrote, and what was there before (nothing, a note that it was deleted, or an older version). */
export type Undo = (Ref & { changed: string; before: unknown })[];
/** New points of one segment. */
export type Chunk = { seg: number; points: Segment };

export interface Store {
  /** Give a track other points and the numbers that go with them (ADR-103), whatever else of it has changed. False if it was deleted meanwhile. */
  reshape(id: string, numbers: Measured, segments: Segment[]): Promise<boolean>;
  /** Everything but the tracks' points, and how many entries couldn't be read (those stay stored as they are). */
  load(): Promise<Stored>;
  /** The points of these tracks. */
  points(ids: string[]): Promise<Map<string, Segment[]>>;
  /** Add or replace by id; the others aren't touched, so tabs don't undo each other. */
  put(kind: "marks", list: Mark[]): Promise<void>;
  put(kind: "folders", list: Folder[]): Promise<void>;
  /** Change some fields of what is stored now. Entries deleted meanwhile stay deleted. */
  patch(refs: Ref[], change: Patch): Promise<void>;
  /** Add and update what `pick` returns for what is stored now, all or nothing; returns what it was. */
  add(pick: (have: Stored) => Added): Promise<Added & { undo: Undo }>;
  /** Take that back. What was changed since stays as it is; returns how many marks and tracks that are. */
  undo(what: Undo): Promise<number>;
  /** Store a track being recorded and add to its points. */
  append(track: Track, chunks: Chunk[]): Promise<void>;
  /** Store a finished one, with these points instead of those it had. Other tabs hear of it now. */
  finish(track: NewTrack): Promise<void>;
  /** Delete, leaving a note of when: a later sync must not bring it back. What was in a folder stays. */
  remove(refs: Ref[]): Promise<void>;
  /** Called when another tab has changed something. */
  onChange(fn: () => void): void;
}

/** What stands in for a deleted entry. */
interface Deleted {
  id: string;
  changed: string;
  deleted: true;
}
const isDeleted = (r: unknown): r is Deleted => (r as Partial<Deleted> | null)?.deleted === true;

/** Where marks were until 2026-12 (ADR-049): only read now, never written. */
export const OLD_KEY = "fishtopo.marks";
const MOVED = "moved-marks"; // in "meta": the old text as last moved
const DB = "fishtopo";
const VERSION = 2; // 1: marks only
const STORES = ["marks", "tracks", "folders", "points", "meta"] as const;
type Stores = Record<(typeof STORES)[number], IDBObjectStore>;

/** Points are stored in numbered batches, so that a recording can add to them (ADR-089): key [track, n]. */
interface Batch {
  track: string;
  n: number;
  seg: number;
  data: Float64Array; // FIELDS of each point in turn
}
const FIELDS = ["t", "lat", "lon", "accuracy", "speed", "course"] as const;
const BATCH = 2000; // points
const batchesOf = (track: string) => IDBKeyRange.bound([track, 0], [track, Infinity]);

function toBatches(track: string, chunks: Chunk[], first = 0): Batch[] {
  const out: Batch[] = [];
  chunks.forEach(({ seg, points }) => {
    for (let i = 0; i < points.length; i += BATCH) {
      const data = Float64Array.from(points.slice(i, i + BATCH).flatMap((p) => FIELDS.map((f) => p[f])));
      out.push({ track, n: first + out.length, seg, data });
    }
  });
  return out;
}

function fromBatches(batches: Batch[]): Segment[] {
  const segments = new Map<number, Segment>();
  for (const { seg, data } of batches) {
    const s = segments.get(seg) ?? [];
    segments.set(seg, s);
    for (let i = 0; i + FIELDS.length <= data.length; i += FIELDS.length) {
      const [t, lat, lon, accuracy, speed, course] = data.subarray(i, i + FIELDS.length) as unknown as [number, number, number, number, number, number];
      s.push({ t, lat, lon, accuracy, speed, course });
    }
  }
  return [...segments.values()];
}

const done = <T>(r: IDBRequest<T>) =>
  new Promise<T>((ok, fail) => {
    r.onsuccess = () => ok(r.result);
    r.onerror = () => fail(r.error);
  });

/** A newer version of the app has upgraded the storage: this page can't use it until it is reloaded. */
export const isOutdated = (e: unknown) => e instanceof DOMException && e.name === "VersionError";

export function browserStore(): Store {
  let db: Promise<IDBDatabase> | null = null;
  const channel = "BroadcastChannel" in globalThis ? new BroadcastChannel("fishtopo.store") : null;

  const open = () =>
    (db ??= new Promise<IDBDatabase>((ok, fail) => {
      const r = indexedDB.open(DB, VERSION);
      r.onupgradeneeded = (ev) => {
        const make = (name: keyof Stores, keyPath?: string | string[]) => r.result.createObjectStore(name, keyPath ? { keyPath } : {});
        if (ev.oldVersion < 1) {
          make("marks", "id");
          make("meta");
        }
        make("tracks", "id");
        make("folders", "id");
        make("points", ["track", "n"]);
      };
      r.onerror = () => fail(r.error);
      r.onsuccess = () => {
        r.result.onclose = () => (db = null); // the browser closed it
        r.result.onversionchange = () => {
          r.result.close(); // a newer version of the app, in another tab, is waiting to upgrade
          db = null;
        };
        ok(r.result);
      };
    }));

  /** One transaction: all of `work` is stored, or nothing. `work` may only await requests of its own. */
  async function once<T>(mode: IDBTransactionMode, work: (s: Stores) => Promise<T>) {
    const t = (await open()).transaction(STORES, mode, { durability: "strict" });
    const end = new Promise<void>((ok, fail) => {
      t.oncomplete = () => ok();
      t.onabort = () => fail(t.error ?? new Error("storage transaction aborted"));
    });
    end.catch(() => {}); // reported below, or by `work`
    let result: T;
    try {
      result = await work(Object.fromEntries(STORES.map((n) => [n, t.objectStore(n)])) as Stores);
    } catch (e) {
      try {
        t.abort();
      } catch {
        // already over
      }
      throw e;
    }
    await end;
    return result;
  }

  /** iOS drops the connection of a page left in the background: open it again, once. Doing `work` twice is harmless. */
  async function run<T>(mode: IDBTransactionMode, work: Parameters<typeof once<T>>[1]): Promise<T> {
    try {
      return await once(mode, work);
    } catch (e) {
      if (isOutdated(e)) throw e;
      console.warn("storage: trying again", e);
      void db?.then((d) => d.close()).catch(() => {});
      db = null;
      return once(mode, work);
    }
  }

  /** Marks from the old place, whenever its text isn't the one last moved: a tab still running the old app may
   * have written it since. The old text stays. Throws if it can't be read in full; nothing is moved then. */
  async function moveOld() {
    const text = localStorage.getItem(OLD_KEY);
    if (text === null || (await run("readonly", (s) => done(s.meta.get(MOVED)))) === text) return;
    readOldMarks(text); // throws before anything is opened for writing
    await run("readwrite", async ({ marks, meta }) => {
      const before = (await done(meta.get(MOVED))) as string | undefined;
      for (const m of movedMarks(before ?? null, text)) marks.put(m);
      meta.put(text, MOVED);
    });
  }

  const read = async (s: Stores) => {
    let unreadable = 0;
    const all = async <T>(from: IDBObjectStore, as: (r: unknown) => T | null) => {
      const stored = ((await done(from.getAll())) as unknown[]).filter((r) => !isDeleted(r));
      const good = stored.map(as).filter((x) => x !== null);
      unreadable += stored.length - good.length;
      return good;
    };
    const lib: Library = { marks: await all(s.marks, asMark), tracks: await all(s.tracks, asTrack), folders: await all(s.folders, asFolder) };
    return { ...lib, tracks: lib.tracks.filter((t) => !t.open), open: lib.tracks.filter((t) => t.open), unreadable };
  };
  /** Colours from folders to what is in them (ADR-097), whenever one has any: a tab still running the old app may
   * have set it since. */
  const moveColors = () =>
    run("readwrite", async (s) => {
      const was = await read(s);
      const now = ownColors(was);
      for (const kind of ["marks", "tracks", "folders"] as const) now[kind].forEach((x, i) => x !== was[kind][i] && s[kind].put(x));
    });
  const changed = () => channel?.postMessage("changed");

  return {
    async load() {
      let old = 0;
      try {
        await moveOld();
      } catch (e) {
        if (isOutdated(e)) throw e;
        console.error("marks in the old place can't be moved", e); // they stay there
        old = 1;
      }
      const now = await run("readonly", read);
      const lib = ownColors(now);
      if (lib !== now) {
        try {
          await moveColors();
        } catch (e) {
          console.error("folder colours can't be moved", e); // shown as if they were; tried again at the next load
        }
      }
      return { ...lib, unreadable: now.unreadable + old };
    },
    points: (ids) =>
      run("readonly", async ({ points }) => {
        const out = new Map<string, Segment[]>();
        for (const id of ids) out.set(id, fromBatches((await done(points.getAll(batchesOf(id)))) as Batch[]));
        return out;
      }),
    async put(kind: Kind, list: (Mark | Folder)[]) {
      await run("readwrite", async (s) => list.forEach((x) => s[kind].put(x)));
      changed();
    },
    async patch(refs, change) {
      await run("readwrite", async (s) => {
        const time = new Date().toISOString();
        for (const { kind, id } of refs) {
          const old = (await done(s[kind].get(id))) as object | undefined;
          if (!old || isDeleted(old)) continue;
          const now = Object.entries({ ...old, ...change, changed: time }).filter(([, v]) => v !== undefined);
          s[kind].put(Object.fromEntries(now));
        }
      });
      changed();
    },
    async add(pick) {
      const added = await run("readwrite", async (s) => {
        const fresh = pick(await read(s));
        const time = new Date().toISOString();
        const undo: Undo = [];
        const write = async (kind: Kind, x: Mark | Track | Folder) => {
          const before: unknown = await done(s[kind].get(x.id));
          // Deleted here before: back as a change of now, or a later sync would delete it again.
          const now = isDeleted(before) ? { ...x, changed: time } : x;
          s[kind].put(now);
          undo.push({ kind, id: x.id, changed: now.changed, before });
        };
        for (const m of fresh.marks) await write("marks", m);
        for (const f of fresh.folders) await write("folders", f);
        for (const kind of ["marks", "tracks", "folders"] as const) for (const x of fresh.updated[kind]) await write(kind, x);
        for (const { track, segments } of fresh.tracks) {
          await write("tracks", track);
          for (const b of toBatches(track.id, segments.map((points, seg) => ({ seg, points })))) s.points.put(b);
        }
        return { ...fresh, undo };
      });
      changed();
      return added;
    },
    async undo(what) {
      const kept = await run("readwrite", async (s) => {
        const time = new Date().toISOString();
        let kept = 0;
        const revert = async ({ kind, id, changed, before }: Undo[number]) => {
          const now = (await done(s[kind].get(id))) as { changed?: string } | undefined;
          if (!now || isDeleted(now)) return;
          if (now.changed !== changed) {
            if (kind !== "folders") kept++;
          } else if (before && !isDeleted(before)) s[kind].put(before);
          else {
            s[kind].put({ id, changed: time, deleted: true } satisfies Deleted);
            if (kind === "tracks") s.points.delete(batchesOf(id));
          }
        };
        for (const u of what) if (u.kind !== "folders") await revert(u);
        // A folder that came with it stays while something is in it.
        const { marks, tracks, open } = await read(s);
        const used = new Set([...marks, ...tracks, ...open].map((i) => i.folder));
        for (const u of what) if (u.kind === "folders" && ((u.before && !isDeleted(u.before)) || !used.has(u.id))) await revert(u);
        return kept;
      });
      changed();
      return kept;
    },
    async append(track, chunks) {
      await run("readwrite", async (s) => {
        const last = await done(s.points.openKeyCursor(batchesOf(track.id), "prev"));
        const first = last ? (last.primaryKey as [string, number])[1] + 1 : 0;
        s.tracks.put(track);
        for (const b of toBatches(track.id, chunks, first)) s.points.put(b);
      });
    },
    async finish({ track, segments }) {
      await run("readwrite", async (s) => {
        s.tracks.put(track);
        s.points.delete(batchesOf(track.id));
        for (const b of toBatches(track.id, segments.map((points, seg) => ({ seg, points })))) s.points.put(b);
      });
      changed();
    },
    async reshape(id, { start, end, distance, count, bbox, moving, maxSpeed }, segments) {
      const there = await run("readwrite", async (s) => {
        const old = (await done(s.tracks.get(id))) as Track | undefined;
        if (!old || isDeleted(old)) return false;
        const { moving: _m, maxSpeed: _s, ...rest } = old;
        s.tracks.put({ ...rest, start, end, distance, count, bbox, ...(moving !== undefined && { moving }), ...(maxSpeed !== undefined && { maxSpeed }), changed: new Date().toISOString() });
        s.points.delete(batchesOf(id));
        for (const b of toBatches(id, segments.map((points, seg) => ({ seg, points })))) s.points.put(b);
        return true;
      });
      changed();
      return there;
    },
    async remove(refs) {
      await run("readwrite", async (s) => {
        const time = new Date().toISOString();
        for (const { kind, id } of refs) {
          s[kind].put({ id, changed: time, deleted: true } satisfies Deleted);
          if (kind === "tracks") s.points.delete(batchesOf(id));
        }
      });
      changed();
    },
    onChange(fn) {
      channel?.addEventListener("message", fn);
      window.addEventListener("storage", (ev) => ev.key === OLD_KEY && fn()); // a tab still running the old app
    },
  };
}
