/** The base map's style ships with the app, and so do its icons and the fonts our own labels use (ADR-072):
 * MapLibre holds back every layer until the style is in, and a tile's lines and icons until its label fonts
 * are, so an OpenFreeMap outage would otherwise blank the depths and hazards. Only its tiles come from there. */
import type { StyleSpecification } from "maplibre-gl";
import positron from "../basemap/positron.json";

/** Glyph ranges in public/basemap/fonts: Latin, accents, punctuation. */
const RANGES = new Set(["0-255", "256-511", "8192-8447"]);
const FONTS = new Set(["Noto Sans Regular", "Noto Sans Bold", "Noto Sans Italic"]);

/** @param page the page's address: MapLibre wants absolute URLs */
export function basemapStyle(page: string): StyleSpecification {
  return { ...(positron as unknown as StyleSpecification), sprite: new URL("/basemap/ofm", page).href };
}

/** Our copy of a glyph file, or the same URL if we have none (other scripts, on far-off labels). */
export function glyphUrl(url: string, page: string): string {
  const [, font, range] = /\/fonts\/([^/]+)\/([\d-]+)\.pbf$/.exec(decodeURIComponent(url)) ?? [];
  if (!font || !range || !FONTS.has(font) || !RANGES.has(range)) return url;
  return new URL(`/basemap/fonts/${font.replaceAll(" ", "-")}-${range}.pbf`, page).href;
}
