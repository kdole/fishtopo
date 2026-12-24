import { describe, expect, it } from "vitest";
import { deserialize, type Mark, newMarks, nextName, serialize, toGpx } from "./marks";

const mark = (over: Partial<Mark> = {}): Mark => ({
  id: "a",
  name: "Mark 1",
  type: "fish",
  note: "",
  lat: 37.6,
  lon: -122.515,
  created: "2026-12-19T20:00:00.000Z",
  ...over,
});

describe("marks", () => {
  it("survive storage", () => expect(deserialize(serialize([mark()]))).toEqual([mark()]));
  it("refuse data they can't read in full", () => {
    expect(() => deserialize("{")).toThrow();
    expect(() => deserialize('{"version":2,"marks":[]}')).toThrow();
    expect(() => deserialize(serialize([mark({ lat: 95 })]))).toThrow();
    expect(() => deserialize(serialize([mark({ type: "toString" as "fish" })]))).toThrow();
  });
  it("number new names past the highest", () => {
    expect(nextName([])).toBe("Mark 1");
    expect(nextName([mark({ name: "Mark 7" }), mark({ name: "Reef" })])).toBe("Mark 8");
  });
  it("skip imported duplicates, also within the file", () => {
    const b = mark({ id: "b", name: "Reef" });
    expect(newMarks([mark()], [mark({ id: "x" }), b, { ...b, id: "c" }])).toEqual([b]);
  });
  it("know our own backup again, whatever the rounding", () => {
    const m = mark({ lat: 37.12345499996, lon: -122.51234500004 }); // 7 decimals carry both to the next 5th
    expect(newMarks([m], [mark({ id: "x", lat: +m.lat.toFixed(7), lon: +m.lon.toFixed(7) })])).toEqual([]);
  });
  it("escape GPX text and drop characters XML can't hold", () => {
    const g = toGpx([mark({ name: "Tom & <Jo>\u0007", note: "20 ft" })]);
    expect(g).toContain("<name>Tom &amp; &lt;Jo&gt;</name>");
    expect(g).toContain('<wpt lat="37.6000000" lon="-122.5150000">');
    expect(g).toContain("<desc>20 ft</desc>");
  });
});
