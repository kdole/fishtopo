import { describe, expect, it } from "vitest";
import { cleanName, deriveKeys, formatAge, formatSpeed, initials, linkUrl, motion, newLink, newMember, parseLink, type Position, readPosition, seal, steadyCourse, unseal } from "./live";

const NOW = Date.UTC(2026, 11, 23, 18, 0, 30);
const pos = (id: string): Position => ({ id, name: "Ann", lat: 37.6, lon: -122.5, t: NOW, speed: 2, course: 45 });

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
    const id = newMember();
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
    const id = newMember();
    const text = await seal(key, pos(id));
    expect(await unseal(key, text, newMember())).toBeNull();
    expect(await unseal(key, (text[0] === "A" ? "B" : "A") + text.slice(1), id)).toBeNull();
    expect(await unseal(key, "nonsense", id)).toBeNull();
  });
  it("fits the server's limit with the longest name", async () => {
    const { key } = await deriveKeys(newLink(2, NOW));
    expect((await seal(key, { ...pos(newMember()), name: "👩‍👩‍👧‍👦".repeat(4).slice(0, 48) })).length).toBeLessThan(800);
  });
});

it("drops positions that make no sense", () => {
  for (const bad of [null, 3, {}, { ...pos("a"), lat: 95 }, { ...pos("a"), lon: "1" }, { ...pos("a"), name: " \u202e " }, { ...pos("a"), t: NaN }]) {
    expect(readPosition(bad)).toBeNull();
  }
  expect(readPosition({ ...pos("a"), speed: -1, course: "x" })).toMatchObject({ speed: null, course: null });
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
  expect(steadyCourse({ speed: 1, course: 90 })).toBe(90);
});

it("ages", () => {
  expect([0, 59_999, 60_000, 3_599_000, 7_300_000].map(formatAge)).toEqual(["now", "now", "1 min ago", "59 min ago", "2 h ago"]);
});
