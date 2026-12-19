import { describe, expect, it } from "vitest";
import { formatDdm, formatLatLon } from "./coords";

describe("degrees and decimal minutes", () => {
  it("formats a tap off Pillar Point", () => {
    expect(formatLatLon(37.4938, -122.4848)).toBe("37° 29.628′ N, 122° 29.088′ W");
  });
  it("pads minutes and marks hemispheres", () => {
    expect(formatDdm(37.0, "lat")).toBe("37° 00.000′ N");
    expect(formatDdm(-33.5, "lat")).toBe("33° 30.000′ S");
    expect(formatDdm(151.2, "lon")).toBe("151° 12.000′ E");
  });
  it("carries rounded minutes into the degrees", () => {
    expect(formatDdm(37.9999999, "lat")).toBe("38° 00.000′ N");
  });
});
