import { describe as group, expect, it } from "vitest";
import { describe, ICONS, type NavaidProps } from "./navaids";

group("navaid tap text", () => {
  it("gives a rock's depth in feet and its source year", () => {
    const p: NavaidProps = { kind: "rock", sym: "rock", desc: "Rock, always under water", elev_m: -4.877, year: "2003" };
    expect(describe(p)).toBe("Rock, always under water · 16 ft · source 2003");
  });
  it("shows a drying height", () => {
    const p: NavaidProps = { kind: "rock", sym: "rock-uncovers", desc: "Rock, covers and uncovers", elev_m: 0.6 };
    expect(describe(p)).toBe("Rock, covers and uncovers · dries 2.0 ft");
  });
  it("names an aid and adds its light and fog signal, without a source year", () => {
    const p: NavaidProps = {
      kind: "beacon",
      sym: "beacon",
      desc: "White special beacon",
      name: "Pillar Point Harbor Entrance Light",
      light: "Fl W 5s 50ft 9M",
      fog: true,
      year: "2025",
    };
    expect(describe(p)).toBe("Pillar Point Harbor Entrance Light (white special beacon) · Fl W 5s 50ft 9M · fog signal");
  });
  it("doesn't repeat a description the name already holds", () => {
    const p: NavaidProps = { kind: "light", sym: "light", desc: "Light", name: "Farallon Light", light: "Fl W 15s 358ft 14M" };
    expect(describe(p)).toBe("Farallon Light · Fl W 15s 358ft 14M");
  });
  it("has an icon for every symbol the pipeline writes", () => {
    for (const s of ["rock", "rock-awash", "rock-uncovers", "obstruction", "wreck", "wreck-dangerous", "kelp", "buoy", "beacon", "light"])
      expect(ICONS[s], s).toBeDefined();
  });
});
