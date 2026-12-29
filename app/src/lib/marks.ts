/** Marks (waypoints): the data and checks on what was stored (ADR-049, ADR-089). Folders, tracks: library.ts; files: gpx.ts. */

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
  fish: "Other fish",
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
}

export const isMarkType = (t: unknown): t is MarkType => typeof t === "string" && Object.hasOwn(MARK_TYPES, t);
/** The type to show: a spot for one from a newer version, or the old "launch". */
export const typeOf = (m: { type: string }): MarkType => (isMarkType(m.type) ? m.type : "spot");
export const validFiled = (f: Partial<Filed>) =>
  [f.folder, f.color].every((v) => v === undefined || typeof v === "string") && [undefined, true, false].includes(f.hidden);
export const validPosition = (lat: unknown, lon: unknown) =>
  typeof lat === "number" && typeof lon === "number" && Math.abs(lat) <= 90 && Math.abs(lon) <= 180;

/** A stored entry as a mark, or null if it isn't one we can read (damaged). */
export function asMark(r: unknown): Mark | null {
  const m = (r ?? {}) as Partial<Mark>;
  const ok =
    [m.id, m.name, m.type, m.note, m.created, m.changed].every((v) => typeof v === "string") &&
    validPosition(m.lat, m.lon) &&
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

/** "Mark 4": one past the highest number in use. */
export function nextName(marks: Mark[]): string {
  const used = marks.map((m) => Number(/^Mark (\d+)$/.exec(m.name)?.[1] ?? 0));
  return `Mark ${Math.max(0, ...used) + 1}`;
}

/** Imported marks that aren't here yet: same name within ~1 m counts as the same mark.
 * Rounded to 7 decimals first, as GPX has them: else 1 in 100 marks of our own backup came back as new. */
export function newMarks(have: Mark[], incoming: Mark[]): Mark[] {
  const key = (m: Mark) => `${(+m.lat.toFixed(7)).toFixed(5)},${(+m.lon.toFixed(7)).toFixed(5)},${m.name}`;
  const seen = new Set(have.map(key));
  return incoming.filter((m) => !seen.has(key(m)) && seen.add(key(m)));
}
