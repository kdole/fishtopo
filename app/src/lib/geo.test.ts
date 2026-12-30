import { describe, expect, it } from "vitest";
import { along, formatCourse, formatDistance, leg, inRing } from "./geo";

describe("rhumb-line legs", () => {
  it("a minute of latitude is a nautical mile, due north and south", () => {
    const n = leg([-122.5, 37.5], [-122.5, 37.5 + 1 / 60]);
    expect(n.m / 1852).toBeCloseTo(1, 2);
    expect(n.course).toBeCloseTo(0, 6);
    expect(leg([-122.5, 37.6], [-122.5, 37.5]).course).toBeCloseTo(180, 6);
  });
  it("east and west shrink with the cosine of latitude", () => {
    const w = leg([-122.5, 37.5], [-122.6, 37.5]);
    expect(w.course).toBeCloseTo(270, 6);
    expect(w.m).toBeCloseTo(((0.1 * Math.PI) / 180) * Math.cos((37.5 * Math.PI) / 180) * 6_371_008.8, 3);
  });
  it("crosses the date line the short way", () => {
    const e = leg([179.9, 0], [-179.9, 0]);
    expect(e.course).toBeCloseTo(90, 6);
    expect(e.m / 1852).toBeCloseTo(12, 1);
  });
  it("a point to itself is zero", () => expect(leg([-122, 37], [-122, 37]).m).toBe(0));
});

describe("formats", () => {
  it("yards, then miles", () => {
    expect(formatDistance(100)).toBe("109 yd");
    expect(formatDistance(1852)).toBe("1.00 nm");
    expect(formatDistance(9.996 * 1852)).toBe("10.0 nm");
  });
  it("three-digit true courses, 360 as 000", () => {
    expect(formatCourse(44.6)).toBe("045°\u00a0T");
    expect(formatCourse(359.7)).toBe("000°\u00a0T");
  });
});

describe("inRing", () => {
  it("tells inside from outside, also in a notch, whether or not the ring is closed", () => {
    const ring: [number, number][] = [[0, 0], [0, 4], [2, 1], [4, 4], [4, 0]];
    for (const r of [ring, [...ring, ring[0]!]]) {
      expect(inRing([1, 1], r)).toBe(true);
      expect(inRing([2, 3], r)).toBe(false);
      expect(inRing([5, 1], r)).toBe(false);
    }
  });
});

describe("the end of a leg", () => {
  it("is where the leg back measures the same", () => {
    for (const course of [0, 37, 90, 180, 270, 341]) {
      for (const m of [50, 1852, 55_560]) {
        const l = leg([-122.5, 37.6], along([-122.5, 37.6], course, m));
        expect(l.m / m).toBeCloseTo(1, 6);
        expect(Math.abs(((l.course - course + 540) % 360) - 180)).toBeLessThan(1e-4);
      }
    }
  });
});
