import { describe, expect, it } from "vitest";
import type { Point, Segment } from "./library";
import { cut, nearestTo, onWater } from "./trim";

/** A point every 20 s; `lon` stands for where it is: below 0 water, from 0 land, from 1 not known. */
const path = (...parts: [minutes: number, from: number, to: number][]): Segment => {
  const out: Point[] = [];
  for (const [min, from, to] of parts) {
    const n = min * 3;
    for (let i = 0; i < n; i++) out.push({ t: out.length * 20_000, lat: 37, lon: from + ((to - from) * i) / n, accuracy: 5, speed: NaN, course: NaN });
  }
  return out;
};
const ground = async (p: Point) => (p.lon >= 1 ? null : p.lon >= 0 ? ("land" as const) : ("water" as const));
const minutes = (s: Segment, span: [number, number] | null) => span && span.map((i) => Math.round(s[i]!.t / 60_000));

describe("cutting", () => {
  const p = path([4, -0.1, -0.09]);
  const segments = [p.slice(0, 4), p.slice(4, 8), p.slice(8)];
  it("keeps the gaps, and drops what is empty", () => {
    expect(cut(segments, [0, 11])).toEqual(segments);
    expect(cut(segments, [2, 5])).toEqual([p.slice(2, 4), p.slice(4, 6)]);
    expect(cut(segments, [5, 6])).toEqual([p.slice(5, 7)]);
  });
  it("finds the point nearest to a time", () => {
    expect([-5, 9_000, 11_000, 20_000, 1e9].map((t) => nearestTo(p.map((x) => x.t), t))).toEqual([0, 0, 1, 1, 11]);
  });
});

describe("the time on the water", () => {
  it("ends at the landing and starts at the launch", async () => {
    const s = path([10, 0.01, 0.001], [30, -0.001, -0.02], [30, -0.02, -0.001], [30, 0.001, 0.2]);
    expect(minutes(s, await onWater(s, ground))).toEqual([10, 70]);
  });
  it("leaves an end that is on the water, or on land for a moment", async () => {
    const s = path([60, -0.02, -0.001], [30, 0.001, 0.2]);
    expect(minutes(s, await onWater(s, ground))).toEqual([0, 60]);
    const short = path([60, -0.02, -0.001], [1, 0.0001, 0.0002]);
    expect(await onWater(short, ground)).toBeNull();
  });
  it("isn't fooled by a creek or a bridge on the way home", async () => {
    const creek = path([60, -0.02, -0.001], [10, 0.001, 0.05], [0.67, -0.001, -0.001], [10, 0.05, 0.1]);
    expect(minutes(creek, await onWater(creek, ground))).toEqual([0, 60]);
    const bridge = path([60, -0.02, -0.001], [10, 0.001, 0.05], [5, -0.2, -0.13], [10, 0.05, 0.1]); // 20 m/s
    expect(minutes(bridge, await onWater(bridge, ground))).toEqual([0, 60]);
  });
  it("cuts nothing where the ground isn't known, on land only, without times, or once stopped", async () => {
    const off = path([60, -0.02, -0.001], [30, 1, 1.2]);
    expect(await onWater(off, ground)).toBeNull();
    expect(await onWater(path([60, 0.1, 0.2]), ground)).toBeNull();
    const s = path([60, -0.02, -0.001], [30, 0.001, 0.2]);
    expect(await onWater(s.map((p) => ({ ...p, t: NaN })), ground)).toBeNull();
    expect(await onWater(s, ground, () => true)).toBeNull();
  });
});
