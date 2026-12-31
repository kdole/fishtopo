/** Water temperature in place of the depth colours, and temperature breaks as lines over either (ADR-108): the
 * switches in the Layers sheet, the map layers, the key at the top left and a tap's line. Contours, hazards,
 * marks and tracks stay as they are. Nothing is downloaded until one of the two is on. */
import type { GeoJSONSource, LayerSpecification, LngLat, Map as MlMap } from "maplibre-gl";
import { retrying } from "../lib/retry";
import { AGE, BREAKS, breakText, fetchGrid, fetchLines, fetchRun, FILL, isOld, paintTemp, type Run, SENSOR, TEMP, type TempGrids, tempRange, tempText, turbo, when } from "../lib/satellite";
import { parseWater, type Water } from "../lib/viewlink";
import type { ValueGrid } from "../lib/valuegrid";
import { addCredits, addReading } from "./about";
import { button, h } from "./dom";
import { addWaterSwitch } from "./layers";

const KEY = "fishtopo.water";
const KEY_BREAKS = "fishtopo.breaks";
const MODES = [
  ["depth", "Depth"],
  ["temp", "Temperature"],
] as const;


const NEW_RUN_MS = 5 * 60_000; // how often to look for a newer run
const TICK_MS = 30_000; // after a failure, sooner
const TAP_PX = 14;
const CREDITS = ["Water temperature: NOAA ACSPO (GOES-18, NOAA-20, NOAA-21); gaps filled with MUR, NASA JPL"];
const READING =
  "Water temperature (Layers) comes from satellites, which can't see through clouds: each spot shows its last clear view of the past three days. Tap to see when that was. Striped areas had none and show a smoothed estimate. Black lines are temperature breaks: more may be hidden under clouds.";

const read = (key: string) => {
  try {
    return localStorage.getItem(key);
  } catch {
    return null; // storage blocked: the defaults
  }
};
const keep = (key: string, value: string) => {
  try {
    localStorage.setItem(key, value);
  } catch {
    // storage blocked: the choice lasts until the page closes
  }
};

export type WaterView = ReturnType<typeof wireWater>;

/** `base`: where the satellite data is, ending in "/". Call it once the depth layers are on the map. */
export function wireWater(map: MlMap, base: string) {
  const asked = parseWater(location.hash); // a shared view's
  let mode: Water = asked.water ?? (read(KEY) === "temp" ? "temp" : "depth");
  /** Until chosen, breaks go with the temperature. */
  let breaks: boolean | null = asked.breaks ?? { "0": false, "1": true }[read(KEY_BREAKS) ?? ""] ?? null;
  const breaksOn = () => breaks ?? mode === "temp";
  const active = () => mode === "temp" || breaksOn();

  let latest: Run | null = null;
  /** The runs on the map: they can be older than the latest while its files are on their way, or fail to come. */
  let drawn: Run | null = null;
  let lined: Run | null = null;
  let grids: TempGrids = { temp: null, age: null, sensor: null, fill: null };
  let failed = false;
  let looked = 0; // when the newest run was last asked for
  let turn = 0; // answers to an older turn are dropped
  let busy = false;
  let details = 0; // reading times on their way

  const relief = map.getStyle().layers.filter((l) => l.id.startsWith("relief-baked")).map((l) => l.id);
  map.addSource("breaks", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
  const grad = ["coalesce", ["get", "grad_c_km"], 0.15];
  const line = (id: string, color: string, from: number, to: number) =>
    map.addLayer(
      {
        id,
        type: "line",
        source: "breaks",
        layout: { "line-cap": "round", "line-join": "round", visibility: "none" },
        paint: { "line-color": color, "line-width": ["interpolate", ["linear"], grad, 0.15, from, 0.4, to] },
      } as unknown as LayerSpecification,
      "fishtopo-land",
    );
  line("breaks-casing", "rgba(255,255,255,0.85)", 4, 6);
  line("breaks", "#111", 1.8, 3.5);

  const buttons = new Map(
    MODES.map(([m, text]) => [
      m,
      button(text, () => {
        mode = m;
        keep(KEY, m);
        apply();
      }),
    ]),
  );
  const input = h("input", { type: "checkbox", id: "t-breaks" });
  input.setAttribute("role", "switch");
  input.addEventListener("change", () => {
    breaks = input.checked;
    keep(KEY_BREAKS, breaks ? "1" : "0");
    apply();
  });
  addWaterSwitch([...buttons.values()], input);
  addCredits(...CREDITS);
  addReading(READING);

  const scale = h("div", { className: "scale" });
  const bar = h("i");
  bar.style.background = `linear-gradient(to right, ${Array.from({ length: 13 }, (_, i) => `rgb(${turbo(i / 12).join()})`).join()})`;
  const ends = h("div", { className: "ends" });
  scale.append(bar, ends);
  const said = h("div");
  said.setAttribute("role", "status");
  const key = h("div", { id: "water-key", hidden: true }, scale, said);
  const striped = h("div", { className: "striped" }, "Striped: estimate, under clouds");
  key.append(striped);
  document.body.append(key);

  function describe() {
    const temp = mode === "temp";
    key.hidden = !active();
    const run = temp ? drawn : lined;
    const e = run?.layers[temp ? TEMP : BREAKS];
    scale.hidden = !(temp && e?.status === "ok");
    striped.hidden = scale.hidden || !grids.fill;
    const [lo, hi] = tempRange(e);
    ends.replaceChildren(h("span", {}, `${lo} °F`), h("span", {}, `${hi} °F`));
    const name = temp ? "Water temperature" : "Temperature breaks";
    const now = Date.now();
    const to = e?.data_time ? ` to ${when(Date.parse(e.data_time), now).replace(/ (?=[AP]M|today)/g, "\u00a0")}` : "";
    let text = `${name}, 3 days${to}`;
    let warn = true;
    if (!run) [text, warn] = failed ? [`Couldn't load ${name.toLowerCase()}. Trying again.`, true] : [`Loading ${name.toLowerCase()}…`, false];
    else if (e?.status !== "ok") text = `${name}: none right now`;
    else if (isOld(run, now)) text = `Old data: ${name.toLowerCase()}${to}`;
    else warn = false;
    // Without a word, no lines would read as no breaks.
    if (temp && breaksOn() && run) {
      if (!lined && failed) [text, warn] = [`${text}. Couldn't load the breaks.`, true];
      else if (lined && lined.layers[BREAKS]?.status !== "ok") [text, warn] = [`${text}. No breaks right now.`, true];
    }
    said.textContent = text;
    key.classList.toggle("warn", warn);
  }

  function draw(run: Run, temp: ValueGrid) {
    const { width, height, bbox } = temp.header;
    const canvas = h("canvas", { width, height });
    canvas.getContext("2d")!.putImageData(new ImageData(paintTemp(temp, grids.fill, tempRange(run.layers[TEMP])), width, height), 0, 0);
    const [w, s, e, n] = bbox;
    // A new source each time: one that isn't animated reads its canvas once.
    if (map.getLayer("water-temp")) map.removeLayer("water-temp");
    if (map.getSource("water-temp")) map.removeSource("water-temp");
    map.addSource("water-temp", { type: "canvas", canvas, animate: false, coordinates: [[w, n], [e, n], [e, s], [w, s]] } as never);
    const above = map.getLayer("land-drying") ? "land-drying" : "fishtopo-outside";
    map.addLayer({ id: "water-temp", type: "raster", source: "water-temp", paint: { "raster-resampling": "linear", "raster-fade-duration": 0 } }, above);
  }

  /** What the map shows of what is here. The depth colours go even before the temperatures come: one must not
   * be taken for the other. */
  function show() {
    const visible = (ids: string[], on: boolean) => {
      for (const id of ids) if (map.getLayer(id)) map.setLayoutProperty(id, "visibility", on ? "visible" : "none");
    };
    visible(relief, mode === "depth");
    visible(["water-temp"], mode === "temp");
    visible(["breaks-casing", "breaks"], breaksOn());
    for (const [m, b] of buttons) b.setAttribute("aria-pressed", String(m === mode));
    input.checked = breaksOn();
    describe();
  }

  /** Get what is missing for what is on, newest run first. */
  async function load(look: boolean) {
    const id = ++turn;
    const current = () => id === turn;
    busy = true;
    try {
      if (look || !latest) {
        const next = await retrying(() => fetchRun(base));
        if (!current()) return;
        looked = Date.now();
        latest = next; // the last one's picture stays until this one's is here
      }
      const r = latest;
      const grid = (layer: string) => retrying(() => fetchGrid(base, r, layer));
      const lines = breaksOn() && lined?.prefix !== r.prefix ? retrying(() => fetchLines(base, r, BREAKS)) : null;
      lines?.catch(() => {}); // told below, after the temperatures
      if (mode === "temp" && drawn?.prefix !== r.prefix) {
        const [temp, fill] = await Promise.all([grid(TEMP), grid(FILL).catch(() => null)]);
        if (!current()) return;
        grids = { temp, fill, age: null, sensor: null };
        // Without readings (their group failed) an old picture would pass for this run's.
        if (temp) draw(r, temp);
        else if (map.getLayer("water-temp")) map.removeLayer("water-temp");
        drawn = r;
        show();
        const here = grids;
        details++;
        void Promise.all([grid(AGE), grid(SENSOR)])
          .then(
            ([age, sensor]) => Object.assign(here, { age, sensor }),
            (e: unknown) => console.warn("satellite reading times", e),
          )
          .finally(() => details--);
      }
      if (lines) {
        const fc = await lines;
        if (!current()) return;
        (map.getSource("breaks") as GeoJSONSource).setData(fc ?? { type: "FeatureCollection", features: [] });
        lined = r;
      }
      failed = false;
    } catch (e) {
      if (!current()) return;
      console.warn("satellite data", e);
      failed = true;
    } finally {
      if (current()) {
        busy = false;
        show();
      }
    }
  }

  function apply() {
    show();
    if (active()) void load(Date.now() - looked > NEW_RUN_MS);
  }

  const tick = () => {
    if (document.hidden || !active()) return;
    describe(); // the words change as time goes by
    if (!busy && (failed || Date.now() - looked > NEW_RUN_MS)) void load(true);
  };
  setInterval(tick, TICK_MS);
  document.addEventListener("visibilitychange", tick);
  addEventListener("online", tick);
  apply();

  return {
    /** For a shared link. */
    shown: () => ({ water: mode, breaks: breaksOn() }),
    /** Whether a tap's answer may still change. */
    loading: () => busy || details > 0,
    /** A tap's lines, on the water. */
    lines(ll: LngLat): HTMLElement[] {
      const texts: string[] = [];
      if (mode === "temp") {
        if (drawn) texts.push(tempText(drawn, grids, ll.lng, ll.lat, Date.now()) ?? "No water temperature here");
        else texts.push(failed ? "Couldn't load the water temperature" : "Water temperature …");
      }
      if (breaksOn()) {
        const { x, y } = map.project(ll);
        const [hit] = map.queryRenderedFeatures([[x - TAP_PX, y - TAP_PX], [x + TAP_PX, y + TAP_PX]], { layers: ["breaks"] });
        if (hit) texts.push(breakText(hit.properties));
      }
      return texts.map((t) => h("div", { className: "nav" }, t));
    },
  };
}
