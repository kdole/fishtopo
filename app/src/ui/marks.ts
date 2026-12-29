/** Marks and tracks on the map, and their forms (ADR-049, ADR-092). The list is in library.ts. */
import { type GeoJSONSource, LngLat, type Map as MlMap } from "maplibre-gl";
import { formatLatLon } from "../lib/coords";
import { type Folder, folderOf, hexOf, inkOn, isShown, type Item, averageSpeed, formatDuration, newId, nextLook, type Segment, type Track } from "../lib/library";
import { isMarkType, type Mark, MARK_TYPES, type MarkType, nextName, typeOf } from "../lib/marks";
import { MARK_PATHS } from "../lib/markpaths";
import { browserStore, isOutdated, type Stored } from "../lib/store";
import { formatSpan, formatTime } from "../lib/sun";
import { formatSpeed } from "../lib/live";
import { button, h, markBadge, recolorBadge } from "./dom";
import { colorPicker, folderSelect } from "./fields";
import { exportFile } from "./files";
import { refOf, trackLine, wireList } from "./library";
import { positionNow } from "./position";
import { wireRecorder } from "./record";
import { closeSheet, openSheet } from "./sheet";

const store = browserStore();

/** Run a change to what is stored. Null, with a message, if it couldn't be stored: nothing is changed then. */
async function change<T>(work: Promise<T>): Promise<{ result: T } | null> {
  try {
    const result = await work;
    void navigator.storage?.persist?.().catch(() => false); // ask the browser not to clear it (ADR-049)
    return { result };
  } catch (e) {
    console.error(e);
    alert(isOutdated(e) ? "Couldn't save: FishTopo has been updated. Reload this page." : "Couldn't save. The browser's storage is full or blocked.");
    return null;
  }
}

/** Map icon for `mark|<type>|<colour>`: the type's silhouette on a disc of that colour. Null for other ids. */
export function markIcon(id: string, ratio: number): ImageData | null {
  const [what, type, color] = id.split("|");
  if (what !== "mark" || !isMarkType(type) || !color) return null;
  const s = Math.round(30 * ratio);
  const canvas = h("canvas", { width: s, height: s });
  const c = canvas.getContext("2d")!;
  c.scale(s / 30, s / 30);
  c.beginPath();
  c.arc(15, 15, 14.2, 0, 2 * Math.PI);
  c.fillStyle = color;
  c.fill();
  c.lineWidth = 1.6;
  c.strokeStyle = "#fff";
  c.stroke();
  c.fillStyle = inkOn(color);
  c.fill(new Path2D(MARK_PATHS[type]), "evenodd");
  return c.getImageData(0, 0, s, s);
}

export interface Marks {
  /** The mark shown nearest a screen point, within its icon and a little around it. */
  at(p: { x: number; y: number }): Mark | null;
  /** Its icon as on the map. */
  badge(m: Mark): HTMLElement;
  /** The readout is on this mark now, or on none: another one that was shown only for it is hidden again. */
  opened(id: string | null): void;
  /** A button for each track drawn near a screen point. */
  tracksAt(p: { x: number; y: number }): HTMLElement[];
  /** Form for a new mark at a spot, or for an existing one. */
  edit(spot: LngLat | Mark): void;
  /** Save a mark where the user is, at once: it can be named later. */
  saveHere(): void;
  /** For a mark just saved that way: how good its position is, and a button to take it back. */
  justSaved(m: Mark): { line: HTMLElement; undo: HTMLButtonElement } | null;
  openList(): void;
}

const ROUGH_M = 30; // a position worse than this is saved only if the user says so

/** The readout, as marks and tracks use it. */
export interface View {
  /** Put it on a spot that's on screen. */
  show(ll: LngLat): void;
  /** Move the map there first. */
  goTo(ll: LngLat): void;
  /** Fill it with something that isn't about a spot. */
  card(lines: Node[], actions: HTMLButtonElement[]): void;
  dismiss(): void;
}

export function wireMarks(map: MlMap, view: View): Marks {
  let lib: Stored = { marks: [], tracks: [], folders: [], open: [], unreadable: 0 }; // unreadable entries are left as they are
  let peek: string | null = null; // the item opened from the list: drawn even if hidden, until its card is closed
  let locating: AbortController | null = null; // while waiting for a position to save
  let fresh: { id: string; text: string } | null = null; // saved by saveHere, until its readout is closed
  const points = new Map<string, Segment[]>(); // of the tracks drawn so far; a track's points never change
  const none = { type: "FeatureCollection" as const, features: [] };
  map.addSource("tracks", { type: "geojson", data: none });
  const round = { "line-cap": "round", "line-join": "round" } as const;
  map.addLayer({ id: "tracks-casing", type: "line", source: "tracks", layout: round, paint: { "line-color": "#fff", "line-width": 5.5 } });
  map.addLayer({ id: "tracks-line", type: "line", source: "tracks", layout: round, paint: { "line-color": ["get", "color"], "line-width": 3 } });
  map.addSource("marks", { type: "geojson", data: none });
  map.addLayer({
    id: "marks",
    type: "symbol",
    source: "marks",
    layout: {
      "icon-image": ["concat", "mark|", ["get", "type"], "|", ["get", "color"]],
      "icon-allow-overlap": true,
      "icon-ignore-placement": true,
      "text-field": ["step", ["zoom"], "", 10, ["get", "name"]],
      "text-size": 12,
      "text-font": ["Noto Sans Bold"],
      "text-offset": [0, 1.4],
      "text-anchor": "top",
      "text-optional": true,
    },
    paint: { "text-color": "#14284a", "text-halo-color": "#fff", "text-halo-width": 1.8 },
  });

  const drawn = <T extends Mark | Track>(items: T[]) => items.filter((i) => i.id === peek || isShown(i, folderOf(lib, i)));
  let drawing = 0;
  async function draw() {
    const id = ++drawing;
    (map.getSource("marks") as GeoJSONSource).setData({
      type: "FeatureCollection",
      features: drawn(lib.marks).map((m) => ({
        type: "Feature",
        properties: { id: m.id, name: m.name, type: typeOf(m), color: hexOf(m, folderOf(lib, m)) },
        geometry: { type: "Point", coordinates: [m.lon, m.lat] },
      })),
    });
    const tracks = drawn(lib.tracks);
    const missing = tracks.map((t) => t.id).filter((t) => !points.has(t));
    try {
      if (missing.length) for (const [t, segments] of await store.points(missing)) points.set(t, segments);
    } catch (e) {
      console.error("tracks can't be read", e); // those that could be are drawn
    }
    if (id !== drawing) return; // a later look has drawn them
    (map.getSource("tracks") as GeoJSONSource).setData({
      type: "FeatureCollection",
      features: tracks.flatMap((t) =>
        (points.get(t.id) ?? [])
          .filter((s) => s.length > 1)
          .map((s) => ({
            type: "Feature" as const,
            properties: { id: t.id, color: hexOf(t, folderOf(lib, t)) },
            geometry: { type: "LineString" as const, coordinates: s.map((p) => [p.lon, p.lat]) },
          })),
      ),
    });
  }

  let asked = 0;
  let shown = 0;
  const refresh = async () => {
    const id = ++asked;
    let now: typeof lib;
    try {
      now = await store.load();
    } catch (e) {
      console.error("stored marks can't be read", e);
      now = { ...lib, unreadable: 1 }; // what was read before stays on the map
    }
    if (id < shown) return; // a later look came back first
    shown = id;
    lib = now;
    for (const t of points.keys()) if (!lib.tracks.some((x) => x.id === t)) points.delete(t);
    void draw();
    list.redraw();
  };
  const setPeek = (id: string | null) => {
    if (id === peek) return;
    peek = id;
    void draw();
  };

  async function newFolder(): Promise<string | null> {
    const name = prompt("Name of the new folder")?.trim().slice(0, 80);
    if (!name) return null;
    const same = lib.folders.find((f) => f.name === name);
    if (same) return same.id;
    const now = new Date().toISOString();
    const f: Folder = { id: newId(), name, created: now, changed: now };
    if (!(await change(store.put("folders", [f])))) return null;
    await refresh();
    return f.id;
  }

  const recorder = wireRecorder({
    map,
    store,
    tracks: () => lib.tracks,
    async finished(id) {
      await refresh();
      const t = lib.tracks.find((x) => x.id === id);
      if (t) openTrack(t);
    },
    say: (text) => view.card([h("div", { role: "alert", className: "nav" }, text)], []),
  });

  const list = wireList({
    recorder,
    map,
    store,
    lib: () => lib,
    refresh,
    change,
    newFolder,
    open(i) {
      if (i.kind === "track") return openTrack(i);
      view.goTo(new LngLat(i.lon, i.lat));
      setPeek(i.id);
    },
  });
  void refresh();
  store.onChange(() => void refresh()); // other tabs

  /** Name, note, folder and colour, with Save and Delete; `start` fills a new one, `more` goes above the note.
   * `paint` is told the colour whenever it may have changed; `type` is the one chosen now (marks). */
  function form(old: Mark | Track | null, start: Omit<Fields, "note">, more: HTMLElement[], buttons: HTMLElement[], save: (f: Fields) => Promise<void>, remove: () => Promise<void>, type?: () => string, paint?: (hex: string) => void) {
    const name = h("input", { type: "text", maxLength: 80, value: start.name, autocomplete: "off" });
    const note = h("textarea", { rows: 2, maxLength: 2000, value: old?.note ?? "" });
    const color = colorPicker(start.color, type ? "The folder's color, or the type's own" : "The folder's color, or the default");
    const { select, settle } = folderSelect(() => lib, newFolder, start.folder);
    let folder = select.value || undefined;
    let choosing: Promise<void> = Promise.resolve();
    select.addEventListener("change", () => {
      choosing = settle().then((f) => {
        if (f !== null) folder = f;
        repaint();
      });
    });
    const repaint = () => {
      const its = { type: type?.() }, from = folderOf(lib, { folder });
      color.auto(hexOf(its, from));
      paint?.(hexOf({ ...its, color: color.value() }, from));
    };
    let saving = false;
    const el = h(
      "form",
      { className: "mark-form" },
      h("label", {}, "Name", name),
      ...more,
      h("label", {}, "Note", note),
      h("label", {}, "Folder", select),
      color.el,
      h(
        "div",
        { className: "row" },
        h("button", { type: "submit", className: "primary" }, "Save"),
        ...buttons,
        ...(old ? [button("Delete", () => confirm(`Delete "${old.name}"?`) && void remove(), "danger")] : []),
      ),
    );
    // Type or colour, after their own listeners. The last mark's colour was for its type: another type starts with its own.
    el.addEventListener("change", (ev) => {
      if (!old && (ev.target as HTMLInputElement).name === "mark-type") color.drop();
      repaint();
    });
    repaint();
    el.addEventListener("submit", (ev) => {
      ev.preventDefault();
      if (saving) return; // a second tap would add the mark twice
      saving = true;
      void choosing
        .then(() => save({ name: name.value.trim() || start.name, note: note.value.trim(), folder, color: color.value() }))
        .finally(() => (saving = false));
    });
    return el;
  }

  function edit(spot: LngLat | Mark) {
    const old = spot instanceof LngLat ? null : spot;
    const ll = spot instanceof LngLat ? spot : new LngLat(spot.lon, spot.lat);
    const look = old ?? nextLook(lib);
    let type = look.type; // one this version doesn't have stays, unless another is chosen
    const badges = new Map<MarkType, HTMLElement>();
    const types = (Object.keys(MARK_TYPES) as MarkType[]).map((t) => {
      const radio = h("input", { type: "radio", name: "mark-type", value: t, checked: t === typeOf(look) });
      radio.addEventListener("change", () => (type = t));
      const badge = markBadge(t, hexOf({ type: t }, null));
      badges.set(t, badge);
      return h("label", {}, radio, badge, MARK_TYPES[t]);
    });
    /** Each type in its own colour, the chosen one in the colour it will have. */
    const paint = (hex: string) => badges.forEach((el, t) => recolorBadge(el, t === typeOf({ type }) ? hex : hexOf({ type: t }, null)));
    const done = async (id: string | null) => {
      closeSheet();
      peek = id; // seen once more, even in a hidden folder
      await refresh();
      view.show(ll);
    };
    const save = async (f: Fields) => {
      const now = new Date().toISOString();
      // Hidden or not: as it is now, it may have been switched since.
      const hidden = lib.marks.find((m) => m.id === old?.id)?.hidden;
      const m: Mark = { ...old, id: old?.id ?? newId(), ...f, hidden, type, lat: ll.lat, lon: ll.lng, created: old?.created ?? now, changed: now };
      // An edited mark that another tab deleted meanwhile is put back.
      if (await change(store.put("marks", [m]))) await done(m.id);
    };
    const remove = async () => {
      if (await change(store.remove([{ kind: "marks", id: old!.id }]))) await done(null);
    };
    openSheet(
      old ? "Edit mark" : "New mark",
      h("div", { className: "hint" }, formatLatLon(ll.lat, ll.lng)),
      form(old, { ...look, name: old?.name ?? nextName(lib.marks) }, [h("div", { className: "types" }, ...types)], [], save, remove, () => type, paint),
    );
  }

  async function saveHere() {
    if (locating) return; // a second tap
    closeSheet();
    view.card([h("div", { role: "status" }, "Finding your position…")], []);
    const wait = (locating = new AbortController()); // closing the card stops it (`opened`)
    let at: GeolocationCoordinates;
    try {
      at = await positionNow(wait.signal);
    } catch (e) {
      locating = null;
      view.card([h("div", { role: "alert", className: "nav" }, (e as Error).message)], []);
      return;
    }
    const good = `${Math.ceil(at.accuracy / 0.3048)} ft`;
    if (at.accuracy > ROUGH_M && !confirm(`Your position is only known to about ${good}. Save the mark anyway?`)) {
      view.dismiss();
      return;
    }
    const now = new Date().toISOString();
    const m: Mark = { id: newId(), name: nextName(lib.marks), ...nextLook(lib), note: "", lat: at.latitude, lon: at.longitude, created: now, changed: now };
    const saved = await change(store.put("marks", [m]));
    locating = null;
    if (!saved) return view.dismiss();
    await refresh();
    const ll = new LngLat(m.lon, m.lat);
    const onScreen = map.getBounds().contains(ll);
    if (!onScreen) view.goTo(ll); // its readout follows once the map is drawn
    peek = m.id;
    const folder = folderOf(lib, m);
    fresh = { id: m.id, text: `Saved${folder ? ` in “${folder.name}”` : ""} ${formatTime(new Date(now))}, position good to ${good}` };
    if (onScreen) view.show(ll);
  }

  /** The whole track on screen, clear of the card and the buttons on the right. */
  function openTrack(t: Track) {
    const [w, s, e, n] = t.bbox;
    trackCard(t);
    const { clientHeight, clientWidth } = map.getContainer();
    const padding = { top: Math.min(60, clientHeight * 0.1), bottom: Math.min(230, clientHeight * 0.4), left: Math.min(40, clientWidth * 0.1), right: 70 };
    map.fitBounds([w, s, e, n], { padding, maxZoom: 16, animate: false });
  }

  function trackCard(t: Track) {
    const item: Item & { kind: "track" } = { kind: "track", ...t };
    const times = t.start !== null && t.end !== null ? [h("div", {}, formatSpan(new Date(t.start), new Date(t.end)))] : [];
    const average = averageSpeed(t);
    const speeds = [
      ...(average !== null ? [`Moving ${formatDuration(t.moving!)}`, `average ${formatSpeed(average)}`] : []),
      ...(t.maxSpeed !== undefined ? [`max ${formatSpeed(t.maxSpeed)}`] : []),
    ].join(" · ");
    view.card(
      [h("div", {}, h("b", {}, t.name)), h("div", {}, trackLine(item)), ...times, ...(speeds ? [h("div", {}, speeds)] : []), ...(t.note ? [h("div", { className: "nav note" }, t.note)] : [])],
      [button("Edit track", () => editTrack(t))],
    );
    setPeek(t.id);
  }

  function editTrack(t: Track) {
    const ref = refOf({ kind: "track", ...t });
    const save = async (f: Fields) => {
      if (!(await change(store.patch([ref], f)))) return;
      closeSheet();
      await refresh();
      const now = lib.tracks.find((x) => x.id === t.id);
      if (now) trackCard(now);
      else view.dismiss(); // deleted in another tab
    };
    const remove = async () => {
      if (!(await change(store.remove([ref])))) return;
      closeSheet();
      view.dismiss();
      await refresh();
    };
    const out = button("Export GPX", () => void exportFile(store, { marks: [], tracks: lib.tracks.filter((x) => x.id === t.id), folders: lib.folders }, t.name));
    openSheet("Edit track", form(t, t, [], [out], save, remove));
  }

  return {
    badge: (m) => markBadge(typeOf(m), hexOf(m, folderOf(lib, m)), true),
    // By position, not by what's drawn: a mark just saved isn't on the map for a few frames.
    at(p) {
      const near = drawn(lib.marks)
        .map((m) => {
          const q = map.project([m.lon, m.lat]);
          return { m, d: Math.hypot(q.x - p.x, q.y - p.y) };
        })
        .filter((x) => x.d < 22)
        // of several at the same spot, the one chosen in the list
        .sort((a, b) => Math.round(a.d) - Math.round(b.d) || Number(b.m.id === peek) - Number(a.m.id === peek));
      return near[0]?.m ?? null;
    },
    opened(id) {
      locating?.abort();
      locating = null;
      if (id !== fresh?.id) fresh = null;
      if (id !== peek) setPeek(null);
    },
    tracksAt({ x, y }) {
      const r = 10;
      const hits = map.queryRenderedFeatures([[x - r, y - r], [x + r, y + r]], { layers: ["tracks-casing"] });
      const ids = [...new Set(hits.map((f) => f.properties.id as string))].slice(0, 3);
      return lib.tracks.filter((t) => ids.includes(t.id)).map((t) => button(`Track: ${t.name}`, () => trackCard(t), "track-link"));
    },
    edit,
    saveHere: () => void saveHere(),
    justSaved(m) {
      if (m.id !== fresh?.id) return null;
      const undo = async () => {
        if (!(await change(store.remove([{ kind: "marks", id: m.id }])))) return;
        view.dismiss();
        await refresh();
      };
      return { line: h("div", { className: "nav", role: "status" }, fresh.text), undo: button("Undo", () => void undo()) };
    },
    openList: list.open,
  };
}

type Fields = Pick<Mark, "name" | "note" | "folder" | "color">;
