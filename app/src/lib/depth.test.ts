import { describe, expect, it } from "vitest";
import { colorReliefExpression, decodeTerrarium, formatDepth, parseRamp } from "./depth";

describe("depth helpers", () => {
  it("decodes terrarium", () => {
    // -10.5 m → v = 32757.5 → r=127, g=245, b=128
    expect(decodeTerrarium(127, 245, 128)).toBeCloseTo(-10.5, 5);
  });
  it("formats depths in feet", () => {
    expect(formatDepth(-3.048)).toBe("10 ft");
    expect(formatDepth(-1)).toBe("3.3 ft");
    expect(formatDepth(0.3048)).toBe("dries 1.0 ft");
  });
  it("parses the ramp and builds a banded interpolate expression", () => {
    const bands = parseRamp("# c\n0 1 2 3\n10 4 5 6\n99999 7 8 9\n");
    expect(bands).toHaveLength(3);
    const e = colorReliefExpression(bands);
    expect(e.slice(0, 3)).toEqual(["interpolate", ["linear"], ["elevation"]]);
    const stops = e.slice(3);
    const at = (z: number) => {
      // color of the last stop at or below z (bands are flat between paired stops)
      let c = stops[1];
      for (let i = 0; i < stops.length; i += 2) if ((stops[i] as number) <= z) c = stops[i + 1];
      return c;
    };
    expect(at(-100)).toBe("rgb(7,8,9)"); // deeper than 10 ft
    expect(at(-2)).toBe("rgb(4,5,6)"); // 6.6 ft
    expect(at(0.5)).toBe("rgb(1,2,3)"); // drying
    const zs = stops.filter((_, i) => i % 2 === 0) as number[];
    expect(zs).toEqual([...zs].sort((a, b) => a - b)); // ascending
  });
});
