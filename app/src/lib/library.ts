/** Marks, tracks and folders together: what is shown, in which colour, and how the list finds and orders them (ADR-092). */
import { leg, type LonLat } from "./geo";
import { mapDate } from "./sun";
import { type Filed, type Mark, MARK_TYPES, type MarkType, newMarks, typeOf, validFiled, validPosition } from "./marks";

/** Colours to choose from, apart from each other. Marks have a white border and tracks a white edge, against the protected areas' red and purple. */
export const COLORS = {
  black: { label: "Black", hex: "#111111" },
  gray: { label: "Gray", hex: "#6b7580" },
  red: { label: "Vermilion", hex: "#e8391d" },
  brown: { label: "Brown", hex: "#7b4a2d" },
  orange: { label: "Orange", hex: "#f57c00" },
  yellow: { label: "Yellow", hex: "#ffd600" },
  green: { label: "Green", hex: "#2e7d32" },
  cyan: { label: "Turquoise", hex: "#00b8d4" },
  blue: { label: "Blue", hex: "#1e6fe0" },
  indigo: { label: "Indigo", hex: "#241a86" },
  purple: { label: "Purple", hex: "#7a5fa6" },
  pink: { label: "Pink", hex: "#ff80ab" },
} as const;
export type Color = keyof typeof COLORS;
/** The colour a mark gets with its type: near the animal's, where there is one (ADR-095, ADR-097). */
export const TYPE_COLORS: Record<MarkType, Color> = {
  spot: "indigo", rockfish: "red", lingcod: "cyan", halibut: "brown", salmon: "purple", striper: "black", bluefin: "indigo",
  albacore: "blue", crab: "orange", squid: "pink", fish: "green", anchor: "black", danger: "yellow",
};
const DARK = "#14284a";
/** A mark's silhouette on its colour: white, dark on the two pale colours. */
export const inkOn = (hex: string) => (hex === COLORS.yellow.hex || hex === COLORS.pink.hex ? DARK : "#fff");
export const isColor = (c: unknown): c is Color => typeof c === "string" && Object.hasOwn(COLORS, c);

export interface Folder {
  id: string;
  name: string;
  color?: string; // only until 2026-12-29: see ownColors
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
  moving?: number; // ms
  maxSpeed?: number; // m/s
  open?: boolean; // still being recorded, or never finished (ADR-094)
  from?: { import: string }; // the import it came with (ADR-096)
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
    [t.moving, t.maxSpeed].every((v) => v === undefined || Number.isFinite(v)) &&
    validFiled(t);
  return ok ? (t as Track) : null;
}

export type Measured = Pick<Track, "start" | "end" | "distance" | "count" | "bbox" | "moving" | "maxSpeed">;
const STILL_SPEED = 0.257; // m/s: 0.5 kn
const MIN_STEP = 5; // m
const MAX_STEP = 50;

/** Works out a track's numbers from its points, one by one. A move counts once it is larger than the GPS's error:
 * else a boat at anchor would cover miles. */
export class Meter {
  private from: Point | null = null; // where the last counted move ended
  private own = NaN; // the last point's own speed
  private step = 0; // the last move's speed
  private ownMax = NaN;
  private stepMax = NaN;
  private m: Measured = { start: null, end: null, distance: 0, count: 0, bbox: [Infinity, Infinity, -Infinity, -Infinity], moving: 0 };

  add(p: Point) {
    const { m } = this;
    m.count++;
    if (Number.isFinite(p.t)) {
      m.start = Math.min(m.start ?? p.t, p.t);
      m.end = Math.max(m.end ?? p.t, p.t);
    }
    m.bbox = [Math.min(m.bbox[0], p.lon), Math.min(m.bbox[1], p.lat), Math.max(m.bbox[2], p.lon), Math.max(m.bbox[3], p.lat)];
    // The fastest speed held for two points in a row: a single one can be a jump of the GPS.
    const held = Math.min(this.own, p.speed); // NaN if either is unknown
    if (!Number.isNaN(held)) this.ownMax = Math.max(Number.isNaN(this.ownMax) ? 0 : this.ownMax, held);
    this.own = p.speed;
    if (!this.from) {
      this.from = p;
      return;
    }
    const far = leg([this.from.lon, this.from.lat], [p.lon, p.lat]).m;
    if (far < Math.min(Math.max(p.accuracy || 0, MIN_STEP), MAX_STEP)) return;
    m.distance += far;
    const ms = p.t - this.from.t;
    if (ms > 0) {
      const speed = far / (ms / 1000);
      if (speed >= STILL_SPEED) m.moving = (m.moving ?? 0) + ms;
      if (this.step) this.stepMax = Math.max(this.stepMax || 0, Math.min(this.step, speed));
      this.step = speed;
    }
    this.from = p;
  }

  /** A pause or a lost signal: what lies between isn't counted. */
  gap() {
    this.from = null;
    this.own = NaN;
    this.step = 0;
  }

  get(): Measured {
    const { moving, ...m } = this.m;
    // On a few points the held speeds can all be below the average.
    const max = Math.max(Number.isNaN(this.ownMax) ? this.stepMax : this.ownMax, averageSpeed(this.m) ?? 0);
    return { ...m, ...(m.start !== null ? { moving } : {}), ...(Number.isNaN(max) ? {} : { maxSpeed: max }) };
  }
}

/** What is worked out from a track's points; it can be redone at any time. Needs at least one point. */
export function measureTrack(segments: Segment[]): Measured {
  const meter = new Meter();
  for (const s of segments) {
    meter.gap();
    for (const p of s) meter.add(p);
  }
  return meter.get();
}

const THIN_M = 2.5; // about half a good GPS's error
const THIN_MS = 30_000;

/** The points a line needs (ADR-101): none of those left out is farther than THIN_M from the line between its
 * neighbours that stay (Douglas-Peucker). At least one every THIN_MS stays too, for the times. */
export function thin(points: Segment): Segment {
  const last = points.length - 1;
  if (last < 2) return points;
  const k = 111_195; // m per degree
  const across = k * Math.cos((points[0]!.lat * Math.PI) / 180);
  const x = points.map((p) => (p.lon - points[0]!.lon) * across);
  const y = points.map((p) => (p.lat - points[0]!.lat) * k);
  const keep = new Uint8Array(points.length);
  keep[0] = keep[last] = 1;
  const parts: [number, number][] = [[0, last]];
  for (let part = parts.pop(); part; part = parts.pop()) {
    const [a, b] = part;
    const [dx, dy] = [x[b]! - x[a]!, y[b]! - y[a]!];
    const length2 = dx * dx + dy * dy;
    let far = THIN_M;
    let at = -1;
    for (let i = a + 1; i < b; i++) {
      const [px, py] = [x[i]! - x[a]!, y[i]! - y[a]!];
      const along = length2 ? Math.min(1, Math.max(0, (px * dx + py * dy) / length2)) : 0;
      const off = Math.hypot(px - along * dx, py - along * dy);
      if (off > far) [far, at] = [off, i];
    }
    if (at < 0) continue;
    keep[at] = 1;
    parts.push([a, at], [at, b]);
  }
  let t = points[0]!.t;
  return points.filter((p, i) => {
    if (!keep[i] && !(points[i + 1]!.t - t > THIN_MS)) return false;
    t = p.t;
    return true;
  });
}

/** A finished recording as it is stored: fewer points; distance, times and speeds stay those of all of them. */
export function thinned(track: Track, segments: Segment[]): NewTrack {
  const fewer = segments.map(thin);
  const { count, bbox } = measureTrack(fewer); // of what is stored: an import knows a track again by them
  return { track: { ...track, count, bbox }, segments: fewer };
}

const MAX_GAP_MS = 15 * 60_000;
const MAX_GAP_M = 926; // half a nautical mile

/** Straight lines across a track's short gaps, to draw as a guess (ADR-100): the phone was locked, or it was paused.
 * Not part of any number. Longer ones stay open, and those without times. */
export function gapsIn(segments: Segment[]): [Point, Point][] {
  return segments.slice(1).flatMap((s, i): [Point, Point][] => {
    const [a, b] = [segments[i]!.at(-1), s[0]];
    if (!a || !b || !(b.t >= a.t && b.t - a.t <= MAX_GAP_MS)) return [];
    return leg([a.lon, a.lat], [b.lon, b.lat]).m <= MAX_GAP_M ? [[a, b]] : [];
  });
}

/** While moving, m/s; null if that isn't known. */
export const averageSpeed = (t: Measured) => (t.moving ? t.distance / (t.moving / 1000) : null);

/** "Track Dec 28", "Track Dec 28 (2)" */
export function trackName(day: string, tracks: Track[]): string {
  const names = new Set(tracks.map((t) => t.name));
  for (let n = 1; ; n++) {
    const name = `Track ${day}${n > 1 ? ` (${n})` : ""}`;
    if (!names.has(name)) return name;
  }
}

const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" });
export const sortFolders = (folders: Folder[]) => [...folders].sort(byName);
export const folderOf = (lib: Library, item: Filed) => lib.folders.find((f) => f.id === item.folder) ?? null;
export const itemsOf = (lib: Library): Item[] => [
  ...lib.marks.map((m) => ({ kind: "mark" as const, ...m })),
  ...lib.tracks.map((t) => ({ kind: "track" as const, ...t })),
];

/** Type, folder and colour a new mark starts with: those of the newest mark made here, as it is now; an import
 * doesn't count (ADR-098). Not a hidden folder: the new mark would vanish from the map. */
export function nextLook(lib: Library): Pick<Mark, "type" | "folder" | "color"> {
  const last = lib.marks.filter((m) => !m.from).reduce<Mark | null>((a, b) => (a && Date.parse(a.created) >= Date.parse(b.created) ? a : b), null);
  const folder = last && folderOf(lib, last);
  return { type: last ? typeOf(last) : "spot", folder: folder && !folder.hidden ? folder.id : undefined, color: last ? colorOf(last) : TYPE_COLORS.spot };
}

/** Drawn on the map: shown itself, and its folder too. */
export const isShown = (item: Filed, folder: Folder | null) => !item.hidden && !folder?.hidden;

/** What decides an item's colour. */
type Look = { color?: string; type?: string; start?: number | null };
/** Of tracks being recorded and of today's (ADR-099). */
export const TODAY: Color = "red";
/** Tracks' in turn, a day each. Not those that are lost on the depth colours. Six: with seven, every Saturday would have the same. */
const DAY_COLORS = ["indigo", "orange", "purple", "brown", "pink", "black"] as const satisfies readonly Color[];

/** Whether a track was started today, at the map. */
export const isToday = (t: Look, now = new Date()) => typeof t.start === "number" && mapDate(new Date(t.start)) === mapDate(now);

/** An item's colour: the one chosen for it, else a mark's by type (ADR-097), and a track's by day (ADR-099). */
export function colorOf(item: Look, now = new Date()): Color {
  if (isColor(item.color)) return item.color;
  if (item.type !== undefined) return TYPE_COLORS[typeOf({ type: item.type })];
  if (typeof item.start !== "number") return "indigo";
  if (isToday(item, now)) return TODAY;
  const day = Date.parse(mapDate(new Date(item.start))) / 86_400_000;
  return DAY_COLORS[((day % DAY_COLORS.length) + DAY_COLORS.length) % DAY_COLORS.length]!;
}
export const hexOf = (item: Look) => COLORS[colorOf(item)].hex;

/** Until 2026-12-29 a folder could have a colour, for what had none of its own (ADR-097). Gives it to those items and
 * takes it off the folder, so that nothing looks different. What needs no change is returned as the same object; the
 * time of change stays, as every device comes to the same result. */
export function ownColors<L extends Library>(lib: L): L {
  const colors = new Map(lib.folders.flatMap((f) => (isColor(f.color) ? [[f.id, f.color] as const] : [])));
  if (!colors.size) return lib;
  const paint = <T extends Filed>(i: T): T => {
    const color = isColor(i.color) ? undefined : colors.get(i.folder ?? "");
    return color ? { ...i, color } : i;
  };
  const strip = ({ color: _, ...f }: Folder): Folder => f;
  return { ...lib, marks: lib.marks.map(paint), tracks: lib.tracks.map(paint), folders: lib.folders.map((f) => (colors.has(f.id) ? strip(f) : f)) };
}

const plain = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

/** Whether every word of the search is in the item's name, note, type or folder. */
export function matches(item: Item, folder: Folder | null, query: string): boolean {
  const kind = item.kind === "mark" ? MARK_TYPES[typeOf(item)] : "track";
  const text = plain([item.name, item.note, kind, folder?.name ?? ""].join("\n"));
  return plain(query).split(/\s+/).every((w) => text.includes(w));
}

export const SORTS = { name: "Name", newest: "Newest", nearest: "Nearest", type: "Type" } as const;
export type Sort = keyof typeof SORTS;

const when = (i: Item) => (i.kind === "track" && i.start !== null ? i.start : Date.parse(i.created) || 0);
/** To a mark, or to the nearest side of the box around a track. */
function distanceTo(i: Item, [lon, lat]: LonLat): number {
  const [w, s, e, n] = i.kind === "mark" ? [i.lon, i.lat, i.lon, i.lat] : i.bbox;
  return leg([lon, lat], [Math.min(Math.max(lon, w), e), Math.min(Math.max(lat, s), n)]).m;
}

/** `centre`: where "nearest" counts from. */
export function sortItems(items: Item[], sort: Sort, centre: LonLat): Item[] {
  const types = Object.keys(MARK_TYPES);
  const by: Record<Sort, (i: Item) => number> = {
    name: () => 0,
    newest: (i) => -when(i),
    nearest: (i) => distanceTo(i, centre),
    type: (i) => (i.kind === "mark" ? types.indexOf(typeOf(i)) : types.length), // as in the form, then tracks
  };
  const key = new Map(items.map((i) => [i, by[sort](i)]));
  return [...items].sort((a, b) => key.get(a)! - key.get(b)! || byName(a, b));
}

/** What a GPX file held. Items refer to the file's own `folders`. */
export interface Found {
  own: boolean; // written by FishTopo
  routes: number; // left out
  ids: ReadonlySet<string>; // those the file gave; the others are new
  marks: Mark[];
  tracks: NewTrack[];
  folders: Folder[];
}
export interface Added {
  marks: Mark[];
  tracks: NewTrack[];
  folders: Folder[];
  /** Here already, but changed later in the file: they replace what is stored. A track's points stay. */
  updated: Library;
}

/** The same recording, whatever it is called now. Rounded to 7 decimals first, as GPX has them. */
const trackKey = (t: Track) => [t.start, t.count, ...t.bbox.map((v) => (+v.toFixed(7)).toFixed(5))].join();

/** What to add of an imported file, and what to update (ADR-096): an item with the id of one here is that one, and
 * the later change wins. Folders are matched by id, then by name. Several new items from another app go together
 * in a folder called `name`. `have.open`: tracks being recorded, which a file never touches. */
export function toAdd(have: Library & { open?: Track[] }, found: Found, name: string, now: Date, newId: () => string): Added {
  const newer = <T extends { id: string; changed: string }>(here: T[], file: T[]): [T, T][] => {
    const byId = new Map(here.map((x) => [x.id, x]));
    return file.flatMap((x): [T, T][] => {
      const old = found.ids.has(x.id) ? byId.get(x.id) : undefined;
      if (!old || !(Date.parse(x.changed) > Date.parse(old.changed))) return [];
      byId.set(x.id, x); // twice in the file: the later one
      return [[old, x]];
    });
  };
  const seenIds = new Set([...have.tracks, ...(have.open ?? [])].map((t) => t.id));
  const seen = new Set(have.tracks.map(trackKey));
  let marks = newMarks(have.marks, found.marks, found.ids);
  let tracks = found.tracks.filter(({ track }) => {
    if (seenIds.has(track.id) || seen.has(trackKey(track))) return false;
    seenIds.add(track.id);
    seen.add(trackKey(track));
    return true;
  });
  const laterMarks = newer(have.marks, found.marks).map(([old, m]): Mark => ({ ...m, ...(old.from && { from: old.from }) }));
  const laterTracks = newer(have.tracks, found.tracks.map((t) => t.track)).map(([old, t]): Track => {
    const { folder: _f, color: _c, hidden: _h, ...rest } = old;
    const { folder, color, hidden } = t;
    return { ...rest, name: t.name, note: t.note, changed: t.changed, ...(folder && { folder }), ...(color && { color }), ...(hidden && { hidden }) };
  });
  // A folder isn't renamed to a name that another one has.
  const laterFolders = newer(have.folders, found.folders)
    .map(([, f]) => f)
    .filter((f) => !have.folders.some((o) => o.name === f.name && o.id !== f.id));

  let from = found.folders;
  if (!found.own && marks.length + tracks.length > 1) {
    const time = now.toISOString();
    const f: Folder = { id: newId(), name, created: time, changed: time };
    from = [...from, f];
    marks = marks.map((m) => ({ ...m, folder: f.id }));
    tracks = tracks.map((t) => ({ ...t, track: { ...t.track, folder: f.id } }));
  }
  const used = new Set([...marks, ...tracks.map((t) => t.track), ...laterMarks, ...laterTracks].map((i) => i.folder));
  const folders: Folder[] = [];
  const ids = new Map<string, string>(); // the file's folder → ours
  for (const f of from) {
    if (!used.has(f.id)) continue;
    const ours = have.folders.find((x) => x.id === f.id) ?? [...have.folders, ...folders].find((x) => x.name === f.name);
    if (!ours) folders.push(f);
    ids.set(f.id, ours?.id ?? f.id);
  }
  const refile = <T extends Filed>(i: T): T => (i.folder === undefined ? i : { ...i, folder: ids.get(i.folder) });
  const batch = newId();
  return {
    marks: marks.map((m) => ({ ...refile(m), from: { import: batch, name: m.name, lat: m.lat, lon: m.lon } })),
    tracks: tracks.map((t) => ({ ...t, track: { ...refile(t.track), from: { import: batch } } })),
    folders,
    updated: { marks: laterMarks.map(refile), tracks: laterTracks.map(refile), folders: laterFolders },
  };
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

/** "0:42", "1:02:33" */
export function formatClock(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const two = (n: number) => String(n).padStart(2, "0");
  const [hh, mm] = [Math.floor(s / 3600), Math.floor(s / 60) % 60];
  return hh ? `${hh}:${two(mm)}:${two(s % 60)}` : `${mm}:${two(s % 60)}`;
}

/** Random id; crypto.randomUUID is missing on plain-http pages (phone testing against the dev server). */
export function newId(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, "0")).join("");
}
