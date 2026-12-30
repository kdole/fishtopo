import { describe, expect, it } from "vitest";
import { courseCell, depthCell, elapsedCell, nextHeading, speedCell } from "./motion";

const KN = 1852 / 3600;

describe("the course shown", () => {
  it("starts at 1 kn and lasts down to 0.7", () => {
    expect(nextHeading(null, { speed: 0.9 * KN, course: 90, t: 0 })).toBeNull();
    const on = nextHeading(null, { speed: 1.1 * KN, course: 90, t: 0 });
    expect(on?.course).toBe(90);
    expect(nextHeading(on, { speed: 0.8 * KN, course: 90, t: 1000 })?.course).toBe(90);
    expect(nextHeading(on, { speed: 0.6 * KN, course: 90, t: 1000 })).toBeNull();
    expect(nextHeading(on, { speed: 2, course: null, t: 1000 })).toBeNull();
  });
  it("turns gradually, the short way through north", () => {
    let h = nextHeading(null, { speed: 2, course: 350, t: 0 })!;
    h = nextHeading(h, { speed: 2, course: 10, t: 1000 })!;
    expect(h.course).toBeGreaterThan(354);
    expect(h.course).toBeLessThan(358);
    for (let t = 2000; t <= 20_000; t += 1000) h = nextHeading(h, { speed: 2, course: 10, t })!;
    expect(h.course).toBeCloseTo(10, 0);
  });
  it("follows the phone's own course closely: past a corner in 3 s", () => {
    let h = nextHeading(null, { speed: 2, course: 0, t: 0, own: { course: 0 } })!;
    for (let t = 1000; t <= 3000; t += 1000) h = nextHeading(h, { speed: 2, course: 90, t, own: { course: 90 } })!;
    expect(h.course).toBeGreaterThan(80);
  });
});

it("the numbers and their labels", () => {
  expect(speedCell(3.2 * KN)).toEqual(["3.2", "kn"]);
  expect(speedCell(null)).toEqual(["–", "kn"]);
  expect(courseCell(7.4)).toEqual(["007°", "COG T"]);
  expect(courseCell(359.8)).toEqual(["000°", "COG T"]);
  expect(depthCell(-12.8)).toEqual(["42", "ft charted"]);
  expect(depthCell(-1)).toEqual(["3.3", "ft charted"]);
  expect(depthCell(0.4)).toEqual(["1.3", "ft, dries"]);
});

it("the time ticks only for a minute", () => {
  expect(elapsedCell(0)).toEqual(["0", "s"]);
  expect(elapsedCell(59_999)).toEqual(["59", "s"]);
  expect(elapsedCell(60_000)).toEqual(["1", "min"]);
  expect(elapsedCell(3_599_000)).toEqual(["59", "min"]);
  expect(elapsedCell(6_120_000)).toEqual(["1:42", "h"]);
});
