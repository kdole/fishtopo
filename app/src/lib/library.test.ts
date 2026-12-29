import { describe, expect, it } from "vitest";
import {
  asFolder, asTrack, averageSpeed, colorOf, type Folder, formatClock, formatDuration, type Found, gapsIn, isShown, isToday, type Item, type Library, matches, measureTrack, type NewTrack, nextLook, ownColors, trackName, type Segment, sortItems, thin, thinned, toAdd, type Track,
} from "./library";
import type { Mark } from "./marks";

const T = "2026-12-19T20:00:00.000Z";
const mark = (over: Partial<Mark> = {}): Mark => ({ id: "m", name: "Reef", type: "fish", note: "", lat: 37.6, lon: -122.5, created: T, changed: T, ...over });
const folder = (over: Partial<Folder> = {}): Folder => ({ id: "f", name: "Pedro", created: T, changed: T, ...over });
const seg = (...at: [number, number, number][]): Segment => at.map(([t, lat, lon]) => ({ t, lat, lon, accuracy: NaN, speed: NaN, course: NaN }));
const track = (segments: Segment[], over: Partial<Track> = {}): NewTrack => ({
  segments,
  track: { id: "t", name: "Drift", note: "", created: T, changed: T, ...measureTrack(segments), ...over },
});
const lib = (over: Partial<Library> = {}): Library => ({ marks: [], tracks: [], folders: [], ...over });
const found = (over: Partial<Found> = {}): Found => ({ own: false, routes: 0, ids: new Set(), marks: [], tracks: [], folders: [], ...over });
let n = 0;
const add = (have: Library, f: Found) => toAdd(have, f, "Trip", new Date(T), () => `new${++n}`);

describe("tracks", () => {
  it("are measured without the gaps between segments", () => {
    const m = measureTrack([seg([1000, 37.5, -122.5], [2000, 37.51, -122.5]), seg([9000, 38, -122.6], [NaN, 38.01, -122.6])]);
    expect(m.distance / 1852).toBeCloseTo(1.2, 1);
    expect(m).toMatchObject({ start: 1000, end: 9000, count: 4, bbox: [-122.6, 37.5, -122.5, 38.01] });
  });
  it("have no start or end without times", () => expect(measureTrack([seg([NaN, 37, -122], [NaN, 38, -122])])).toMatchObject({ start: null, end: null }));
  it("are stored with the points their line needs", () => {
    const m = 1 / 111_195;
    // 200 s north, then 200 s east, 1.5 m a second with a wobble of 1 m
    const line = Array.from({ length: 400 }, (_, i): [number, number, number] => {
      const [n, e] = [Math.min(i, 200) * 1.5 + Math.sin(i), Math.max(0, i - 200) * 1.5 + Math.cos(i * 1.3)];
      return [i * 1000, 37.5 + n * m, -122.5 + (e * m) / Math.cos((37.5 * Math.PI) / 180)];
    });
    const all = seg(...line);
    const few = thin(all);
    expect(few.length).toBeLessThan(25);
    expect([few[0], few.at(-1)]).toEqual([all[0], all.at(-1)]);
    expect(Math.max(...few.slice(1).map((p, i) => p.t - few[i]!.t))).toBeLessThanOrEqual(30_000);
    const corner = Math.min(...few.map((p) => Math.abs(p.t - 200_000)));
    expect(corner).toBeLessThan(4000);
    expect(thin(all.slice(0, 2))).toEqual(all.slice(0, 2));
    const { track: before } = track([all, [], all]);
    const { track: after, segments } = thinned(before, [all, [], all]);
    expect(after).toMatchObject({ distance: before.distance, maxSpeed: before.maxSpeed, start: 0, end: 399_000, count: segments.flat().length });
  });
  it("have a guess across short gaps only", () => {
    const min = 60_000;
    const [a, b] = [seg([0, 37.5, -122.5], [min, 37.501, -122.5]), (t: number, lat: number) => seg([t, lat, -122.5], [t + min, lat, -122.5])];
    expect(gapsIn([a, b(6 * min, 37.505)]).map((g) => g.map((p) => p.lat))).toEqual([[37.501, 37.505]]);
    expect(gapsIn([a, b(17 * min, 37.505)])).toEqual([]); // too long
    expect(gapsIn([a, b(6 * min, 37.52)])).toEqual([]); // too far
    expect(gapsIn([a, b(NaN, 37.505)])).toEqual([]);
    expect(gapsIn([a, [], a])).toEqual([]);
  });
  /** One point a second for `n` s, `step` metres north each, with the noise of a GPS. */
  const run = (n: number, step: number, speed = NaN): Segment =>
    Array.from({ length: n }, (_, i) => ({ t: i * 1000, lat: 37.5 + (i * step + 2 * Math.sin(i * 1.7)) / 111_195, lon: -122.5, accuracy: 5, speed, course: NaN }));
  it("don't grow at anchor", () => expect(measureTrack([run(3600, 0)])).toMatchObject({ distance: 0, moving: 0 }));
  it("have distance, moving time and speeds, also at a slow drift", () => {
    for (const step of [0.5, 3]) {
      const m = measureTrack([run(1000, step)]);
      expect(Math.abs(m.distance / (999 * step) - 1)).toBeLessThan(0.05);
      expect(m.moving! / 1000).toBeGreaterThan(900);
      expect(Math.abs(averageSpeed(m)! / step - 1)).toBeLessThan(0.05);
    }
  });
  it("take the device's speeds for the maximum, without single jumps", () => {
    const s = run(10, 3, 3);
    s[5]!.speed = 40;
    expect(measureTrack([s]).maxSpeed).toBeLessThan(4);
  });
  it("are named by day", () => {
    const t = track([seg([1, 37, -122], [2, 38, -122])], { name: "Track Dec 28" }).track;
    expect([trackName("Dec 28", []), trackName("Dec 28", [t])]).toEqual(["Track Dec 28", "Track Dec 28 (2)"]);
    expect([42_000, 3_753_000].map(formatClock)).toEqual(["0:42", "1:02:33"]);
  });
  it("and folders are told from something else", () => {
    const t = track([seg([1, 37, -122], [2, 38, -122])]).track;
    expect(asTrack(t)).toEqual(t);
    expect(asFolder(folder())).toEqual(folder());
    for (const bad of [null, 1, {}, { ...t, bbox: [1, 2] }, { ...t, start: "x" }, { ...t, distance: NaN }]) expect(asTrack(bad)).toBeNull();
    for (const bad of [null, 1, {}, { ...folder(), name: 1 }, { ...folder(), hidden: 1 }]) expect(asFolder(bad)).toBeNull();
  });
});

describe("a new mark", () => {
  const old = mark({ id: "old", type: "anchor", created: "2026-12-18T20:00:00.000Z", changed: "2026-12-28T20:00:00.000Z" });
  const last = mark({ folder: "f", color: "blue" });
  it("is a plain spot at first", () => expect(nextLook(lib())).toEqual({ type: "spot", color: "indigo" }));
  it("starts like the newest one, not the last edited", () => {
    const want = { type: "fish", folder: "f", color: "blue" };
    expect(nextLook(lib({ marks: [old, last], folders: [folder()] }))).toEqual(want);
    expect(nextLook(lib({ marks: [last, old], folders: [folder()] }))).toEqual(want);
  });
  it("has a colour of its own even if the last one has none", () => expect(nextLook(lib({ marks: [mark({ type: "lingcod" })] })).color).toBe("cyan"));
  it("doesn't start like an imported one, which may have the import's time", () => {
    const theirs = mark({ id: "i", type: "crab", created: "2026-12-29T20:00:00.000Z", from: { import: "x", name: "Reef", lat: 37.6, lon: -122.5 } });
    expect(nextLook(lib({ marks: [theirs, last] })).color).toBe("blue");
  });
  it("doesn't take a type that is only kept, like the old launch", () => expect(nextLook(lib({ marks: [mark({ type: "launch" })] })).type).toBe("spot"));
  it("doesn't go in a folder that is hidden or gone", () => {
    expect(nextLook(lib({ marks: [last], folders: [folder({ hidden: true })] })).folder).toBeUndefined();
    expect(nextLook(lib({ marks: [last] })).folder).toBeUndefined();
  });
});

describe("folders", () => {
  it("hide what is in them, without changing it", () => {
    expect(isShown({}, folder())).toBe(true);
    expect(isShown({}, folder({ hidden: true }))).toBe(false);
    expect(isShown({ hidden: true }, null)).toBe(false);
  });
  it("from before 2026-12-29 give their colour to what has none of its own, and lose it", () => {
    const [bare, blue, out] = [mark({ folder: "f" }), mark({ id: "b", folder: "f", color: "blue" }), mark({ id: "o", folder: "g" })];
    const t = track([seg([1, 37, -122], [2, 38, -122])], { folder: "f" }).track;
    const g = folder({ id: "g", name: "Plain" });
    const now = ownColors(lib({ marks: [bare, blue, out], tracks: [t], folders: [folder({ color: "green" }), g] }));
    expect(now).toEqual({ marks: [{ ...bare, color: "green" }, blue, out], tracks: [{ ...t, color: "green" }], folders: [folder(), g] });
    expect([now.marks[1] === blue, now.marks[2] === out, now.folders[1] === g]).toEqual([true, true, true]); // only the others are stored
    expect("color" in now.folders[0]!).toBe(false);
    expect(ownColors(now)).toBe(now);
  });
});

describe("colours", () => {
  it("are an item's own, else its type's", () => {
    expect(colorOf({ type: "rockfish", color: "blue" })).toBe("blue");
    expect(colorOf({ type: "rockfish" })).toBe("red");
    expect(colorOf({ type: "launch" })).toBe(colorOf({ type: "spot" }));
    expect([colorOf({}), colorOf({ color: "toString" })]).toEqual(["indigo", "indigo"]);
  });
  it("of tracks go by day in Pacific time, today's red, unless one was chosen", () => {
    const now = new Date("2026-12-29T20:00:00Z");
    const at = (time: string, color?: string) => colorOf({ start: Date.parse(time), color }, now);
    expect([at("2026-12-29T08:30:00Z"), at("2026-12-30T07:00:00Z"), at("2026-12-29T15:00:00Z", "blue")]).toEqual(["red", "red", "blue"]);
    expect(isToday({ start: Date.parse("2026-12-29T07:30:00Z") }, now)).toBe(false); // 11:30 PM the day before
    const days = [15, 16, 17, 18, 19, 20].map((d) => at(`2026-12-${d}T20:00:00Z`));
    expect(new Set(days).size).toBe(6);
    expect(days).not.toContain("red");
    expect(at("2026-12-19T15:00:00Z")).toBe(at("2026-12-20T07:00:00Z")); // the same day
    expect(at("2026-12-13T20:00:00Z")).not.toBe(at("2026-12-20T20:00:00Z")); // a week apart
    expect(at("1969-12-28T20:00:00Z")).toBeTruthy();
    expect(colorOf({ start: null }, now)).toBe("indigo"); // no times
  });
});

describe("the list", () => {
  const item = (over: Partial<Mark>): Item => ({ kind: "mark", ...mark(over) });
  it("finds every word, in name, note, type or folder", () => {
    const i = item({ name: "Peñón", note: "West ledge" });
    for (const q of ["", "penon", "LEDGE fish", "pedro west "]) expect(matches(i, folder(), q)).toBe(true);
    expect(matches(i, folder(), "ledge east")).toBe(false);
    expect(matches(i, null, "pedro")).toBe(false);
  });
  it("sorts by name with numbers, time or distance", () => {
    const items = [item({ name: "Mark 10", lat: 37.6 }), item({ name: "Mark 9", lat: 37.8, created: "2026-12-20T00:00:00Z" }), item({ name: "mark 1", lat: 37.5 })];
    const names = (s: "name" | "newest" | "nearest") => sortItems(items, s, [-122.5, 37.79]).map((i) => i.name);
    expect(names("name")).toEqual(["mark 1", "Mark 9", "Mark 10"]);
    expect(names("newest")).toEqual(["Mark 9", "mark 1", "Mark 10"]);
    expect(names("nearest")).toEqual(["Mark 9", "Mark 10", "mark 1"]);
  });
  it("sorts by type in the form's order, then by name, tracks last", () => {
    const t: Item = { kind: "track", ...track([seg([1, 37, -122], [2, 38, -122])]).track };
    const items = [t, item({ name: "A", type: "crab" }), item({ name: "C", type: "salmon" }), item({ name: "B", type: "salmon" }), item({ name: "D", type: "launch" })];
    expect(sortItems(items, "type", [0, 0]).map((i) => i.name)).toEqual(["D", "B", "C", "A", "Drift"]);
  });
  it("writes durations", () => expect([2_700_000, 7_800_000].map(formatDuration)).toEqual(["45 min", "2 h 10 min"]));
});

describe("importing", () => {
  const drift = track([seg([1000, 37.5, -122.5], [2000, 37.51, -122.5])]);
  it("puts several items of another app in a folder named after the file", () => {
    const a = add(lib(), found({ marks: [mark()], tracks: [drift] }));
    expect(a.folders.map((f) => f.name)).toEqual(["Trip"]);
    expect([a.marks[0]!.folder, a.tracks[0]!.track.folder]).toEqual([a.folders[0]!.id, a.folders[0]!.id]);
  });
  it("puts a single one in no folder", () => expect(add(lib(), found({ marks: [mark()] }))).toMatchObject({ folders: [], marks: [mark()] }));
  it("uses a folder of the same name that is here", () => {
    const a = add(lib({ folders: [folder({ id: "x", name: "Trip" })] }), found({ marks: [mark(), mark({ id: "b", name: "B" })] }));
    expect([a.folders.length, a.marks[1]!.folder]).toEqual([0, "x"]);
  });
  it("restores the folders of our own files, those with something new only", () => {
    const f = found({ own: true, folders: [folder(), folder({ id: "g", name: "Old" })], marks: [mark({ folder: "f" }), mark({ id: "b", name: "B" })] });
    const a = add(lib(), f);
    expect([a.folders.map((x) => x.name), a.marks.map((m) => m.folder)]).toEqual([["Pedro"], ["f", undefined]]);
  });
  it("knows a track again after it was renamed", () => {
    const have = lib({ tracks: [{ ...drift.track, name: "Renamed" }] });
    expect(add(have, found({ tracks: [drift] })).tracks).toEqual([]);
    expect(add(lib(), found({ tracks: [drift, drift] })).tracks.length).toBe(1);
  });

  const LATER = "2026-12-20T20:00:00.000Z";
  const ids = new Set(["m", "t", "f"]);
  it("updates what was changed later in the file, and only that", () => {
    const moved = mark({ name: "Reef 2", lat: 37.7, changed: LATER });
    expect(add(lib({ marks: [mark()] }), found({ own: true, ids, marks: [moved] }))).toMatchObject({ marks: [], updated: { marks: [moved] } });
    expect(add(lib({ marks: [moved] }), found({ own: true, ids, marks: [mark()] }))).toMatchObject({ marks: [], updated: { marks: [] } });
  });
  it("updates a track's name and folder, not what was measured", () => {
    const have = lib({ tracks: [{ ...drift.track, color: "red", distance: 5 }], folders: [folder({ name: "Renamed here", changed: LATER })] });
    const file = { ...drift, track: { ...drift.track, name: "New", folder: "f", changed: LATER } };
    const a = add(have, found({ own: true, ids, tracks: [file], folders: [folder()] }));
    expect(a).toMatchObject({ tracks: [], folders: [], updated: { folders: [] } });
    expect(a.updated.tracks).toEqual([{ ...drift.track, name: "New", folder: "f", distance: 5, changed: LATER }]);
  });
  it("renames a folder, unless another one has that name", () => {
    const f = found({ own: true, ids, folders: [folder({ name: "New", changed: LATER })] });
    expect(add(lib({ folders: [folder()] }), f).updated.folders.map((x) => x.name)).toEqual(["New"]);
    expect(add(lib({ folders: [folder(), folder({ id: "g", name: "New" })] }), f).updated.folders).toEqual([]);
  });
  it("leaves a track being recorded alone", () => {
    expect(add({ ...lib(), open: [{ ...drift.track, open: true }] } as Library, found({ own: true, ids, tracks: [drift] })).tracks).toEqual([]);
  });
  it("remembers the import and what the file said, also through an update", () => {
    const a = add(lib(), found({ marks: [mark(), mark({ id: "b", name: "B" })], tracks: [drift] }));
    const from = a.marks[0]!.from!;
    expect(from).toEqual({ import: from.import, name: "Reef", lat: 37.6, lon: -122.5 });
    expect([a.marks[1]!.from!.import, a.tracks[0]!.track.from!.import]).toEqual([from.import, from.import]);
    const later = add(lib({ marks: [mark({ from })] }), found({ own: true, ids, marks: [mark({ name: "New", changed: LATER })] }));
    expect(later.updated.marks[0]).toMatchObject({ name: "New", from });
  });
});
