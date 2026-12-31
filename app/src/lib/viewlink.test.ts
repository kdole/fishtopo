import { describe, expect, it } from "vitest";
import { parseView, parseWater, type View, viewLink } from "./viewlink";

const hash = (link: string) => new URL(link).hash;

describe("view links", () => {
  it("round-trips a view", () => {
    const v: View = { center: { lat: 37.5368, lon: -122.5291 }, zoom: 15.25, pin: { lat: 37.53712, lon: -122.53 }, land: "photo", off: ["mpa", "navaids"] };
    const link = viewLink("https://fishtopo.com/", v);
    expect(link).toBe("https://fishtopo.com/#map=15.25/37.5368/-122.5291&pin=37.53712,-122.53&land=photo&off=mpa,navaids");
    expect(parseView(hash(link))).toEqual(v);
  });
  it("needs only a pin, or only a map position", () => {
    expect(parseView("#pin=37.5,-122.5")).toEqual({ center: { lat: 37.5, lon: -122.5 }, zoom: 15, pin: { lat: 37.5, lon: -122.5 }, land: undefined, off: [] });
    expect(parseView("#map=12/37.5/-122.5")).toMatchObject({ zoom: 12, pin: undefined });
  });
  it("reads links whose commas and slashes were escaped on the way", () => {
    expect(parseView("#map=12%2F37.5%2F-122.5&pin=37.5%2C-122.5")).toMatchObject({ zoom: 12, pin: { lat: 37.5, lon: -122.5 } });
  });
  it("carry what colours the water", () => {
    const v: View = { center: { lat: 37.5, lon: -123 }, zoom: 9, land: "topo", off: [], water: "temp", breaks: false };
    expect(viewLink("https://fishtopo.com/", v)).toBe("https://fishtopo.com/#map=9/37.5/-123&land=topo&water=temp&breaks=0");
    expect(parseView(hash(viewLink("https://fishtopo.com/", v)))).toEqual(v);
    expect(parseWater("#water=temp")).toEqual({ water: "temp" });
    expect(parseWater("#water=lava&breaks=yes")).toEqual({});
  });
  it("ignores what makes no sense", () => {
    for (const h of ["", "#", "#sources", "#map=12", "#map=12/x/y", "#pin=95,-122", "#pin=37.5", "#pin=NaN,NaN", "#pin=1e1,2"]) expect(parseView(h)).toBeNull();
    expect(parseView("#map=99/37.5/-122.5")?.zoom).toBe(15);
  });
});
