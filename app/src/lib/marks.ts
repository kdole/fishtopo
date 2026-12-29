/** Marks (waypoints): the data and checks on what was stored (ADR-049, ADR-089). Folders, tracks: library.ts; files: gpx.ts. */
import { leg } from "./geo";
import { formatDate } from "./sun";

/** What a mark can be, in the order of the form; the icons are in markpaths.ts (ADR-095). `fish` was the only fish until 2026-12-28. */
export const MARK_TYPES = {
  spot: "Spot",
  rockfish: "Rockfish",
  lingcod: "Lingcod",
  halibut: "Halibut",
  salmon: "Salmon",
  striper: "Striper",
  bluefin: "Bluefin",
  albacore: "Albacore",
  crab: "Crab",
  squid: "Squid",
  fish: "Fish",
  anchor: "Anchor",
  danger: "Danger",
} as const;
export type MarkType = keyof typeof MARK_TYPES;

/** What marks and tracks share, to manage them (ADR-092). Missing means none, or shown. */
export interface Filed {
  folder?: string; // a folder's id; one that doesn't exist counts as none
  color?: string; // a key of COLORS (library.ts); unknown ones are kept and drawn as if missing
  hidden?: boolean;
}

export interface Mark extends Filed {
  id: string;
  name: string;
  type: string; // a MarkType, or one this version doesn't have: kept, and shown as a spot (`typeOf`)
  note: string;
  lat: number; // decimal degrees, WGS 84
  lon: number;
  created: string; // ISO time
  changed: string; // ISO time of the last edit; decides which copy wins once devices sync (ADR-089)
  from?: Origin;
}

/** Where an imported mark came from: the import, and what the file called it and where it had it, so that the same
 * file is known again after an edit (ADR-096). Stays on the device: an export doesn't have it. */
export interface Origin {
  import: string; // the same for all that came in together
  name: string;
  lat: number;
  lon: number;
}

export const isMarkType = (t: unknown): t is MarkType => typeof t === "string" && Object.hasOwn(MARK_TYPES, t);
/** The type to show: a spot for one from a newer version, or the old "launch". */
export const typeOf = (m: { type: string }): MarkType => (isMarkType(m.type) ? m.type : "spot");
export const validFiled = (f: Partial<Filed>) =>
  [f.folder, f.color].every((v) => v === undefined || typeof v === "string") && [undefined, true, false].includes(f.hidden);
export const validPosition = (lat: unknown, lon: unknown) =>
  typeof lat === "number" && typeof lon === "number" && Math.abs(lat) <= 90 && Math.abs(lon) <= 180;

const validOrigin = (o: Partial<Origin> | undefined) =>
  o === undefined || (typeof o?.import === "string" && typeof o.name === "string" && validPosition(o.lat, o.lon));

/** A stored entry as a mark, or null if it isn't one we can read (damaged). */
export function asMark(r: unknown): Mark | null {
  const m = (r ?? {}) as Partial<Mark>;
  const ok =
    [m.id, m.name, m.type, m.note, m.created, m.changed].every((v) => typeof v === "string") &&
    validPosition(m.lat, m.lon) &&
    validOrigin(m.from) &&
    validFiled(m);
  return ok ? (m as Mark) : null;
}

/** Marks as stored until 2026-12, one JSON text. Throws on anything it can't read in full. */
export function readOldMarks(text: string): Mark[] {
  const d = JSON.parse(text) as { version?: unknown; marks?: unknown } | null;
  if (d?.version !== 1 || !Array.isArray(d.marks)) throw new Error("unknown marks format");
  return (d.marks as Partial<Mark>[]).map((old) => {
    const m = asMark({ ...old, changed: old?.created });
    if (!m) throw new Error("damaged mark");
    return m;
  });
}

/** What to take over from the old text: marks that are new or different since `before`, the text last moved.
 * The rest are in the store already, where they may have been edited or deleted since. */
export function movedMarks(before: string | null, text: string): Mark[] {
  const seen = new Map((before === null ? [] : readOldMarks(before)).map((m) => [m.id, JSON.stringify(m)]));
  return readOldMarks(text).filter((m) => seen.get(m.id) !== JSON.stringify(m));
}

/** A name we gave: "Salmon 4", or "Mark 4" until 2026-12-29. */
const GIVEN = /^(.+) (\d+)$/;

/** "Salmon 4": one past the highest number in use for that type (ADR-098). */
export function nextName(marks: Mark[], type: MarkType): string {
  const label = MARK_TYPES[type];
  let last = 0;
  for (const m of marks) {
    const [, text, n] = GIVEN.exec(m.name) ?? [];
    if (text === label) last = Math.max(last, Number(n));
  }
  return `${label} ${last + 1}`;
}

/** What a mark is called once it has this type: a name the user gave stays, one of ours goes with the type. */
export function nameAs(m: Mark, type: MarkType, marks: Mark[]): string {
  const was = GIVEN.exec(m.name)?.[1];
  if (type === typeOf(m) || (was !== "Mark" && was !== MARK_TYPES[typeOf(m)])) return m.name;
  return nextName(marks.filter((x) => x.id !== m.id), type);
}

/** The day it was made, "Dec 20, 2026"; empty if that can't be read. */
export function dateOf(m: { created: string }): string {
  const t = new Date(m.created);
  return Number.isNaN(t.getTime()) ? "" : formatDate(t);
}

const SAME_PLACE = 3; // m: about what a phone's GPS can tell apart, and more than other apps' rounding

/** Imported marks that aren't here yet (ADR-096). `ids`: the ids that come from the file itself; two marks that
 * both have one there are two marks. Otherwise the same name within 3 m counts as the same mark, also the name and
 * place an imported one came with. */
export function newMarks(have: Mark[], incoming: Mark[], ids: ReadonlySet<string> = new Set()): Mark[] {
  type Place = Pick<Mark, "id" | "name" | "lat" | "lon">;
  const byName = new Map<string, Place[]>();
  const known = new Set<string>();
  const keep = (m: Mark) => {
    known.add(m.id);
    for (const p of m.from ? [m, { ...m.from, id: m.id }] : [m]) byName.set(p.name, [...(byName.get(p.name) ?? []), p]);
  };
  have.forEach(keep);
  return incoming.filter((m) => {
    const same = (o: Place) => !(ids.has(m.id) && ids.has(o.id)) && leg([m.lon, m.lat], [o.lon, o.lat]).m <= SAME_PLACE;
    if (known.has(m.id) || byName.get(m.name)?.some(same)) return false;
    keep(m);
    return true;
  });
}
