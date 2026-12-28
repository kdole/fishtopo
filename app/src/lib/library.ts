/** Marks, tracks and folders together: what is shown, in which colour, and how the list finds and orders them (ADR-092). */
import { leg, type LonLat } from "./geo";
import { type Filed, type Mark, MARK_TYPES, newMarks, validFiled, validPosition } from "./marks";

/** Colours to choose from: apart from the protected areas' red, purple and fuchsia, and from each other. */
export const COLORS = {
  black: { label: "Black", hex: "#111111" },
  brown: { label: "Brown", hex: "#7b4a2d" },
  orange: { label: "Orange", hex: "#f57c00" },
  yellow: { label: "Yellow", hex: "#ffd600" },
  green: { label: "Green", hex: "#2e7d32" },
  cyan: { label: "Light blue", hex: "#00b8d4" },
  blue: { label: "Blue", hex: "#1e6fe0" },
  pink: { label: "Pink", hex: "#ff80ab" },
} as const;
export type Color = keyof typeof COLORS;
export const DEFAULT_HEX = "#14284a";
export const isColor = (c: unknown): c is Color => typeof c === "string" && Object.hasOwn(COLORS, c);

export interface Folder {
  id: string;
  name: string;
  color?: string;
  hidden?: boolean;
  created: string;
  changed: string;
}

/** A track without its points, which are stored apart: the list opens without reading them (ADR-089). */
export interface Track extends Filed {
  id: string;
  name: string;
  note: string;
  created: string;
  changed: string;
  start: number | null; // ms, UTC; null when the file had no times
  end: number | null;
  distance: number; // metres, without the gaps between segments
  count: number; // points
  bbox: [number, number, number, number]; // west, south, east, north
}

/** What the GPS gives for a point; NaN for what is unknown. Stored as six numbers in this order. */
export interface Point {
  t: number; // ms, UTC
  lat: number;
  lon: number;
  accuracy: number; // m
  speed: number; // m/s
  course: number; // degrees, true
}
/** Points in a row without a pause or a lost signal. */
export type Segment = Point[];
export interface NewTrack {
  track: Track;
  segments: Segment[];
}

export interface Library {
  marks: Mark[];
  tracks: Track[];
  folders: Folder[];
}
export type Item = ({ kind: "mark" } & Mark) | ({ kind: "track" } & Track);

const strings = (...v: unknown[]) => v.every((x) => typeof x === "string");
const timeOrNull = (v: unknown) => v === null || Number.isFinite(v);

/** A stored entry as a folder, or null if it isn't one we can read. */
export function asFolder(r: unknown): Folder | null {
  const f = (r ?? {}) as Partial<Folder>;
  return strings(f.id, f.name, f.created, f.changed) && validFiled(f) ? (f as Folder) : null;
}

/** A stored entry as a track, or null if it isn't one we can read. */
export function asTrack(r: unknown): Track | null {
  const t = (r ?? {}) as Partial<Track>;
  const [w, s, e, n] = Array.isArray(t.bbox) ? t.bbox : [];
  const ok =
    strings(t.id, t.name, t.note, t.created, t.changed) &&
    timeOrNull(t.start) &&
    timeOrNull(t.end) &&
    Number.isFinite(t.distance) &&
    Number.isFinite(t.count) &&
    validPosition(s, w) &&
    validPosition(n, e) &&
    validFiled(t);
  return ok ? (t as Track) : null;
}

/** What is worked out from a track's points; it can be redone at any time. Needs at least one point. */
export function measureTrack(segments: Segment[]): Pick<Track, "start" | "end" | "distance" | "count" | "bbox"> {
  let start = Infinity;
  let end = -Infinity;
  let distance = 0;
  let count = 0;
  const bbox: Track["bbox"] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const seg of segments) {
    let last: LonLat | null = null;
    for (const p of seg) {
      const here: LonLat = [p.lon, p.lat];
      if (last) distance += leg(last, here).m;
      last = here;
      count++;
      if (p.t < start) start = p.t; // false for NaN
      if (p.t > end) end = p.t;
      bbox[0] = Math.min(bbox[0], p.lon);
      bbox[1] = Math.min(bbox[1], p.lat);
      bbox[2] = Math.max(bbox[2], p.lon);
      bbox[3] = Math.max(bbox[3], p.lat);
    }
  }
  const timed = start <= end;
  return { start: timed ? start : null, end: timed ? end : null, distance, count, bbox };
}

const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" });
export const sortFolders = (folders: Folder[]) => [...folders].sort(byName);
export const folderOf = (lib: Library, item: Filed) => lib.folders.find((f) => f.id === item.folder) ?? null;
export const itemsOf = (lib: Library): Item[] => [
  ...lib.marks.map((m) => ({ kind: "mark" as const, ...m })),
  ...lib.tracks.map((t) => ({ kind: "track" as const, ...t })),
];

/** Drawn on the map: shown itself, and its folder too. */
export const isShown = (item: Filed, folder: Folder | null) => !item.hidden && !folder?.hidden;

/** Its own colour, else its folder's, else the default. */
export function hexOf(item: { color?: string }, folder: Folder | null): string {
  const c = [item.color, folder?.color].find(isColor);
  return c ? COLORS[c].hex : DEFAULT_HEX;
}

const plain = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

/** Whether every word of the search is in the item's name, note, type or folder. */
export function matches(item: Item, folder: Folder | null, query: string): boolean {
  const kind = item.kind === "mark" ? MARK_TYPES[item.type].label : "track";
  const text = plain([item.name, item.note, kind, folder?.name ?? ""].join("\n"));
  return plain(query).split(/\s+/).every((w) => text.includes(w));
}

export const SORTS = { name: "Name", newest: "Newest", nearest: "Nearest" } as const;
export type Sort = keyof typeof SORTS;

const when = (i: Item) => (i.kind === "track" && i.start !== null ? i.start : Date.parse(i.created) || 0);
/** To a mark, or to the nearest side of the box around a track. */
function distanceTo(i: Item, [lon, lat]: LonLat): number {
  const [w, s, e, n] = i.kind === "mark" ? [i.lon, i.lat, i.lon, i.lat] : i.bbox;
  return leg([lon, lat], [Math.min(Math.max(lon, w), e), Math.min(Math.max(lat, s), n)]).m;
}

/** `centre`: where "nearest" counts from. */
export function sortItems(items: Item[], sort: Sort, centre: LonLat): Item[] {
  const key = new Map(items.map((i) => [i, sort === "newest" ? -when(i) : sort === "nearest" ? distanceTo(i, centre) : 0]));
  return [...items].sort((a, b) => key.get(a)! - key.get(b)! || byName(a, b));
}

/** What a GPX file held. Items refer to the file's own `folders`. */
export interface Found {
  own: boolean; // written by FishTopo
  routes: number; // left out
  marks: Mark[];
  tracks: NewTrack[];
  folders: Folder[];
}
export interface Added {
  marks: Mark[];
  tracks: NewTrack[];
  folders: Folder[];
}

/** The same recording, whatever it is called now. Rounded like `newMarks`. */
const trackKey = (t: Track) => [t.start, t.count, ...t.bbox.map((v) => (+v.toFixed(7)).toFixed(5))].join();

/** What to add of an imported file: items not here yet, in folders matched by name. Several items from another
 * app go together in a folder called `name`. */
export function toAdd(have: Library, found: Found, name: string, now: Date, newId: () => string): Added {
  const seen = new Set(have.tracks.map(trackKey));
  let marks = newMarks(have.marks, found.marks);
  let tracks = found.tracks.filter(({ track }) => !seen.has(trackKey(track)) && seen.add(trackKey(track)));
  let from = found.folders;
  if (!found.own && marks.length + tracks.length > 1) {
    const time = now.toISOString();
    const f: Folder = { id: newId(), name, created: time, changed: time };
    from = [f];
    marks = marks.map((m) => ({ ...m, folder: f.id }));
    tracks = tracks.map((t) => ({ ...t, track: { ...t.track, folder: f.id } }));
  }
  const used = new Set([...marks, ...tracks.map((t) => t.track)].map((i) => i.folder));
  const folders: Folder[] = [];
  const ids = new Map<string, string>(); // the file's folder → ours
  for (const f of from) {
    if (!used.has(f.id)) continue;
    const ours = [...have.folders, ...folders].find((x) => x.name === f.name);
    if (!ours) folders.push(f);
    ids.set(f.id, ours?.id ?? f.id);
  }
  const refile = <T extends Filed>(i: T): T => (i.folder === undefined ? i : { ...i, folder: ids.get(i.folder) });
  return { marks: marks.map(refile), tracks: tracks.map((t) => ({ ...t, track: refile(t.track) })), folders };
}

/** "3 marks and 1 track" */
export function countText(marks: number, tracks: number): string {
  const some = (n: number, what: string) => (n ? [`${n} ${what}${n === 1 ? "" : "s"}`] : []);
  return [...some(marks, "mark"), ...some(tracks, "track")].join(" and ") || "nothing";
}

/** "45 min", "2 h 10 min" */
export function formatDuration(ms: number): string {
  const min = Math.round(ms / 60_000);
  return min < 60 ? `${min} min` : `${Math.floor(min / 60)} h ${min % 60} min`;
}

/** Random id; crypto.randomUUID is missing on plain-http pages (phone testing against the dev server). */
export function newId(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, "0")).join("");
}
