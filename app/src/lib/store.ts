/** Where marks are kept (ADR-089): IndexedDB, behind an async interface that the apps can fill with native storage. */
import { asMark, type Mark, movedMarks, readOldMarks } from "./marks";

export interface Store {
  /** Every mark, and how many entries couldn't be read (those stay stored as they are). */
  load(): Promise<{ marks: Mark[]; unreadable: number }>;
  /** Add or replace marks by id; the others aren't touched, so tabs don't undo each other. */
  put(marks: Mark[]): Promise<void>;
  /** Add what `pick` returns for the marks stored now; returns what was added. */
  add(pick: (have: Mark[]) => Mark[]): Promise<Mark[]>;
  /** Delete a mark, leaving a note of when: a later sync must not bring it back. */
  remove(id: string): Promise<void>;
  /** Called when another tab has changed something. */
  onChange(fn: () => void): void;
}

/** What stands in for a deleted mark. */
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

const done = <T>(r: IDBRequest<T>) =>
  new Promise<T>((ok, fail) => {
    r.onsuccess = () => ok(r.result);
    r.onerror = () => fail(r.error);
  });

export function browserStore(): Store {
  let db: Promise<IDBDatabase> | null = null;
  const channel = "BroadcastChannel" in globalThis ? new BroadcastChannel("fishtopo.store") : null;

  const open = () =>
    (db ??= new Promise<IDBDatabase>((ok, fail) => {
      const r = indexedDB.open(DB, 1);
      r.onupgradeneeded = () => {
        r.result.createObjectStore("marks", { keyPath: "id" });
        r.result.createObjectStore("meta");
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
  async function once<T>(mode: IDBTransactionMode, work: (marks: IDBObjectStore, meta: IDBObjectStore) => Promise<T>) {
    const t = (await open()).transaction(["marks", "meta"], mode, { durability: "strict" });
    const end = new Promise<void>((ok, fail) => {
      t.oncomplete = () => ok();
      t.onabort = () => fail(t.error ?? new Error("storage transaction aborted"));
    });
    end.catch(() => {}); // reported below, or by `work`
    let result: T;
    try {
      result = await work(t.objectStore("marks"), t.objectStore("meta"));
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
    if (text === null || (await run("readonly", (_, meta) => done(meta.get(MOVED)))) === text) return;
    readOldMarks(text); // throws before anything is opened for writing
    await run("readwrite", async (marks, meta) => {
      const before = (await done(meta.get(MOVED))) as string | undefined;
      for (const m of movedMarks(before ?? null, text)) marks.put(m);
      meta.put(text, MOVED);
    });
  }

  const read = async (marks: IDBObjectStore) => {
    const all = ((await done(marks.getAll())) as unknown[]).filter((r) => !isDeleted(r));
    const good = all.map(asMark).filter((m) => m !== null);
    return { marks: good, unreadable: all.length - good.length };
  };
  const changed = () => channel?.postMessage("changed");

  return {
    async load() {
      let old = 0;
      try {
        await moveOld();
      } catch (e) {
        console.error("marks in the old place can't be moved", e); // they stay there
        old = 1;
      }
      const now = await run("readonly", read);
      return { ...now, unreadable: now.unreadable + old };
    },
    async put(list) {
      await run("readwrite", async (marks) => list.forEach((m) => marks.put(m)));
      changed();
    },
    async add(pick) {
      const added = await run("readwrite", async (marks) => {
        const fresh = pick((await read(marks)).marks);
        for (const m of fresh) marks.put(m);
        return fresh;
      });
      changed();
      return added;
    },
    async remove(id) {
      const gone: Deleted = { id, changed: new Date().toISOString(), deleted: true };
      await run("readwrite", async (marks) => void marks.put(gone));
      changed();
    },
    onChange(fn) {
      channel?.addEventListener("message", fn);
      window.addEventListener("storage", (ev) => ev.key === OLD_KEY && fn()); // a tab still running the old app
    },
  };
}
