import { describe, expect, it } from "vitest";
import { allowedIntro, colorExpression, MPA_TYPES, type MpaProps, mpaRules, rulesLink, rulesUrl, typeInfo } from "./mpa";

describe("MPA helpers", () => {
  it("covers every designation in CDFW ds582", () => {
    for (const t of ["SMR", "SMCA", "SMCA (No-Take)", "SMP", "SMRMA", "Special Closure", "FMR", "FMCA"])
      expect(MPA_TYPES[t], t).toBeDefined();
  });
  it("covers federal groundfish closures", () => {
    expect(typeInfo("GEA").meaning).toMatch(/no groundfish/);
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
  it("links a federal area to its own rules, over https only", () => {
    const noaa = "https://www.fisheries.noaa.gov/s3/2026-06/compliance-guide-cordell-bank.pdf";
    expect(rulesLink({ rules_url: noaa })).toEqual({ href: noaa, text: "NOAA rules" });
    for (const bad of ["javascript:alert(1)", " java\nscript:alert(1)", "data:text/html,x", "http://a.example/", "//a.example/", "x"])
      expect(rulesLink({ rules_url: bad, study_region: "CCSR" }), bad).toEqual({ href: rulesUrl("CCSR"), text: "CDFW rules" });
  });
  const props = (allowed: string[]): MpaProps => ({
    name: "", label: "", type: "SMCA", ccr: "", study_region: "",
    allowed, other: [], rules_checked: "2026-12-20",
  });
  it("reads the take rules and defines their terms", () => {
    const r = mpaRules(props(["The recreational take of pelagic finfish by trolling is allowed."]))!;
    expect(r.allowed.items).toHaveLength(1);
    expect(r.allowed.notes).toHaveLength(1);
    expect(r.allowed.notes[0]).toMatch(/^Pelagic finfish: .*salmon/);
    const d = mpaRules(props(["The recreational take of finfish from shore and abalone is allowed."]))!;
    expect(d.allowed.notes.map((n) => n.split(":")[0])).toEqual(["Finfish"]);
  });
  it("sets rules for commercial take only apart", () => {
    const rec = "The recreational take of salmon is allowed.";
    const com = "The commercial take of pelagic finfish by round haul net is allowed.";
    const both = "The commercial and recreational take of salmon and albacore is allowed.";
    const base = "Take incidental to base operations and commercial space launch operations is allowed.";
    const r = mpaRules(props([rec, com, both, base]))!;
    expect(r.allowed).toEqual({ items: [rec, both, base], notes: [] });
    expect(r.commercial.items).toEqual([com]);
    expect(r.commercial.notes).toHaveLength(1);
  });
  it("has no rules for areas without them", () => {
    expect(mpaRules({ name: "", label: "", type: "FMR", ccr: "N/A", study_region: "SCSR" })).toBeNull();
  });
  it("says a park bans commercial take only", () => {
    expect(allowedIntro("SMP")).toMatch(/commercial/);
    expect(allowedIntro("SMCA")).toBe("No take, except:");
  });
});
