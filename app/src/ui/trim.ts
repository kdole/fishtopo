/** The sheet that cuts the start and the end off a track (ADR-103), with what goes in gray on the map. */
import { type GeoJSONSource, type Map as MlMap } from "maplibre-gl";
import { formatNm, leg } from "../lib/geo";
import { formatDuration, measureTrack, type Segment, type Track } from "../lib/library";
import { formatTime } from "../lib/sun";
import type { Ground } from "../lib/remind";
import { cut, inOrder, nearestTo, onWater, type Span } from "../lib/trim";
import { button, h } from "./dom";
import { closeSheet, onSheetClose, openSheet } from "./sheet";
import { TODAY_WIDTH } from "./trackline";

export function addTrimLayers(map: MlMap) {
  map.addSource("trim", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
  const round = { "line-cap": "round", "line-join": "round" } as const;
  map.addLayer({ id: "trim-casing", type: "line", source: "trim", filter: ["==", ["geometry-type"], "LineString"], layout: round, paint: { "line-color": "#fff", "line-width": TODAY_WIDTH.casing } });
  map.addLayer({ id: "trim-line", type: "line", source: "trim", filter: ["==", ["geometry-type"], "LineString"], layout: round, paint: { "line-color": "#8a929c", "line-width": TODAY_WIDTH.line } });
  map.addLayer({ id: "trim-end", type: "circle", source: "trim", filter: ["==", ["geometry-type"], "Point"], paint: { "circle-radius": 7, "circle-color": "#14406e", "circle-stroke-color": "#fff", "circle-stroke-width": 2.5 } });
  map.addLayer({
    id: "trim-name", type: "symbol", source: "trim", filter: ["==", ["geometry-type"], "Point"],
    layout: { "text-field": ["get", "name"], "text-font": ["Noto Sans Bold"], "text-size": 13, "text-anchor": "bottom", "text-offset": [0, -0.7], "text-allow-overlap": true, "text-ignore-placement": true },
    paint: { "text-color": "#14284a", "text-halo-color": "#fff", "text-halo-width": 1.8 },
  });
}

/** `save` gets what is kept, and says whether it is stored. */
export function openTrim(map: MlMap, track: Track, segments: Segment[], groundAt: (p: { lon: number; lat: number }) => Promise<Ground>, save: (kept: Segment[]) => Promise<boolean>, closed: () => void) {
  const points = segments.flat();
  const last = points.length - 1;
  const timed = inOrder(points);
  // Without times the handles go by distance.
  const far = [0];
  for (let i = 1; i <= last; i++) far.push(far[i - 1]! + leg([points[i - 1]!.lon, points[i - 1]!.lat], [points[i]!.lon, points[i]!.lat]).m);
  const at = timed ? points.map((p) => p.t - points[0]!.t) : far;
  const nearest = (v: number) => nearestTo(at, v);
  const span: Span = [0, last];
  const names = ["Start", "End"] as const;

  const handles = names.map((name, k) => {
    const el = h("input", { type: "range", min: "0", max: String(at[last]), step: "any", ariaLabel: name });
    el.addEventListener("input", () => set(k, nearest(Number(el.value))));
    return el;
  });
  const kept = h("i");
  const slider = h("div", { className: "trim-slider" }, kept, ...handles);
  const values = names.map(() => h("b"));
  const rows = names.map((name, k) => {
    const nudge = (label: string, by: number, what: string) => {
      const b = button(label, () => set(k, span[k]! + by), "icon");
      b.ariaLabel = `${name} ${what}`;
      return b;
    };
    return h("div", { className: "row trim-end" }, h("span", {}, `${name} `, values[k]!), nudge("−", -1, "earlier"), nudge("+", 1, "later"));
  });
  const total = h("div", { role: "status" });
  const water = button("", () => {}, "suggest");
  water.hidden = true;
  const go = button("Trim", () => void store(), "primary");
  let saving = false;
  async function store() {
    if (saving) return;
    saving = true;
    if (await save(cut(segments, span))) closeSheet();
    saving = false;
  }

  function set(k: number, i: number) {
    // Two points at least stay.
    span[k] = k ? Math.min(last, Math.max(i, span[0] + 1)) : Math.max(0, Math.min(i, span[1] - 1));
    draw();
    const p = points[span[k]!]!;
    const { x, y } = map.project([p.lon, p.lat]);
    const { clientWidth, clientHeight } = map.getContainer();
    const { top = 0, bottom = 0 } = map.getPadding(); // what is off the screen (ADR-110)
    if (x < 20 || x > clientWidth - 60 || y < top + 20 || y > clientHeight - bottom - sheetHeight() - 20) map.easeTo({ center: [p.lon, p.lat], offset: [0, -sheetHeight() / 2], duration: 200 });
  }

  function draw() {
    const share = (i: number) => (at[last] ? (100 * at[i]!) / at[last]! : 0);
    handles.forEach((el, k) => {
      el.value = String(at[span[k]!]);
      el.setAttribute("aria-valuetext", label(span[k]!));
      values[k]!.textContent = label(span[k]!);
    });
    handles[0]!.style.zIndex = share(span[0]) > 50 ? "2" : "1"; // of two at one end, the one that can still move is on top
    kept.style.left = `${share(span[0])}%`;
    kept.style.right = `${100 - share(span[1])}%`;
    const m = measureTrack(cut(segments, span));
    const whole = span[0] === 0 && span[1] === last;
    total.textContent = `${whole ? "All of it" : "Kept"}: ${[formatNm(m.distance), ...(timed ? [formatDuration(m.end! - m.start!)] : [])].join(" · ")}`;
    go.disabled = whole;
    const line = (s: Segment) => ({ type: "Feature" as const, properties: {}, geometry: { type: "LineString" as const, coordinates: s.map((p) => [p.lon, p.lat]) } });
    const gone = [...(span[0] ? cut(segments, [0, span[0]]) : []), ...(span[1] < last ? cut(segments, [span[1], last]) : [])];
    (map.getSource("trim") as GeoJSONSource).setData({
      type: "FeatureCollection",
      features: [
        ...gone.filter((s) => s.length > 1).map(line),
        ...names.map((name, k) => ({ type: "Feature" as const, properties: { name }, geometry: { type: "Point" as const, coordinates: [points[span[k]!]!.lon, points[span[k]!]!.lat] } })),
      ],
    });
  }
  const label = (i: number) => (timed ? formatTime(new Date(points[i]!.t)) : formatNm(far[i]!));

  openSheet("Trim track", total, slider, ...rows, water, h("div", { className: "row" }, go, button("Cancel", closeSheet)));
  let open = true;
  onSheetClose(() => {
    open = false;
    closed();
    (map.getSource("trim") as GeoJSONSource).setData({ type: "FeatureCollection", features: [] });
  });
  draw();
  const [w, s, e, n] = track.bbox;
  const { clientHeight } = map.getContainer();
  map.fitBounds([w, s, e, n], { padding: { top: Math.min(40, clientHeight * 0.05), bottom: Math.min(sheetHeight() + 24, clientHeight * 0.65), left: 40, right: 70 }, maxZoom: 16, animate: false });

  void onWater(points, groundAt, () => !open)
    .then((only) => {
      if (!only || !open) return;
      water.textContent = `Only the time on the water: ${label(only[0]).replace(/ P[SD]T$/, "")} to ${label(only[1])}`;
      water.onclick = () => {
        span[0] = only[0];
        span[1] = only[1];
        draw();
      };
      water.hidden = false;
    })
    .catch((e: unknown) => console.warn("no suggestion for a trim", e)); // offline: the handles do
}

const sheetHeight = () => document.getElementById("sheet")!.offsetHeight;
