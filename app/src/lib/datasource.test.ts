import { describe, expect, it } from "vitest";
import { devSource, REGION, regionBase } from "./datasource";

const PAGE = "https://fishtopo.com/";
const DATA = "https://data.fishtopo.com/tiles/";

describe("data source", () => {
  it("reads the published region from the build's data host", () => {
    expect(regionBase({ region: REGION, data: null }, DATA, PAGE)).toBe("https://data.fishtopo.com/tiles/norcal/");
  });
  it("takes another region or data URL in development", () => {
    expect(devSource("")).toEqual({ region: "norcal", data: null });
    const s = devSource("?region=pacifica-hmb&data=http://localhost:9000/x");
    expect(regionBase(s, "/data/", PAGE)).toBe("http://localhost:9000/x/pacifica-hmb/");
    expect(regionBase(devSource("?region=norcal-relief-fix3"), "/data/", "http://localhost:5173/")).toBe(
      "http://localhost:5173/data/norcal-relief-fix3/",
    );
  });
  it.each(["https://evil.example/x", "//evil.example/x", "\\\\evil.example", "../other", "a/b", ""])("refuses region %j", (r) => {
    expect(() => devSource(`?region=${encodeURIComponent(r)}`)).toThrow(/region/);
  });
});
