import { describe, expect, it } from "vitest";
import { Settler } from "./settle";

const M = 1 / 111_195;
/** `n`, `e`: metres north and east. */
const fix = (s: number, n: number, e = 0, accuracy = 5) => ({ t: s * 1000, lat: 37.5 + n * M, lon: -122.5 + (e * M) / Math.cos((37.5 * Math.PI) / 180), accuracy });
const WALK = 1.4;
const walked = (own = WALK) => {
  const g = new Settler();
  for (let s = 0; s < 30; s++) g.settling(fix(s, s * WALK), own, WALK);
  g.wake();
  return g;
};

describe("positions left out", () => {
  it("at the start, until one is good or 20 s are over", () => {
    expect(new Settler().settling(fix(0, 0), NaN, NaN)).toBe(false);
    const g = new Settler();
    expect([0, 5, 19, 20, 21].map((s) => g.settling(fix(s, 0, 0, 40), NaN, NaN))).toEqual([true, true, true, false, false]);
  });
  it("after a lock, while it zig-zags, even if it claims to be good", () => {
    const g = walked();
    const off = [25, -20, 22, -15, 12, -8, 0, 0, 0, 0, 0];
    const out = off.map((e, i) => g.settling(fix(60 + i, (60 + i) * WALK, e), WALK, WALK));
    expect(out).toEqual([true, true, true, true, true, true, true, true, true, false, false]);
  });
  it("after a lock, a few seconds of a straight path", () => {
    const g = walked();
    const out = Array.from({ length: 7 }, (_, i) => g.settling(fix(60 + i, (60 + i) * WALK), WALK, WALK));
    expect(out).toEqual([true, true, true, true, false, false, false]);
  });
  it("after a lock, not for ever: rough ones are taken after 20 s", () => {
    const g = walked();
    const out = Array.from({ length: 25 }, (_, i) => g.settling(fix(60 + i, 0, i % 2 ? 30 : 0, 60), WALK, WALK));
    expect(out.indexOf(false)).toBe(20);
    expect(out.slice(20)).not.toContain(true);
  });
  it("a rough one after a good one, without a lock", () => {
    const g = new Settler();
    const out = [4, 20, 18, 5, 5, 5, 5].map((a, i) => g.settling(fix(i, i * WALK, a > 12 ? 13 : 0, a), WALK, WALK));
    expect(out).toEqual([false, true, true, true, true, true, false]);
  });
  it("as an iPhone gave them after 30 s of lock on a straight walk", () => {
    const g = walked();
    // seconds, metres north and east, accuracy, the phone's speed; then on along the line
    const real: [number, number, number, number, number][] = [
      [0, 0, 0, 42.8, NaN], [1.4, 8, -12, 50.3, NaN], [2.4, 11.5, -28.8, 41.6, 0], [4.4, -2.7, -20.1, 40.1, 0],
      [10.4, 5, -36.4, 30.2, 0], [11.4, 5.9, -52.2, 24.7, 0], [12.4, 11.5, -42, 3.9, 1.02],
      [13.4, 12.3, -42.8, 3.5, 1.1], [14.4, 13.1, -43.6, 3, 1.2], [15.4, 13.9, -44.4, 2.5, 1.3],
    ];
    const kept = real.filter(([s, n, e, a, v]) => !g.settling(fix(60 + s, n, e, a), v, v));
    expect(kept.length).toBeGreaterThan(0);
    expect(kept.every(([s]) => s >= 12.4)).toBe(true);
  });
  it("a fast boat isn't a jump, nor is one that sped up meanwhile", () => {
    const g = walked();
    const out = Array.from({ length: 6 }, (_, i) => g.settling(fix(60 + i, 500 + i * 12), 12, 12));
    expect(out.indexOf(false)).toBe(4);
  });
});
