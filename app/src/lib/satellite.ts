/** Water temperature and temperature breaks from satellites (ADR-108): what the newest run holds, its colours
 * and its words. The run's files come from TunaTemp's hourly job; degrees C in them, °F here. */
import type { FeatureCollection } from "geojson";
import { decodeGrid, type GridHeader, type ValueGrid, valueAt } from "./valuegrid";

/** A layer of a run; one that failed has another status and no files. */
export interface Entry {
  status: string;
  grid?: string;
  header?: string;
  geojson?: string;
  data_time?: string;
  data_date?: string;
  range?: [number, number];
}

export interface Run {
  /** The run's hour, "2026-12-30T18Z". */
  t: string;
  /** Its folder: another one for the same hour made again. */
  prefix: string;
  layers: Record<string, Entry>;
}

/** The newest clear reading of the last three days at each spot, and what goes with it. */
export const TEMP = "sst_72h";
export const AGE = "sst_72h_age";
export const SENSOR = "sst_72h_source";
export const BREAKS = "fronts_72h";
/** A smoothed daily map without gaps, for where clouds hid the water. */
export const FILL = "mur_bg";

const HOUR = 3_600_000;
/** Runs come every hour: past this, something is broken. */
const OLD_MS = 12 * HOUR;

/** The newest run in `latest.json`. */
export function newestRun(json: unknown): Run {
  const m = json as { schema?: number; runs?: Run[] };
  if (m?.schema !== 1) throw new Error(`satellite data of format ${m?.schema}`);
  const run = m.runs?.[0];
  if (!run?.layers || Number.isNaN(runTime(run))) throw new Error("satellite data without a run");
  return run;
}

/** When a run was made, in ms. */
export const runTime = (run: Run) => Date.parse(run.t.replace(/T(\d\d)Z$/, "T$1:00:00Z"));
export const isOld = (run: Run, now: number) => now - runTime(run) > OLD_MS;

async function get(url: string): Promise<Response> {
  const r = await fetch(url); // no cache modes: Safari then asks for more than CORS allows (ADR-042)
  if (!r.ok) throw Object.assign(new Error(`HTTP ${r.status} for ${url}`), { status: r.status });
  return r;
}

/** `base` ends in "/". The query differs each time, so no cache answers with an old run. */
export const fetchRun = async (base: string) => newestRun(await (await get(`${base}latest.json?t=${Date.now()}`)).json());

/** A layer's grid; null if the run has none. */
export async function fetchGrid(base: string, run: Run, layer: string): Promise<ValueGrid | null> {
  const e = run.layers[layer];
  if (e?.status !== "ok" || !e.grid || !e.header) return null;
  const [header, raw] = await Promise.all([get(base + e.header).then((r) => r.json()), get(base + e.grid).then((r) => r.arrayBuffer())]);
  return decodeGrid(header as GridHeader, raw);
}

export async function fetchLines(base: string, run: Run, layer: string): Promise<FeatureCollection | null> {
  const e = run.layers[layer];
  if (e?.status !== "ok" || !e.geojson) return null;
  return (await get(base + e.geojson)).json() as Promise<FeatureCollection>;
}

export const toF = (c: number) => c * 1.8 + 32;

/** The colours' ends in °F: nearly all of the run's sea, out to the next half degree. */
export function tempRange(e: Entry | undefined): [number, number] {
  if (!e?.range) return [48, 70];
  const [lo, hi] = [Math.floor(toF(e.range[0]) * 2) / 2, Math.ceil(toF(e.range[1]) * 2) / 2];
  return hi > lo ? [lo, hi] : [lo, lo + 0.5];
}

/** Google's "Turbo" (polynomial approximation, Mikhailov 2019), 0..1 → RGB. */
export function turbo(t: number): [number, number, number] {
  const x = Math.min(1, Math.max(0, t));
  const at = (...c: number[]) => Math.round(255 * Math.min(1, Math.max(0, c.reduceRight((sum, k) => sum * x + k, 0))));
  return [
    at(0.13572138, 4.6153926, -42.66032258, 132.13108234, -152.94239396, 59.28637943),
    at(0.09140261, 2.19418839, 4.84296658, -14.18503333, 4.27729857, 2.82956604),
    at(0.1066733, 12.64194608, -60.58204836, 110.36276771, -89.90310912, 27.34824973),
  ];
}

const GRAY = 225;
const STRIPE_EVERY = 6; // cells

/** The map's picture, RGBA: each cell's temperature in the colours of `range`; where there is none, the filling
 * map's, paler and striped, so it can't be taken for a reading. */
export function paintTemp(temp: ValueGrid, fill: ValueGrid | null, [lo, hi]: [number, number]): Uint8ClampedArray<ArrayBuffer> {
  const { width, height } = temp.header;
  const out = new Uint8ClampedArray(width * height * 4);
  const colors = Array.from({ length: 256 }, (_, i) => turbo(i / 255));
  const under = fill?.header.width === width && fill.header.height === height ? fill.values : null;
  for (let i = 0; i < temp.values.length; i++) {
    const seen = !Number.isNaN(temp.values[i]!);
    const v = toF(seen ? temp.values[i]! : (under?.[i] ?? NaN));
    if (Number.isNaN(v)) continue;
    const rgb = colors[Math.round(255 * Math.min(1, Math.max(0, (v - lo) / (hi - lo))))]!;
    const gray = seen ? 0 : ((i % width) + Math.floor(i / width)) % STRIPE_EVERY ? 0.6 : 0.85;
    for (let k = 0; k < 3; k++) out[i * 4 + k] = rgb[k]! * (1 - gray) + GRAY * gray;
    out[i * 4 + 3] = 255;
  }
  return out;
}

const PACIFIC = "America/Los_Angeles";
/** "7 AM today", "Tue 7 AM", and with the date once the weekday could be last week's. */
export function when(ms: number, now: number): string {
  const f = (o: Intl.DateTimeFormatOptions, at = ms) => new Intl.DateTimeFormat("en-US", { timeZone: PACIFIC, ...o }).format(at);
  const hour = f({ hour: "numeric" }).replace(/\s/g, " ");
  const day: Intl.DateTimeFormatOptions = { year: "numeric", month: "numeric", day: "numeric" };
  if (f(day) === f(day, now)) return `${hour} today`;
  return now - ms < 6 * 24 * HOUR ? `${f({ weekday: "short" })} ${hour}` : `${f({ month: "short", day: "numeric" })}, ${hour}`;
}

const SENSORS: Record<string, string> = { goes18: "GOES-18", n20: "NOAA-20", n21: "NOAA-21" };

/** The grids a tap reads; those not here (yet) are null. */
export interface TempGrids {
  temp: ValueGrid | null;
  age: ValueGrid | null;
  sensor: ValueGrid | null;
  fill: ValueGrid | null;
}

/** The water temperature at a spot and when it was seen; null outside the data (bays, far out). */
export function tempText(run: Run, g: TempGrids, lon: number, lat: number, now: number): string | null {
  const at = (grid: ValueGrid | null) => (grid ? valueAt(grid, lon, lat) : NaN);
  const c = at(g.temp);
  if (!Number.isNaN(c)) {
    const age = at(g.age);
    const code = g.sensor?.header.codes?.[String(at(g.sensor))];
    const seen = Number.isNaN(age) ? "" : `, seen ${when(runTime(run) - age * HOUR, now)}${code ? ` by ${SENSORS[code] ?? code}` : ""}`;
    return `Water ${toF(c).toFixed(1)} °F${seen}`;
  }
  const est = at(g.fill);
  const date = run.layers[FILL]?.data_date;
  if (Number.isNaN(est)) return null;
  const day = date ? ` for ${new Date(`${date}T12:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" })}` : "";
  return `Water about ${toF(est).toFixed(0)} °F: clouds for 3 days, smoothed estimate${day}`;
}

/** A break: how much the temperature changes across it, and how sharply. */
export function breakText(p: { dt_c?: unknown; grad_c_km?: unknown }): string {
  const parts = [
    ...(typeof p.dt_c === "number" ? [`${(Math.abs(p.dt_c) * 1.8).toFixed(1)} °F`] : []),
    ...(typeof p.grad_c_km === "number" ? [`${(p.grad_c_km * 1.8 * 1.852).toFixed(1)} °F per nm`] : []),
  ];
  return `Temperature break${parts.length ? `: ${parts.join(", ")}` : ""}`;
}
