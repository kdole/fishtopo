/** Marks (waypoints): the data, its storage format and GPX (ADR-049). No DOM use except in parseGpx. */

export const MARK_TYPES = {
  spot: { label: "Spot", emoji: "⭐" },
  fish: { label: "Fish", emoji: "🐟" },
  launch: { label: "Launch", emoji: "🛶" },
  anchor: { label: "Anchor", emoji: "⚓" },
  danger: { label: "Danger", emoji: "⚠️" },
} as const;
export type MarkType = keyof typeof MARK_TYPES;

export interface Mark {
  id: string;
  name: string;
  type: MarkType;
  note: string;
  lat: number; // decimal degrees, WGS 84
  lon: number;
  created: string; // ISO time
}

export const isMarkType = (t: unknown): t is MarkType => typeof t === "string" && Object.hasOwn(MARK_TYPES, t);
const validPosition = (lat: unknown, lon: unknown) =>
  typeof lat === "number" && typeof lon === "number" && Math.abs(lat) <= 90 && Math.abs(lon) <= 180;

const VERSION = 1;
export const serialize = (marks: Mark[]) => JSON.stringify({ version: VERSION, marks });

/** Throws on anything it can't read in full, so the caller never overwrites marks it didn't understand. */
export function deserialize(text: string): Mark[] {
  const d = JSON.parse(text) as { version?: unknown; marks?: unknown } | null;
  if (d?.version !== VERSION || !Array.isArray(d.marks)) throw new Error("unknown marks format");
  for (const m of d.marks as Partial<Mark>[]) {
    const ok =
      [m.id, m.name, m.note, m.created].every((v) => typeof v === "string") &&
      isMarkType(m.type) &&
      validPosition(m.lat, m.lon);
    if (!ok) throw new Error("damaged mark");
  }
  return d.marks as Mark[];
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

const escapeXml = (s: string) =>
  s
    // control characters XML 1.0 can't hold
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");

export function toGpx(marks: Mark[]): string {
  const wpts = marks.map(
    (m) =>
      `  <wpt lat="${m.lat.toFixed(7)}" lon="${m.lon.toFixed(7)}">\n    <time>${escapeXml(m.created)}</time>\n` +
      `    <name>${escapeXml(m.name)}</name>\n${m.note ? `    <desc>${escapeXml(m.note)}</desc>\n` : ""}` +
      `    <type>${m.type}</type>\n  </wpt>\n`,
  );
  return (
    '<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<gpx version="1.1" creator="FishTopo" xmlns="http://www.topografix.com/GPX/1/1">\n' +
    `${wpts.join("")}</gpx>\n`
  );
}

/** Waypoints of a GPX file, from FishTopo or another app. Tracks and routes are ignored. */
export function parseGpx(text: string, now: Date, newId: () => string): Mark[] {
  const doc = new DOMParser().parseFromString(text, "application/xml");
  if (doc.querySelector("parsererror") || doc.documentElement.localName !== "gpx") throw new Error("not a GPX file");
  return [...doc.getElementsByTagNameNS("*", "wpt")].flatMap((w, i) => {
    const child = (tag: string) => [...w.children].find((c) => c.localName === tag)?.textContent?.trim() ?? "";
    const lat = parseFloat(w.getAttribute("lat") ?? "");
    const lon = parseFloat(w.getAttribute("lon") ?? "");
    if (!validPosition(lat, lon)) return []; // NaN fails the comparison too
    const type = child("type");
    const time = new Date(child("time"));
    return [
      {
        id: newId(),
        name: child("name") || `Waypoint ${i + 1}`,
        type: isMarkType(type) ? type : "spot",
        note: child("desc") || child("cmt"),
        lat,
        lon,
        created: (Number.isNaN(time.getTime()) ? now : time).toISOString(),
      },
    ];
  });
}
