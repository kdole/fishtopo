import { describe, expect, it } from "vitest";
import { decodeTerrarium, formatDepth, parseRamp } from "./depth";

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
  it("parses the ramp", () => {
    const bands = parseRamp("# c\n0 1 2 3\n10 4 5 6\n99999 7 8 9\n");
    expect(bands).toHaveLength(3);
    expect(bands[1]).toEqual({ toFt: 10, rgb: [4, 5, 6] });
  });
});
