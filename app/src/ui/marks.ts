import { type GeoJSONSource, LngLat, type Map as MlMap } from "maplibre-gl";
import { formatLatLon } from "../lib/coords";
import {
  isMarkType,
  type Mark,
  MARK_TYPES,
  type MarkType,
  newMarks,
  nextName,
  parseGpx,
  toGpx,
} from "../lib/marks";
import { browserStore } from "../lib/store";
import { button, h } from "./dom";
import { closeSheet, openSheet } from "./sheet";

const store = browserStore();

/** Run a change to the stored marks. Null, with a message, if it couldn't be stored: nothing is changed then. */
async function change<T>(work: Promise<T>): Promise<{ result: T } | null> {
  try {
    const result = await work;
    void navigator.storage?.persist?.().catch(() => false); // ask the browser not to clear it (ADR-049)
    return { result };
  } catch (e) {
    console.error(e);
    alert("Couldn't save. The browser's storage is full or blocked.");
    return null;
  }
}

/** Map icon for `mark|<type>`: the type's emoji on a white disc. Null for other ids. */
export function markIcon(id: string, ratio: number): ImageData | null {
  const type = id.startsWith("mark|") ? id.slice(5) : null;
  if (!isMarkType(type)) return null;
  const s = Math.round(30 * ratio);
  const canvas = h("canvas", { width: s, height: s });
  const c = canvas.getContext("2d")!;
  c.beginPath();
  c.arc(s / 2, s / 2, s / 2 - 1.5 * ratio, 0, 2 * Math.PI);
  c.fillStyle = "#fff";
  c.fill();
  c.lineWidth = 1.5 * ratio;
  c.strokeStyle = "#14284a";
  c.stroke();
  c.font = `${Math.round(s * 0.52)}px system-ui, sans-serif`;
  c.textAlign = "center";
  c.textBaseline = "middle";
  c.fillStyle = "#14284a";
  c.fillText(MARK_TYPES[type].emoji, s / 2, s / 2 + s * 0.03);
  return c.getImageData(0, 0, s, s);
}

export interface Marks {
  /** The mark nearest a screen point, within its icon and a little around it. */
  at(p: { x: number; y: number }): Mark | null;
  /** Form for a new mark at a spot, or for an existing one. */
  edit(spot: LngLat | Mark): void;
  openList(): void;
}

/** `show(ll)` puts the readout on a spot that's on screen; `goTo(ll)` moves the map there first. */
export function wireMarks(map: MlMap, show: (ll: LngLat) => void, goTo: (ll: LngLat) => void): Marks {
  let marks: Mark[] = [];
  let unreadable = 0; // stored entries that can't be read; they are left as they are
  map.addSource("marks", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
  map.addLayer({
    id: "marks",
    type: "symbol",
    source: "marks",
    layout: {
      "icon-image": ["concat", "mark|", ["get", "type"]],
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

  let asked = 0;
  let shown = 0;
  const refresh = async () => {
    const id = ++asked;
    let now: Awaited<ReturnType<typeof store.load>>;
    try {
      now = await store.load();
    } catch (e) {
      console.error("stored marks can't be read", e);
      now = { marks: [], unreadable: 1 };
    }
    if (id < shown) return; // a later look came back first
    shown = id;
    ({ marks, unreadable } = now);
    (map.getSource("marks") as GeoJSONSource).setData({
      type: "FeatureCollection",
      features: marks.map((m) => ({
        type: "Feature",
        properties: { id: m.id, name: m.name, type: m.type },
        geometry: { type: "Point", coordinates: [m.lon, m.lat] },
      })),
    });
  };
  void refresh();
  store.onChange(() => void refresh()); // other tabs

  function edit(spot: LngLat | Mark) {
    const old = spot instanceof LngLat ? null : spot;
    const ll = spot instanceof LngLat ? spot : new LngLat(spot.lon, spot.lat);
    const name = h("input", { type: "text", maxLength: 80, value: old?.name ?? nextName(marks), autocomplete: "off" });
    const note = h("textarea", { rows: 2, maxLength: 2000, value: old?.note ?? "" });
    let type: MarkType = old?.type ?? "spot";
    let saving = false;
    const types = (Object.keys(MARK_TYPES) as MarkType[]).map((t) => {
      const radio = h("input", { type: "radio", name: "mark-type", value: t, checked: t === type });
      radio.addEventListener("change", () => (type = t));
      return h("label", {}, radio, h("span", {}, MARK_TYPES[t].emoji), MARK_TYPES[t].label);
    });
    const done = async () => {
      closeSheet();
      await refresh();
      show(ll);
    };
    const save = async () => {
      const now = new Date().toISOString();
      const m: Mark = {
        id: old?.id ?? newId(),
        name: name.value.trim() || old?.name || nextName(marks),
        type,
        note: note.value.trim(),
        lat: ll.lat,
        lon: ll.lng,
        created: old?.created ?? now,
        changed: now,
      };
      // An edited mark that another tab deleted meanwhile is put back.
      if (await change(store.put([m]))) await done();
    };
    const remove = async () => {
      if (!confirm(`Delete "${old!.name}"?`)) return;
      if (await change(store.remove(old!.id))) await done();
    };
    const form = h(
      "form",
      { className: "mark-form" },
      h("label", {}, "Name", name),
      h("div", { className: "types" }, ...types),
      h("label", {}, "Note", note),
      h(
        "div",
        { className: "row" },
        h("button", { type: "submit", className: "primary" }, "Save"),
        ...(old ? [button("Delete", () => void remove(), "danger")] : []),
      ),
    );
    form.addEventListener("submit", (ev) => {
      ev.preventDefault();
      if (saving) return; // a second tap would add the mark twice
      saving = true;
      void save().finally(() => (saving = false));
    });
    openSheet(old ? "Edit mark" : "New mark", h("div", { className: "hint" }, formatLatLon(ll.lat, ll.lng)), form);
  }

  async function openList(message = "") {
    await refresh();
    const rows = [...marks]
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))
      .map((m) => {
        const go = () => {
          closeSheet();
          goTo(new LngLat(m.lon, m.lat));
        };
        const b = button("", go);
        b.append(h("span", {}, MARK_TYPES[m.type].emoji), m.name);
        return h("li", {}, b);
      });
    const file = h("input", { type: "file", accept: ".gpx,application/gpx+xml,application/xml,text/xml", hidden: true });
    file.addEventListener("change", async () => {
      const f = file.files?.[0];
      if (f) await openList(await importFile(f));
    });
    const out = button("Export GPX", () => void exportFile(marks));
    out.disabled = !marks.length;
    openSheet(
      "Marks",
      ...(message ? [h("div", { className: "message", role: "status" }, message)] : []),
      ...(rows.length ? [h("ul", { className: "mark-list" }, ...rows)] : []),
      ...(rows.length || unreadable ? [] : [h("div", {}, "No marks yet. Tap the map, then Save mark.")]),
      ...(unreadable ? [h("div", {}, "Some marks can't be read in this browser. What is stored was left as it is.")] : []),
      h("div", { className: "row" }, out, button("Import GPX", () => file.click()), file),
      h("div", { className: "hint" }, "Marks are kept only in this browser. Export them now and then as a backup."),
    );
  }

  return {
    // By position, not by what's drawn: a mark just saved isn't on the map for a few frames.
    at(p) {
      const near = marks
        .map((m) => {
          const q = map.project([m.lon, m.lat]);
          return { m, d: Math.hypot(q.x - p.x, q.y - p.y) };
        })
        .filter((x) => x.d < 22)
        .sort((a, b) => a.d - b.d);
      return near[0]?.m ?? null;
    },
    edit,
    openList: () => void openList(),
  };
}

/** Random id; crypto.randomUUID is missing on plain-http pages (phone testing against the dev server). */
function newId(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, "0")).join("");
}

async function importFile(f: File): Promise<string> {
  let found: Mark[];
  try {
    found = parseGpx(await f.text(), new Date(), newId);
  } catch (e) {
    console.warn(e);
    return `Couldn't read ${f.name}: it isn't a GPX file.`;
  }
  if (!found.length) return `${f.name} has no waypoints.`;
  const done = await change(store.add((have) => newMarks(have, found)));
  if (!done) return "Nothing was imported.";
  const added = done.result.length;
  const skipped = found.length - added;
  return `${added} imported${skipped ? `, ${skipped} already here` : ""}.`;
}

async function exportFile(marks: Mark[]) {
  const file = new File([toGpx(marks)], "fishtopo-marks.gpx", { type: "application/gpx+xml" });
  // Phones: the share sheet (Files, AirDrop, mail), where the browser takes GPX files. Else a download.
  if (matchMedia("(pointer: coarse)").matches && navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file] });
      return;
    } catch (e) {
      if (e instanceof DOMException && e.name === "AbortError") return; // closed by the user
      console.warn(e);
    }
  }
  const url = URL.createObjectURL(file);
  const a = h("a", { href: url, download: file.name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
