/** Marks and tracks on the map, and their forms (ADR-049, ADR-092). The list is in library.ts. */
import { type ExpressionSpecification, type GeoJSONSource, LngLat, type Map as MlMap } from "maplibre-gl";
import { formatLatLon } from "../lib/coords";
import { colorOf, COLORS, type Folder, folderOf, hexOf, inkOn, isShown, isToday, type Item, averageSpeed, formatDuration, gapsIn, newId, nextLook, measureTrack, type Segment, type Track, TYPE_COLORS } from "../lib/library";
import { dateOf, isMarkType, type Mark, MARK_TYPES, type MarkType, nameAs, nextName, typeOf } from "../lib/marks";
import { MARK_PATHS } from "../lib/markpaths";
import { browserStore, isOutdated, type Stored } from "../lib/store";
import { formatSpan, formatTime, mapDate } from "../lib/sun";
import { formatSpeed } from "../lib/live";
import type { Bar } from "./bar";
import type { Here } from "./here";
import { button, h, markBadge, recolorBadge } from "./dom";
import { colorPicker, folderSelect } from "./fields";
import { gapPaint, IS_GAP, TODAY_WIDTH, WIDTH } from "./trackline";
import { exportFile } from "./files";
import { refOf, trackLine, wireList } from "./library";
import { positionNow } from "./position";
import { wireRecorder } from "./record";
import { closeSheet, openSheet } from "./sheet";
import { addTrimLayers, openTrim } from "./trim";
import type { Ground } from "../lib/remind";
import { wireReminders } from "./remind";
import { onWater } from "../lib/trim";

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

export function wireMarks(map: MlMap, view: View, here: Here, bar: Bar, groundAt: (p: { lon: number; lat: number }) => Promise<Ground>): Marks {
  let lib: Stored = { marks: [], tracks: [], folders: [], open: [], unreadable: 0 }; // unreadable entries are left as they are
  let peek: string | null = null; // the item opened from the list: drawn even if hidden, until its card is closed
  let alone: string | null = null; // the track being trimmed: the others are hidden meanwhile
  let locating: AbortController | null = null; // while waiting for a position to save
  let fresh: { id: string; text: string } | null = null; // saved by saveHere, until its readout is closed
  const points = new Map<string, Segment[]>(); // of the tracks drawn so far
  /** Which points a track has: a trim, here or in another tab, changes them (ADR-103). */
  const shape = (t: Track) => [t.count, t.start, t.end, ...t.bbox].join();
  const none = { type: "FeatureCollection" as const, features: [] };
  map.addSource("tracks", { type: "geojson", data: none });
  const round = { "line-cap": "round", "line-join": "round" } as const;
  const layout = { ...round, "line-sort-key": ["+", ["case", ["get", "today"], 1, 0], ["case", ["get", "open"], 2, 0]] as ExpressionSpecification }; // the one whose card is open on top, then today's
  const width = (part: "casing" | "line"): ExpressionSpecification => ["case", ["get", "today"], TODAY_WIDTH[part], WIDTH[part]];
  map.addLayer({ id: "tracks-gaps", type: "line", source: "tracks", filter: IS_GAP, paint: gapPaint(["get", "color"]) });
  map.addLayer({ id: "tracks-casing", type: "line", source: "tracks", filter: ["!", IS_GAP], layout, paint: { "line-color": "#fff", "line-width": width("casing") } });
  map.addLayer({ id: "tracks-line", type: "line", source: "tracks", filter: ["!", IS_GAP], layout, paint: { "line-color": ["get", "color"], "line-width": width("line") } });
  map.addSource("marks", { type: "geojson", data: none });
  // Names in a layer of their own below the icons: MapLibre places the upper layer first, so names make way for every
  // mark's icon, and are never drawn over one. Dates once there is room (ADR-098).
  map.addLayer({
    id: "mark-names",
    type: "symbol",
    source: "marks",
    minzoom: 12,
    layout: {
      "text-field": ["step", ["zoom"], ["get", "name"], 14.5, ["format", ["get", "name"], {}, ["get", "date"], { "font-scale": 0.85 }]],
      "text-size": 12,
      "text-font": ["Noto Sans Bold"],
      "text-variable-anchor": ["top", "left", "right", "bottom"], // below the icon, else where there is room
      "text-radial-offset": 1.7, // clear of the box around its own icon
      "text-justify": "auto",
    },
    paint: { "text-color": "#14284a", "text-halo-color": "#fff", "text-halo-width": 1.8 },
  });
  map.addLayer({
    id: "marks",
    type: "symbol",
    source: "marks",
    layout: {
      "icon-image": ["concat", "mark|", ["get", "type"], "|", ["get", "color"]],
      "icon-allow-overlap": true,
    },
  });

  const drawn = <T extends Mark | Track>(items: T[]) => items.filter((i) => i.id === peek || isShown(i, folderOf(lib, i)));
  let drawing = 0;
  let day = "";
  async function draw() {
    const id = ++drawing;
    day = mapDate(new Date());
    (map.getSource("marks") as GeoJSONSource).setData({
      type: "FeatureCollection",
      features: drawn(lib.marks).map((m) => ({
        type: "Feature",
        properties: { id: m.id, name: m.name, date: `\n${dateOf(m)}`, type: typeOf(m), color: hexOf(m) },
        geometry: { type: "Point", coordinates: [m.lon, m.lat] },
      })),
    });
    const tracks = drawn(lib.tracks).filter((t) => !alone || t.id === alone);
    const missing = tracks.map((t) => t.id).filter((t) => !points.has(t));
    try {
      const read = missing.length ? await store.points(missing) : [];
      if (id !== drawing) return; // read before a trim, maybe
      for (const [t, segments] of read) points.set(t, segments);
    } catch (e) {
      console.error("tracks can't be read", e); // those that could be are drawn
    }
    if (id !== drawing) return; // a later look has drawn them
    (map.getSource("tracks") as GeoJSONSource).setData({
      type: "FeatureCollection",
      features: tracks.flatMap((t) => {
        const segments = points.get(t.id) ?? [];
        const look = { id: t.id, color: hexOf(t), today: isToday(t), open: t.id === peek };
        const line = (gap: boolean) => (s: Segment) => ({
          type: "Feature" as const,
          properties: { ...look, gap },
          geometry: { type: "LineString" as const, coordinates: s.map((p) => [p.lon, p.lat]) },
        });
        return [...segments.filter((s) => s.length > 1).map(line(false)), ...gapsIn(segments).map(line(true))];
      }),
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
    const shapes = new Map(lib.tracks.map((t) => [t.id, shape(t)]));
    lib = now;
    const same = new Set(lib.tracks.filter((t) => shapes.get(t.id) === shape(t)).map((t) => t.id));
    for (const t of points.keys()) if (!same.has(t)) points.delete(t);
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
    bar,
    here,
    tracks: () => lib.tracks,
    async finished(id) {
      await refresh();
      const t = lib.tracks.find((x) => x.id === id);
      if (!t) return;
      const line = h("div", { className: "nav" });
      openTrack(t, [line]);
      void landTime(t).then((text) => (line.textContent = text));
    },
    say: (text) => view.card([h("div", { role: "alert", className: "nav" }, text)], []),
  });

  wireReminders(recorder, groundAt);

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
  addTrimLayers(map);
  void refresh();
  // At midnight today's tracks become yesterday's.
  setInterval(() => {
    if (day === mapDate(new Date())) return;
    void draw();
    list.redraw();
  }, 60_000);
  store.onChange(() => void refresh()); // other tabs

  /** Name, note, folder and colour, with Save and Delete; `start` fills a new one, `more` goes above the note.
   * `mark`: the type chosen now, the name that goes with it, and `paint`, told the colour whenever it may have changed. */
  function form(old: Mark | Track | null, start: Omit<Fields, "note">, more: HTMLElement[], buttons: HTMLElement[], save: (f: Fields) => Promise<void>, remove: () => Promise<void>, mark?: { type: () => string; name: () => string; paint: (hex: string) => void }) {
    const name = h("input", { type: "text", maxLength: 80, value: start.name, autocomplete: "off" });
    const note = h("textarea", { rows: 2, maxLength: 2000, value: old?.note ?? "" });
    let named = false; // by the user, here
    name.addEventListener("input", () => (named = name.value.trim() !== ""));
    const typeNow = () => mark && typeOf({ type: mark.type() });
    const first = { type: typeNow(), color: colorOf(mark || !old ? { color: start.color, type: mark?.type() } : (old as Track)) };
    const color = colorPicker(first.color);
    // Another type brings its own colour, unless the user has chosen one: here, or before for the mark being edited.
    const follows = first.type && (!old || first.color === TYPE_COLORS[first.type]);
    const { select, settle } = folderSelect(() => lib, newFolder, start.folder);
    let folder = select.value || undefined;
    let choosing: Promise<void> = Promise.resolve();
    select.addEventListener("change", () => {
      choosing = settle().then((f) => {
        if (f !== null) folder = f;
      });
    });
    const repaint = () => mark?.paint(COLORS[color.value()].hex);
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
    // Type or colour, after their own listeners.
    el.addEventListener("change", (ev) => {
      const type = typeNow();
      if (type && (ev.target as HTMLInputElement).name === "mark-type") {
        if (follows && !color.picked()) color.set(type === first.type ? first.color : TYPE_COLORS[type]); // back again: as at first
        if (!named) name.value = mark!.name();
      }
      repaint();
    });
    repaint();
    el.addEventListener("submit", (ev) => {
      ev.preventDefault();
      if (saving) return; // a second tap would add the mark twice
      saving = true;
      void choosing
        .then(() => save({ name: name.value.trim() || (mark?.name() ?? start.name), note: note.value.trim(), folder, color: mark || color.picked() ? color.value() : start.color })) // a track's goes by day until one is picked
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
      const badge = markBadge(t, hexOf({ type: t }));
      badges.set(t, badge);
      return h("label", {}, radio, badge, MARK_TYPES[t]);
    });
    /** Each type in its own colour, the chosen one in the colour it will have. */
    const paint = (hex: string) => badges.forEach((el, t) => recolorBadge(el, t === typeOf({ type }) ? hex : hexOf({ type: t })));
    const done = async (id: string | null) => {
      closeSheet();
      peek = id; // seen once more, even in a hidden folder
      await refresh();
      view.show(ll);
    };
    const name = () => (old ? nameAs(old, typeOf({ type }), lib.marks) : nextName(lib.marks, typeOf({ type })));
    const made = old ? dateOf(old) : "";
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
      h("div", { className: "hint" }, formatLatLon(ll.lat, ll.lng), made && ` · ${made}`),
      form(old, { ...look, name: name() }, [h("div", { className: "types" }, ...types)], [], save, remove, { type: () => type, name, paint }),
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
    const look = nextLook(lib);
    const m: Mark = { id: newId(), name: nextName(lib.marks, typeOf(look)), ...look, note: "", lat: at.latitude, lon: at.longitude, created: now, changed: now };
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
  function openTrack(t: Track, more: HTMLElement[] = []) {
    const [w, s, e, n] = t.bbox;
    trackCard(t, more);
    const { clientHeight, clientWidth } = map.getContainer();
    const padding = { top: Math.min(60, clientHeight * 0.1), bottom: Math.min(230, clientHeight * 0.4), left: Math.min(40, clientWidth * 0.1), right: 70 };
    map.fitBounds([w, s, e, n], { padding, maxZoom: 16, animate: false });
  }

  /** For a recording left on after landing: how long, to say so beside the Trim button. */
  async function landTime(t: Track): Promise<string> {
    try {
      const all = ((await store.points([t.id])).get(t.id) ?? []).flat();
      const only = await onWater(all, groundAt);
      if (!only || only[1] === all.length - 1) return "";
      return `The last ${formatDuration(all.at(-1)!.t - all[only[1]]!.t)} are on land: Trim can cut them off.`;
    } catch {
      return ""; // offline
    }
  }

  async function trim(t: Track) {
    let segments: Segment[];
    try {
      segments = (await store.points([t.id])).get(t.id) ?? [];
    } catch (e) {
      console.error(e);
      return alert("Couldn't read the track. Reload the page and try again.");
    }
    const reshape = async (to: Segment[], numbers: Parameters<typeof store.reshape>[1], more: (now: Track) => [HTMLElement[], HTMLButtonElement[]]) => {
      const r = await change(store.reshape(t.id, numbers, to));
      if (!r) return false;
      await refresh();
      const now = lib.tracks.find((x) => x.id === t.id);
      if (now) trackCard(now, ...more(now));
      else view.dismiss(); // deleted in another tab
      return true;
    };
    openTrim(map, t, segments, groundAt, (kept) =>
      reshape(kept, measureTrack(kept), () => [
        [h("div", { className: "nav", role: "status" }, "Trimmed")],
        [button("Undo", () => void reshape(segments, t, () => [[], []]))],
      ]),
      () => {
        alone = null;
        void draw();
      },
    );
    alone = t.id;
    void draw();
  }

  function trackCard(t: Track, more: HTMLElement[] = [], buttons: HTMLButtonElement[] = []) {
    const item: Item & { kind: "track" } = { kind: "track", ...t };
    const times = t.start !== null && t.end !== null ? [h("div", {}, formatSpan(new Date(t.start), new Date(t.end)))] : [];
    const average = averageSpeed(t);
    const speeds = [
      ...(average !== null ? [`Moving ${formatDuration(t.moving!)}`, `average ${formatSpeed(average)}`] : []),
      ...(t.maxSpeed !== undefined ? [`max ${formatSpeed(t.maxSpeed)}`] : []),
    ].join(" · ");
    view.card(
      [h("div", {}, h("b", {}, t.name)), h("div", {}, trackLine(item)), ...times, ...(speeds ? [h("div", {}, speeds)] : []), ...(t.note ? [h("div", { className: "nav note" }, t.note)] : []), ...more],
      [button("Edit track", () => editTrack(t)), ...(t.count > 2 ? [button("Trim", () => void trim(t))] : []), ...buttons],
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
    badge: (m) => markBadge(typeOf(m), hexOf(m), true),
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
