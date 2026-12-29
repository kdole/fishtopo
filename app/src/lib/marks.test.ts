import { describe, expect, it } from "vitest";
import { asMark, dateOf, type Mark, movedMarks, nameAs, newMarks, nextName, readOldMarks, typeOf } from "./marks";

/** The text the app stored until 2026-12: marks without a time of change. */
const oldText = (...marks: Mark[]) => JSON.stringify({ version: 1, marks: marks.map(({ changed: _, ...m }) => m) });

const mark = (over: Partial<Mark> = {}): Mark => ({
  id: "a",
  name: "Mark 1",
  type: "fish",
  note: "",
  lat: 37.6,
  lon: -122.515,
  created: "2026-12-19T20:00:00.000Z",
  changed: "2026-12-19T20:00:00.000Z",
  ...over,
});

describe("marks", () => {
  it("are read from the old text, last changed when created", () => expect(readOldMarks(oldText(mark()))).toEqual([mark()]));
  it("refuse an old text they can't read in full", () => {
    expect(() => readOldMarks("{")).toThrow();
    expect(() => readOldMarks("null")).toThrow();
    expect(() => readOldMarks('{"version":2,"marks":[]}')).toThrow();
    expect(() => readOldMarks('{"version":1,"marks":[null]}')).toThrow();
    expect(() => readOldMarks(oldText(mark(), mark({ lat: 95 })))).toThrow();
    expect(() => readOldMarks(oldText({ ...mark(), type: 3 as unknown as string }))).toThrow();
  });
  it("move all at first, then only what the old app wrote since", () => {
    const [a, b, c] = [mark(), mark({ id: "b" }), mark({ id: "c" })];
    expect(movedMarks(null, oldText(a, b))).toEqual([a, b]);
    expect(movedMarks(oldText(a, b), oldText(a, b))).toEqual([]);
    expect(movedMarks(oldText(a, b), oldText(a, { ...b, name: "Reef" }, c))).toEqual([{ ...b, name: "Reef" }, c]);
  });
  it("tell a stored mark from something else", () => {
    expect(asMark(mark())).toEqual(mark());
    for (const bad of [null, 1, {}, mark({ lat: NaN }), { ...mark(), changed: undefined }, { ...mark(), folder: 3 }, { ...mark(), hidden: "yes" }]) expect(asMark(bad)).toBeNull();
  });
  it("keep a type this version doesn't have, like the old launch, and show it as a spot", () => {
    for (const type of ["launch", "octopus", "toString", ""]) {
      expect(asMark(mark({ type }))).toEqual(mark({ type }));
      expect(typeOf(mark({ type }))).toBe("spot");
    }
    expect(typeOf(mark({ type: "rockfish" }))).toBe("rockfish");
  });
  it("number new names past the highest", () => {
    expect(nextName([], "salmon")).toBe("Salmon 1");
    const have = ["Salmon 7", "Salmon 10 north", "Rockfish 9", "Reef"].map((name) => mark({ name }));
    expect([nextName(have, "salmon"), nextName(have, "crab")]).toEqual(["Salmon 8", "Crab 1"]);
  });
  it("change a name of ours with the type, never the user's", () => {
    const as = (name: string, to: "salmon" | "crab") => nameAs(mark({ id: "x", name, type: "salmon" }), to, [mark({ name: "Crab 2" })]);
    expect(["Salmon 1", "Mark 4", "Reef", "Pier 7"].map((n) => as(n, "crab"))).toEqual(["Crab 3", "Crab 3", "Reef", "Pier 7"]);
    expect([as("Salmon 1", "salmon"), as("Mark 4", "salmon")]).toEqual(["Salmon 1", "Mark 4"]);
  });
  it("have a date, in Pacific time", () => {
    expect(dateOf({ created: "2026-12-21T05:00:00.000Z" })).toBe("Dec 20, 2026");
    expect(dateOf({ created: "" })).toBe("");
  });
  it("skip imported duplicates, also within the file", () => {
    const b = mark({ id: "b", name: "Reef" });
    expect(newMarks([mark()], [mark({ id: "x" }), b, { ...b, id: "c" }])).toEqual([b]);
  });
  it("know our own backup again, whatever the rounding", () => {
    const m = mark({ lat: 37.12345499996, lon: -122.51234500004 }); // 7 decimals carry both to the next 5th
    expect(newMarks([m], [mark({ id: "x", lat: +m.lat.toFixed(7), lon: +m.lon.toFixed(7) })])).toEqual([]);
  });
  it("are the same with one name within 3 m, not further apart or under another name", () => {
    const at = (north: number, over = {}) => mark({ id: "x", lat: mark().lat + north / 111_195, ...over });
    expect(newMarks([mark()], [at(2.8)])).toEqual([]);
    expect(newMarks([mark()], [at(3.2)]).length).toBe(1);
    expect(newMarks([mark()], [at(0, { name: "Other" })]).length).toBe(1);
  });
  it("are known again by the name and place they came with", () => {
    const file = mark({ id: "x" });
    const here = mark({ name: "Honey hole", lat: 37.9, from: { import: "i", name: file.name, lat: file.lat, lon: file.lon } });
    expect(newMarks([here], [file])).toEqual([]);
    expect(newMarks([here], [{ ...file, lat: 37.9 }]).length).toBe(1); // neither the one nor the other
    expect(asMark(here)).toEqual(here);
    expect(asMark({ ...here, from: { import: "i" } })).toBeNull();
  });
  it("are told apart by the ids of our own files, however close", () => {
    const [a, b] = [mark({ id: "a" }), mark({ id: "b" })];
    const ids = new Set(["a", "b"]);
    expect(newMarks([], [a, b, b], ids)).toEqual([a, b]);
    expect(newMarks([a], [a, b], ids)).toEqual([b]);
    expect(newMarks([mark({ id: "old" })], [a], ids)).toEqual([]); // came here before files had ids
  });
});
