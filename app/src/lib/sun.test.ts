import { describe, expect, it } from "vitest";
import { addDays, formatSpan, formatTime, mapDate, sunTimes, windyUrl } from "./sun";

// US Naval Observatory, aa.usno.navy.mil/api/rstt/oneday at 37.6, -122.515, in PST (UTC-8) all year
const USNO: Record<string, [string, string, string, string]> = {
  "2026-12-19": ["06:51", "07:20", "16:54", "17:24"],
  "2026-06-21": ["04:18", "04:49", "19:35", "20:06"],
  "2026-03-20": ["05:47", "06:13", "18:22", "18:48"],
};

describe("sun times", () => {
  it.each(Object.entries(USNO))("match the Naval Observatory on %s", (date, want) => {
    const s = sunTimes(date, 37.6, -122.515);
    const got = [s.firstLight, s.sunrise, s.sunset, s.lastLight];
    want.forEach((hhmm, i) => {
      const t = Date.parse(`${date}T${hhmm}:00-08:00`);
      expect(Math.abs(got[i]!.getTime() - t)).toBeLessThanOrEqual(60_000);
    });
  });
  it("has none in the polar night", () => expect(sunTimes("2026-12-19", 80, 0).sunrise).toBeNull());
  it("prints Pacific time with daylight saving", () => {
    expect(formatTime(new Date("2026-12-19T15:20:20Z"))).toBe("7:20 AM PST");
    expect(formatTime(new Date("2026-06-21T12:49:00Z"))).toBe("5:49 AM PDT");
  });
  it("takes the date at the map, not in UTC", () => {
    expect(mapDate(new Date("2026-12-20T05:00:00Z"))).toBe("2026-12-19");
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
  });
  it("links to windy.com", () =>
    expect(windyUrl(37.6, -122.515)).toBe("https://www.windy.com/37.600/-122.515/waves?37.600,-122.515,10"));
});

describe("spans of time", () => {
  const span = (a: string, b: string) => formatSpan(new Date(a), new Date(b)).replace(/\u202f/g, " ");
  it("have the date only if it changes at the map", () => {
    expect(span("2026-12-20T15:00:00Z", "2026-12-21T01:10:00Z")).toBe("7:00 AM PST to 5:10 PM PST");
    expect(span("2026-12-20T15:00:00Z", "2026-12-21T09:10:00Z")).toMatch(/^Dec 20, 2026.* to Dec 21, 2026.*1:10 AM$/);
  });
});
