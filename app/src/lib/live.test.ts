import { describe, expect, it } from "vitest";
import { cleanName, deriveKeys, formatAge, formatSpeed, initials, linkUrl, motion, newLink, newMember, parseLink, type Position, readPosition, roughness, seal, speedAndCourse, steadyCourse, unseal } from "./live";

const NOW = Date.UTC(2026, 11, 23, 18, 0, 30);
const pos = (id: string): Position => ({ id, name: "Ann", lat: 37.6, lon: -122.5, t: NOW, speed: 2, course: 45, accuracy: 5 });

describe("live links", () => {
  it("come back from the address as they were", () => {
    const l = newLink(8, NOW);
    expect(l.until).toBe(Date.UTC(2026, 11, 24, 2, 1));
    expect(parseLink(new URL(linkUrl("https://fishtopo.com/", l)).hash)).toEqual(l);
  });
  it("are refused when cut short or something else", () => {
    const hash = new URL(linkUrl("https://fishtopo.com/", newLink(8, NOW))).hash;
    for (const h of [hash.slice(0, 20), hash.slice(0, -3), "", "#map=12/37/-122", `${hash}<b>`]) expect(parseLink(h)).toBeNull();
  });
});

describe("sealing", () => {
  it("is readable with the same link only", async () => {
    const l = newLink(2, NOW);
    const { id } = await newMember();
    const [a, again, other, longer] = await Promise.all([l, { ...l }, newLink(2, NOW), { ...l, until: l.until + 60_000 }].map(deriveKeys));
    const text = await seal(a!.key, pos(id));
    expect(text).toMatch(/^[\w-]{100,800}$/); // what the server lets through
    expect(again!.group).toBe(a!.group);
    expect(await unseal(again!.key, text, id)).toEqual(pos(id));
    for (const k of [other!, longer!]) {
      expect(k.group).not.toBe(a!.group);
      expect(await unseal(k.key, text, id)).toBeNull();
    }
  });
  it("holds a member to their own id, and notices changes", async () => {
    const { key } = await deriveKeys(newLink(2, NOW));
    const { id } = await newMember();
    const text = await seal(key, pos(id));
    expect(await unseal(key, text, (await newMember()).id)).toBeNull();
    expect(await unseal(key, (text[0] === "A" ? "B" : "A") + text.slice(1), id)).toBeNull();
    expect(await unseal(key, "nonsense", id)).toBeNull();
  });
  it("fits the server's limit with the longest name", async () => {
    const { key } = await deriveKeys(newLink(2, NOW));
    expect((await seal(key, { ...pos((await newMember()).id), name: "👩‍👩‍👧‍👦".repeat(4).slice(0, 48) })).length).toBeLessThan(800);
  });
});

it("drops positions that make no sense", () => {
  for (const bad of [null, 3, {}, { ...pos("a"), lat: 95 }, { ...pos("a"), lon: "1" }, { ...pos("a"), name: " \u202e " }, { ...pos("a"), t: NaN }]) {
    expect(readPosition(bad)).toBeNull();
  }
  expect(readPosition({ ...pos("a"), speed: -1, course: "x" })).toMatchObject({ speed: null, course: null });
});

it("says how good a position is only when it's rough", () => {
  const { accuracy: _, ...old } = pos("a"); // from a page opened before accuracy was sent
  expect(readPosition(old)).toMatchObject({ accuracy: null });
  expect([null, 5, 100].map((accuracy) => roughness({ accuracy }))).toEqual(["", "", ""]);
  expect([200, 5000].map((accuracy) => roughness({ accuracy }))).toEqual(["± 219 yd", "± 2.70 nm"]);
});

it("names and initials", () => {
  expect(cleanName("  Ann \n\u202e  Lee ")).toBe("Ann Lee");
  expect(cleanName("x".repeat(99))).toHaveLength(24);
  expect(["Krishna Dole", "bob", "J", "🐟 fan", "ann van lee"].map(initials)).toEqual(["KD", "Bo", "J", "🐟F", "AL"]);
});

it("speed and course from two fixes", () => {
  const a = { lat: 37.6, lon: -122.5, t: 0, accuracy: 5 };
  const m = motion(a, { ...a, lat: 37.601, t: 60_000 })!; // 111 m north in a minute
  expect(formatSpeed(m.speed)).toBe("3.6 kn");
  expect(m.course).toBeCloseTo(0);
  expect(motion(a, { ...a, lat: 37.60002, t: 60_000 })).toBeNull(); // 2 m: GPS error
  expect(motion(a, { ...a, lat: 37.601, t: 1000 })).toBeNull();
  expect(steadyCourse({ speed: 0.1, course: 90 })).toBeNull();
  expect(steadyCourse({ speed: 0.5, course: 90 })).toBeNull(); // just under 1 kn
  expect(steadyCourse({ speed: 1, course: 90 })).toBe(90);
});

it("fills in what the device leaves out", () => {
  // North for 10 s, then east for 10 s, 20 m each
  const at = (north: number, east: number, t: number) => ({ lat: 37.6 + north / 111_195, lon: -122.5 + east / 88_100, t, accuracy: 5 });
  const earlier = [at(0, 0, 0), at(20, 0, 10_000)];
  const now = at(20, 20, 20_000);
  expect(speedAndCourse({ speed: 2, heading: 77 }, earlier, now)).toEqual({ speed: 2, course: 77 });
  for (const heading of [null, NaN]) {
    const m = speedAndCourse({ speed: 2, heading }, earlier, now);
    expect(m.speed).toBe(2);
    expect(m.course).toBeCloseTo(90, 0); // the last stretch, not the way from the start
  }
  expect(speedAndCourse({ speed: null, heading: null }, earlier, now).speed).toBeCloseTo(1.41, 1);
  expect(speedAndCourse({ speed: null, heading: null }, [], now)).toEqual({ speed: null, course: null });
});

it("ages", () => {
  expect([0, 59_999, 60_000, 3_599_000, 7_300_000].map(formatAge)).toEqual(["now", "now", "1 min ago", "59 min ago", "2 h ago"]);
});
