import { describe, expect, it } from "vitest";
import { breakText, isOld, newestRun, paintTemp, type Run, runTime, tempRange, tempText, toF, turbo, when } from "./satellite";
import type { ValueGrid } from "./valuegrid";

const run: Run = { t: "2026-12-30T18Z", prefix: "runs/a/", layers: { mur_bg: { status: "ok", data_date: "2026-12-29" } } };
const now = Date.parse("2026-12-30T18:40Z"); // 10:40 AM in California
const grid = (values: number[], codes?: Record<string, string>): ValueGrid => ({
  header: { width: 2, height: 1, dtype: "int16", byte_order: "little", bbox: [-124, 37, -122, 38], nodata: -32768, scale: 1, offset: 0, transform: null, layer: "x", codes },
  values: new Float32Array(values),
});

describe("the newest run", () => {
  it("is the first of the list", () => {
    expect(newestRun({ schema: 1, runs: [run] })).toBe(run);
    expect(runTime(run)).toBe(Date.parse("2026-12-30T18:00Z"));
  });
  it("is refused in another format, or without a run", () => {
    for (const m of [null, {}, { schema: 2, runs: [run] }, { schema: 1, runs: [] }, { schema: 1, runs: [{ t: "soon", layers: {} }] }]) expect(() => newestRun(m)).toThrow();
  });
  it("is old after 12 hours without another", () => {
    expect(isOld(run, now)).toBe(false);
    expect(isOld(run, now + 12 * 3_600_000)).toBe(true);
  });
});

describe("colours", () => {
  it("span the run's temperatures, out to half degrees", () => {
    expect(tempRange({ status: "ok", range: [12.742, 18.326] })).toEqual([54.5, 65]);
    expect(tempRange({ status: "ok", range: [15, 15] })).toEqual([59, 59.5]);
    expect(tempRange(undefined)).toEqual([48, 70]);
  });
  it("go from blue to red", () => {
    const [cold, warm] = [turbo(0.1), turbo(1)];
    expect(cold[2]).toBeGreaterThan(cold[0]);
    expect(warm[0]).toBeGreaterThan(100);
    expect(warm[2]).toBeLessThan(40);
  });
  it("leave cells without data clear, and pale those that are filled", () => {
    const range: [number, number] = [toF(10), toF(20)];
    expect([...paintTemp(grid([NaN, 20]), null, range)]).toEqual([0, 0, 0, 0, ...turbo(1), 255]);
    const filled = paintTemp(grid([NaN, NaN]), grid([20, 20]), range);
    expect(filled[3]).toBe(255);
    expect(filled[4]).toBeGreaterThan(turbo(1)[0]); // paler than the reading's colour
    expect(filled[0]).not.toBe(filled[4]); // on a stripe, and beside it
  });
});

describe("words", () => {
  it("say when, in Pacific time", () => {
    expect(when(Date.parse("2026-12-30T15:00Z"), now)).toBe("7 AM today");
    expect(when(Date.parse("2026-12-30T07:00Z"), now)).toBe("Tue 11 PM");
    expect(when(Date.parse("2026-12-20T20:00Z"), now)).toBe("Dec 20, 12 PM");
  });
  it("give a reading with its time and satellite", () => {
    const g = { temp: grid([15, NaN]), age: grid([3, NaN]), sensor: grid([2, NaN], { "2": "n20" }), fill: grid([16, 16]) };
    expect(tempText(run, g, -123.5, 37.5, now)).toBe("Water 59.0 °F, seen 7 AM today by NOAA-20");
    expect(tempText(run, { ...g, age: null, sensor: null }, -123.5, 37.5, now)).toBe("Water 59.0 °F");
  });
  it("don't pass an estimate off as a reading", () => {
    const g = { temp: grid([15, NaN]), age: null, sensor: null, fill: grid([16, 16]) };
    expect(tempText(run, g, -122.5, 37.5, now)).toBe("Water about 61 °F: clouds for 3 days, smoothed estimate for Dec 29");
    expect(tempText(run, { ...g, fill: null }, -122.5, 37.5, now)).toBeNull();
    expect(tempText(run, g, -121, 37.5, now)).toBeNull();
  });
  it("describe a break", () => {
    expect(breakText({ dt_c: -2.5, grad_c_km: 0.24 })).toBe("Temperature break: 4.5 °F, 0.8 °F per nm");
    expect(breakText({})).toBe("Temperature break");
  });
});
