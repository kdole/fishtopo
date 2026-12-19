import { describe, expect, it } from "vitest";
import { colorExpression, MPA_TYPES, rulesUrl, typeInfo } from "./mpa";

describe("MPA helpers", () => {
  it("covers every designation in CDFW ds582", () => {
    for (const t of ["SMR", "SMCA", "SMCA (No-Take)", "SMP", "SMRMA", "Special Closure", "FMR", "FMCA"])
      expect(MPA_TYPES[t], t).toBeDefined();
  });
  it("draws reserves as no-take and falls back for unknown types", () => {
    expect(typeInfo("SMR").color).toBe(typeInfo("SMCA (No-Take)").color);
    expect(typeInfo("SMR").color).not.toBe(typeInfo("SMCA").color);
    expect(typeInfo("Something new").meaning).toMatch(/check the rules/);
  });
  it("builds a match expression with a fallback colour", () => {
    const e = colorExpression();
    expect(e[0]).toBe("match");
    expect(e.length % 2).toBe(1); // "match", input, pairs…, fallback
  });
  it("links each study region to its CDFW page", () => {
    expect(rulesUrl("NCCSR")).toMatch(/North-Central-California$/);
    expect(rulesUrl("??")).toBe("https://wildlife.ca.gov/Conservation/Marine/MPAs");
  });
});
