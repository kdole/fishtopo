/** Cutting the start and the end off a track (ADR-103): the drive home with the recording left on. */
import { LAND_M } from "./depths";
import { leg } from "./geo";
import type { Point, Segment } from "./library";

/** First and last point kept, counted through all segments. */
export type Span = [from: number, to: number];

/** The segments with only those points; a gap stays where it was. */
export function cut(segments: Segment[], [from, to]: Span): Segment[] {
  let n = 0;
  return segments
    .map((s) => {
      const first = n;
      n += s.length;
      return s.slice(Math.max(0, from - first), Math.max(0, to + 1 - first));
    })
    .filter((s) => s.length);
}

/** Whether every point has a time, none before the one it follows. */
export const inOrder = (points: Point[]) => points.every((p, i) => Number.isFinite(p.t) && (!i || p.t >= points[i - 1]!.t));

/** The place in a sorted list of what is nearest to `v`. */
export function nearestTo(list: number[], v: number): number {
  let [lo, hi] = [0, list.length - 1];
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (list[mid]! < v) lo = mid + 1;
    else hi = mid;
  }
  return lo > 0 && v - list[lo - 1]! <= list[lo]! - v ? lo - 1 : lo;
}

const EVERY_MS = 15_000; // how often to look
const AFLOAT_MS = 60_000; // this long on water in a row; less is a creek the road crosses
const BRIDGE_MS = 18; // m/s, 35 kn: faster over water is a car on a bridge
const WORTH_MS = 120_000; // less on land isn't worth a suggestion
const MOST = 2000; // looks from each end

/** The part on the water: from the last point on land before it to the first one after it. An end is only cut if
 * there is land right beside the water there: where the data ends, nobody knows. Null if there is nothing to cut.
 * `elevation`: metres, positive up; null where unknown. */
export async function onWater(points: Point[], elevation: (p: Point) => Promise<number | null>, stopped = () => false): Promise<Span | null> {
  const last = points.length - 1;
  if (last < 2 || !inOrder(points)) return null;

  /** The first point on land past the water, coming from one end; that end itself if it isn't on land. Null: no water. */
  const shore = async (end: number, step: 1 | -1): Promise<number | null> => {
    let outer: { i: number; land: boolean } | null = null; // the look before this run of water
    let run: number | null = null; // where it starts
    let before: number | null = null;
    let looks = 0;
    for (let i = end; i >= 0 && i <= last; i += step) {
      const p = points[i]!;
      if (before !== null && i !== last - end && Math.abs(p.t - points[before]!.t) < EVERY_MS) continue;
      if (stopped() || ++looks > MOST) return null;
      const elev = await elevation(p);
      const q = before === null ? null : points[before]!;
      const speed = q && p.t !== q.t ? leg([q.lon, q.lat], [p.lon, p.lat]).m / (Math.abs(p.t - q.t) / 1000) : 0;
      if (elev !== null && elev < LAND_M && speed < BRIDGE_MS) {
        run ??= i;
        if (Math.abs(p.t - points[run]!.t) >= AFLOAT_MS) return outer?.land ? outer.i : end;
      } else {
        run = null;
        outer = { i, land: elev !== null && elev >= LAND_M };
      }
      before = i;
    }
    return null;
  };

  const to = await shore(last, -1);
  const from = to === null ? null : await shore(0, 1);
  if (from === null || to === null || to - from < 1) return null;
  const span: Span = [points[from]!.t - points[0]!.t >= WORTH_MS ? from : 0, points[last]!.t - points[to]!.t >= WORTH_MS ? to : last];
  return span[0] === 0 && span[1] === last ? null : span;
}
