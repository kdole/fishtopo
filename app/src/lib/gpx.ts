/** GPX 1.1 files (ADR-049, ADR-089, ADR-092). What GPX has no field for goes in an extension of our own (`ft:`),
 * which other apps skip. No DOM use except in parseGpx. */
import { type Folder, type Found, isColor, type Library, measureTrack, type NewTrack, ownColors, type Point, type Segment } from "./library";
import { type Filed, isMarkType, type Mark, validPosition } from "./marks";

const NS = "https://fishtopo.com/gpx/1";

const escapeXml = (s: string) =>
  s
    // control characters XML 1.0 can't hold
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");

const tag = (name: string, value: string | undefined) => (value ? `<${name}>${escapeXml(value)}</${name}>` : "");
const extensions = (inside: string) => (inside ? `<extensions>${inside}</extensions>` : "");

/** Which item it is, and which version of it (ADR-096). */
const identity = (i: { id: string; changed: string }) => tag("ft:id", i.id) + tag("ft:changed", i.changed);

/** `points` has the segments of every track in `lib`. Folders without anything in them are left out. */
export function toGpx(lib: Library, points: Map<string, Segment[]>): string {
  const names = new Map(lib.folders.map((f) => [f.id, f.name]));
  const filed = (i: Filed) =>
    tag("ft:folder", names.get(i.folder ?? "")) + tag("ft:color", i.color) + tag("ft:hidden", i.hidden ? "true" : "");
  const used = new Set([...lib.marks, ...lib.tracks].map((i) => i.folder));
  const folders = lib.folders
    .filter((f) => used.has(f.id))
    .map((f) => `<ft:info>${identity(f)}${tag("ft:name", f.name)}${tag("ft:hidden", f.hidden ? "true" : "")}</ft:info>`);
  const point = (p: Point) => {
    const number = (name: string, v: number) => (Number.isFinite(v) ? `<${name}>${+v.toFixed(2)}</${name}>` : "");
    return (
      `<trkpt lat="${p.lat.toFixed(7)}" lon="${p.lon.toFixed(7)}">` +
      (Number.isFinite(p.t) ? `<time>${new Date(p.t).toISOString()}</time>` : "") +
      extensions(number("ft:accuracy", p.accuracy) + number("ft:speed", p.speed) + number("ft:course", p.course)) +
      "</trkpt>\n"
    );
  };
  // The order of the elements is the one GPX's schema asks for.
  const wpts = lib.marks.map(
    (m) =>
      `<wpt lat="${m.lat.toFixed(7)}" lon="${m.lon.toFixed(7)}">${tag("time", m.created)}${tag("name", m.name)}${tag("desc", m.note)}` +
      `${tag("type", m.type)}${extensions(identity(m) + filed(m))}</wpt>\n`,
  );
  const trks = lib.tracks.map((t) => {
    const segs = (points.get(t.id) ?? []).map((s) => `<trkseg>\n${s.map(point).join("")}</trkseg>\n`);
    return `<trk>${tag("name", t.name)}${tag("desc", t.note)}${extensions(identity(t) + tag("ft:created", t.created) + filed(t))}\n${segs.join("")}</trk>\n`;
  });
  return (
    '<?xml version="1.0" encoding="UTF-8"?>\n' +
    `<gpx version="1.1" creator="FishTopo" xmlns="http://www.topografix.com/GPX/1/1" xmlns:ft="${NS}">\n` +
    (folders.length ? `<metadata>${extensions(folders.join(""))}</metadata>\n` : "") +
    `${wpts.join("")}${trks.join("")}</gpx>\n`
  );
}

/** A GPX time in ms, NaN if there is none. GPX times are UTC, also when a file forgets to say so. */
export function gpxTime(text: string): number {
  const t = text.trim();
  return Date.parse(/T.*(Z|[+-]\d\d:?\d\d)$/i.test(t) || !t.includes("T") ? t : `${t}Z`);
}

/** Waypoints and tracks of a GPX file, from FishTopo or another app. What makes no sense is left out. */
export function parseGpx(text: string, now: Date, newId: () => string): Found {
  const doc = new DOMParser().parseFromString(text, "application/xml");
  const root = doc.documentElement;
  if (doc.querySelector("parsererror") || root.localName !== "gpx") throw new Error("not a GPX file");
  const changed = now.toISOString();
  const own = root.getAttribute("creator") === "FishTopo"; // its types are ours, also ones this version doesn't have
  const all = (el: Element, name: string) => [...el.children].filter((c) => c.localName === name && c.namespaceURI !== NS);
  const child = (el: Element, name: string) => all(el, name)[0]?.textContent?.trim() ?? "";
  /** Our own fields, wherever the extension put them. */
  const ours = (el: Element | undefined, name: string) =>
    [...(el?.children ?? [])].find((c) => c.localName === name && c.namespaceURI === NS)?.textContent?.trim() ?? "";
  const ext = (el: Element) => all(el, "extensions")[0];
  const iso = (t: number) => (Number.isNaN(t) ? changed : new Date(t).toISOString());
  const ids = new Set<string>();
  /** The id and time of change our own export wrote, only together; else a new id. Never later than now: a wrong
   * clock would win over every later change. */
  const identity = (el: Element | undefined) => {
    const id = ours(el, "id");
    const time = gpxTime(ours(el, "changed"));
    if (!/^[\w-]{8,64}$/.test(id) || Number.isNaN(time)) return { id: newId(), changed };
    ids.add(id);
    return { id, changed: new Date(Math.min(time, now.getTime())).toISOString() };
  };
  const position = (el: Element) => {
    const lat = parseFloat(el.getAttribute("lat") ?? "");
    const lon = parseFloat(el.getAttribute("lon") ?? "");
    return validPosition(lat, lon) ? { lat, lon } : null; // NaN fails the comparison too
  };
  const look = (el: Element | undefined) => {
    const color = ours(el, "color");
    return { ...(isColor(color) ? { color } : {}), ...(ours(el, "hidden") === "true" ? { hidden: true } : {}) };
  };

  const folders = new Map<string, Folder>();
  const folder = (name: string, from?: Element) => {
    const f = folders.get(name) ?? { ...identity(from), name, ...look(from), created: changed };
    folders.set(name, f);
    return f.id;
  };
  for (const meta of all(root, "metadata")) {
    for (const info of ext(meta)?.children ?? []) {
      const name = info.localName === "info" && info.namespaceURI === NS ? ours(info, "name") : "";
      if (name) folder(name, info);
    }
  }
  const filed = (el: Element): Filed => {
    const name = ours(ext(el), "folder");
    return { ...(name ? { folder: folder(name) } : {}), ...look(ext(el)) };
  };

  const marks = all(root, "wpt").flatMap((w, i): Mark[] => {
    const at = position(w);
    if (!at) return [];
    const type = child(w, "type");
    return [
      {
        ...identity(ext(w)),
        name: child(w, "name") || `Waypoint ${i + 1}`,
        type: isMarkType(type) || (type && own) ? type : "spot",
        note: child(w, "desc") || child(w, "cmt"),
        ...at,
        created: iso(gpxTime(child(w, "time"))),
        ...filed(w),
      },
    ];
  });

  const number = (s: string) => (s ? Number(s) : NaN);
  const tracks = all(root, "trk").flatMap((t, i): NewTrack[] => {
    const segments = all(t, "trkseg")
      .map((s) =>
        all(s, "trkpt").flatMap((p): Segment => {
          const at = position(p);
          const e = ext(p);
          if (!at) return [];
          return [
            {
              t: gpxTime(child(p, "time")),
              ...at,
              accuracy: number(ours(e, "accuracy")),
              speed: number(ours(e, "speed")),
              course: number(ours(e, "course")),
            },
          ];
        }),
      )
      .filter((s) => s.length);
    const m = measureTrack(segments);
    if (m.count < 2) return []; // nothing to draw
    const made = gpxTime(ours(ext(t), "created"));
    const track = {
      ...identity(ext(t)),
      name: child(t, "name") || `Track ${i + 1}`,
      note: child(t, "desc") || child(t, "cmt"),
      created: iso(Number.isNaN(made) ? (m.start ?? NaN) : made),
      ...m,
      ...filed(t),
    };
    return [{ track, segments }];
  });
  // Our files from before ADR-097 may have colours on folders.
  const lib = ownColors({ marks, tracks: tracks.map((t) => t.track), folders: [...folders.values()] });
  return { own, routes: all(root, "rte").length, ids, ...lib, tracks: tracks.map((t, i) => ({ ...t, track: lib.tracks[i]! })) };
}
