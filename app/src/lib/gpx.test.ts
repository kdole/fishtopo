import { describe, expect, it } from "vitest";
import { gpxTime, toGpx } from "./gpx";
import { measureTrack, type Segment } from "./library";
import type { Mark } from "./marks";

// Reading needs a browser's XML parser: scripts/smoke-tools.mjs tests it.
const T = "2026-12-19T20:00:00.000Z";
const mark: Mark = { id: "a", name: "Tom & <Jo>\u0007", type: "fish", note: "20 ft", lat: 37.6, lon: -122.515, created: T, changed: T };

describe("GPX", () => {
  it("escapes text and drops characters XML can't hold", () => {
    const g = toGpx({ marks: [mark], tracks: [], folders: [] }, new Map());
    expect(g).toContain("<name>Tom &amp; &lt;Jo&gt;</name>");
    expect(g).toContain('<wpt lat="37.6000000" lon="-122.5150000">');
    expect(g).toContain("<desc>20 ft</desc>");
    expect(g).toContain(`<extensions><ft:id>a</ft:id><ft:changed>${T}</ft:changed></extensions>`);
  });
  it("has tracks by segment, with unknown values left out", () => {
    const p = { t: Date.parse(T), lat: 37.5, lon: -122.5, accuracy: 5, speed: NaN, course: NaN };
    const segments: Segment[] = [[p, { ...p, t: NaN, accuracy: NaN }], [p]];
    const track = { id: "t", name: "Drift", note: "", created: T, changed: T, folder: "f", color: "blue", hidden: true, ...measureTrack(segments) };
    const folders = [{ id: "f", name: "A & B", color: "green", created: T, changed: T }, { id: "g", name: "Empty", created: T, changed: T }];
    const g = toGpx({ marks: [], tracks: [track], folders }, new Map([["t", segments]]));
    expect(g.match(/<trkseg>/g)?.length).toBe(2);
    expect(g).toContain(`<trkpt lat="37.5000000" lon="-122.5000000"><time>${T}</time><extensions><ft:accuracy>5</ft:accuracy></extensions></trkpt>`);
    expect(g).toContain('<trkpt lat="37.5000000" lon="-122.5000000"></trkpt>');
    expect(g).toContain("<ft:folder>A &amp; B</ft:folder><ft:color>blue</ft:color><ft:hidden>true</ft:hidden>");
    expect(g).toContain(`<ft:info><ft:id>f</ft:id><ft:changed>${T}</ft:changed><ft:name>A &amp; B</ft:name><ft:color>green</ft:color></ft:info>`);
    expect(g).not.toContain("Empty");
  });
  it("takes times without a zone as UTC", () => {
    for (const t of [T, "2026-12-19T20:00:00", "2026-12-19T12:00:00-08:00"]) expect(gpxTime(t)).toBe(Date.parse(T));
    expect(gpxTime("")).toBeNaN();
  });
});
