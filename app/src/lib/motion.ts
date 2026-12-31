/** What the map and the bar at the bottom say about how the user moves (ADR-102). */
import { FT_PER_M } from "./depth";
import { leg } from "./geo";
import { type Fix, MIN_COURSE_MS, MS_PER_KN } from "./live";

/** A number and its small label: "3.2", "kn". */
export type Cell = [value: string, label: string];

const SMOOTH_S = 3; // a course worked out from positions is rough
const OWN_SMOOTH_S = 1; // phones smooth theirs already
const LOSE_COURSE_MS = 0.7 * MS_PER_KN; // lower than where a course starts, so that it doesn't flicker

export interface Heading {
  course: number;
  t: number; // ms
}

/** The course over ground to show, smoothed; null when too slow for it to mean something. */
export function nextHeading(last: Heading | null, f: { speed: number | null; course: number | null; t: number; own?: { course: number } }): Heading | null {
  if (f.speed === null || f.course === null || f.speed < (last ? LOSE_COURSE_MS : MIN_COURSE_MS)) return null;
  if (!last) return { course: f.course % 360, t: f.t };
  const turn = ((f.course - last.course + 540) % 360) - 180; // the short way round
  const share = 1 - Math.exp(-Math.max(0, f.t - last.t) / 1000 / (Number.isFinite(f.own?.course) ? OWN_SMOOTH_S : SMOOTH_S));
  return { course: (last.course + turn * share + 360) % 360, t: f.t };
}

export const CHECK_MS = 10_000; // long enough to walk out of the GPS's error
const CHECK_FEWEST = 5; // positions with a speed
const CHECK_M = 5;

/** Whether the phone's own speed is plainly too low for the way the positions went in the last CHECK_MS: an iPhone
 * once said 0.1 m/s for almost two minutes of walking, with a wrong course too (ADR-106). Both are taken over the
 * same time, so starting or stopping doesn't count. `earlier`: oldest first; `own`: the phone's speed, NaN: none. */
export function ownTooSlow(earlier: (Fix & { own: number })[], f: Fix & { own: number }): boolean {
  const all = [...earlier.filter((e) => f.t - e.t <= CHECK_MS), f];
  const own = all.map((e) => e.own).filter((v) => !Number.isNaN(v));
  const a = all[0]!;
  const s = (f.t - a.t) / 1000;
  if (Number.isNaN(f.own) || own.length < CHECK_FEWEST || s < (0.8 * CHECK_MS) / 1000) return false;
  const { m } = leg([a.lon, a.lat], [f.lon, f.lat]);
  return m > Math.max(CHECK_M, 1.5 * a.accuracy, 1.5 * f.accuracy) && own.reduce((x, y) => x + y) / own.length < (0.5 * m) / s;
}

export const speedCell = (ms: number | null): Cell => [ms === null ? "–" : (ms / MS_PER_KN).toFixed(1), "kn"];

export const courseCell = (deg: number | null): Cell => [deg === null ? "–" : `${String(Math.round(deg) % 360).padStart(3, "0")}°`, "COG T"];

/** The chart's depth, at MLLW: never to be taken for a sounder's. */
export function depthCell(elevM: number): Cell {
  const ft = Math.round(-elevM * FT_PER_M * 10) / 10;
  if (ft < 0) return [(-ft).toFixed(1), "ft, dries"];
  return [ft < 10 ? ft.toFixed(1) : String(Math.round(ft)), "ft charted"];
}

/** Seconds only for the first minute, to show that it runs. */
export function elapsedCell(ms: number): Cell {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return [String(s), "s"];
  const min = Math.floor(s / 60);
  return min < 60 ? [String(min), "min"] : [`${Math.floor(min / 60)}:${String(min % 60).padStart(2, "0")}`, "h"];
}
