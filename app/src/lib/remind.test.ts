import { describe, expect, it } from "vitest";
import { type Ground, TripWatch } from "./remind";

/** Parts of a trip, a look every 5 s; what is asked, and at which second. */
type Part = [seconds: number, ground: Ground, speed: number | null, recording?: boolean];
const asks = (parts: Part[], w = new TripWatch()) => {
  const out: string[] = [];
  let t = 1000;
  for (const [s, ground, speed, recording = false] of parts) {
    for (let i = 0; i < s; i += 5, t += 5) {
      const a = w.next({ t: t * 1000, speed, ground, recording });
      if (a) out.push(`${a} ${t - 1000}`);
    }
  }
  return out;
};

describe("asking to record", () => {
  it("once, a minute after setting off", () => expect(asks([[300, "land", 1.2], [120, "water", 0], [3600, "water", 1.5]])).toEqual(["start 480"]));
  it("not at anchor, on land, on a bridge, or where the ground isn't known", () => {
    expect(asks([[900, "water", 0.2]])).toEqual([]);
    expect(asks([[900, "land", 1.4]])).toEqual([]);
    expect(asks([[400, "water", 25]])).toEqual([]);
    expect(asks([[900, null, 2]])).toEqual([]);
  });
  it("not after a recording was stopped out there, but on the next trip", () => {
    expect(asks([[600, "water", 2, true], [600, "water", 2]])).toEqual([]);
    expect(asks([[600, "water", 2, true], [600, "land", 1], [120, "water", 2]])).toEqual(["start 1260"]);
  });
  it("remembers when the user set off, also while fishing after the question", () => {
    const w = new TripWatch();
    asks([[100, "water", 0], [120, "water", 2], [300, "water", 0]], w);
    expect(w.setOff).toBe(1_100_000);
  });
});

describe("asking to stop", () => {
  it("after three minutes on land, once", () => expect(asks([[600, "water", 2, true], [1800, "land", 0, true]])).toEqual(["stop 780"]));
  it("sooner when driving", () => expect(asks([[600, "water", 2, true], [60, "land", 0, true], [600, "land", 12, true]])).toEqual(["stop 680"]));
  it("again after a landing in between", () =>
    expect(asks([[600, "water", 2, true], [600, "land", 0, true], [600, "water", 2, true], [600, "land", 0, true]])).toEqual(["stop 780", "stop 1980"]));
  it("not on a walk, or for a short landing", () => {
    expect(asks([[3600, "land", 1.4, true]])).toEqual([]);
    expect(asks([[600, "water", 2, true], [120, "land", 0, true], [600, "water", 2, true]])).toEqual([]);
  });
  it("soon, if the phone was locked while landing", () => {
    const w = new TripWatch();
    asks([[600, "water", 2, true]], w);
    const at = (s: number) => w.next({ t: 4_000_000 + s * 1000, speed: 0, ground: "land", recording: true });
    expect([at(0), at(10), at(20)]).toEqual([null, null, "stop"]);
  });
});
