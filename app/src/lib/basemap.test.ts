import { existsSync, readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { basemapStyle, glyphUrl } from "./basemap";

const PAGE = "https://fishtopo.com/?land=topo";
const local = (url: string) => new URL(`../../public${new URL(url).pathname}`, import.meta.url);

test("every font the style and our layers use is served from our own host", () => {
  const { glyphs, layers } = basemapStyle(PAGE);
  const ours = ["../main.ts", "../ui/landmap.ts", "../ui/marks.ts", "../ui/measure.ts"].map((f) => readFileSync(new URL(f, import.meta.url), "utf8"));
  const fonts = new Set([JSON.stringify(layers), ...ours].flatMap((t) => t.match(/Noto Sans \w+/g) ?? []));
  expect(fonts.size).toBeGreaterThan(0);
  for (const font of fonts)
    for (const range of ["0-255", "256-511", "8192-8447"]) {
      const url = glyphUrl(glyphs!.replace("{fontstack}", font).replace("{range}", range), PAGE);
      expect(url).toMatch(/^https:\/\/fishtopo\.com\/basemap\//);
      expect(existsSync(local(url)), url).toBe(true);
    }
});

test("other glyph ranges stay with OpenFreeMap", () => {
  const url = "https://tiles.openfreemap.org/fonts/Noto Sans Regular/1024-1279.pbf";
  expect(glyphUrl(url, PAGE)).toBe(url);
});

test("the style's icons are ours, at both densities", () => {
  const { sprite } = basemapStyle(PAGE);
  for (const f of [".json", ".png", "@2x.json", "@2x.png"]) expect(existsSync(local(sprite + f)), f).toBe(true);
});
