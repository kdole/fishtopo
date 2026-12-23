/** Low-confidence depths (ADR-073): where they come from chart soundings or old surveys, the shallow part
 * is hatched, and a tap says so at any depth. */
import type { LayerSpecification, LngLat, Map as MlMap } from "maplibre-gl";
import { h } from "./dom";

const IMAGE = "low-confidence";
const tiles = { source: "confidence", "source-layer": "confidence" };

/** Diagonal lines, dark with a light edge so they show on every depth colour; the tile repeats without seams. */
function hatch(ratio: number): ImageData {
  const s = Math.round(16 * ratio);
  const canvas = h("canvas", { width: s, height: s });
  const c = canvas.getContext("2d")!;
  for (const [colour, width] of [["rgba(255,255,255,0.3)", 2], ["rgba(25,30,45,0.6)", 0.8]] as const) {
    c.strokeStyle = colour;
    c.lineWidth = width * ratio;
    c.beginPath();
    for (const x of [-s, 0, s]) {
      c.moveTo(x - s, 2 * s);
      c.lineTo(x + 2 * s, -s);
    }
    c.stroke();
  }
  return c.getImageData(0, 0, s, s);
}

/** Adds the source and gives its layers, for between the relief and the contours. */
export function confidenceLayers(map: MlMap, url: string): LayerSpecification[] {
  const ratio = Math.max(2, Math.ceil(window.devicePixelRatio));
  map.addImage(IMAGE, hatch(ratio), { pixelRatio: ratio });
  map.addSource("confidence", { type: "vector", url: `pmtiles://${url}` });
  return [
    // Invisible: only for the note on tap.
    { id: "confidence-all", type: "fill", ...tiles, filter: ["==", ["get", "kind"], "all"], paint: { "fill-opacity": 0 } },
    {
      id: "confidence-hatch",
      type: "fill",
      ...tiles,
      minzoom: 11.5,
      filter: ["==", ["get", "kind"], "shallow"],
      paint: { "fill-pattern": IMAGE, "fill-opacity": ["interpolate", ["linear"], ["zoom"], 11.5, 0, 13, 0.75] },
    },
  ];
}

export function confidenceNote(map: MlMap, ll: LngLat): HTMLElement[] {
  if (!map.getLayer("confidence-all")) return [];
  const at = map.queryRenderedFeatures(map.project(ll), { layers: ["fishtopo-land", "confidence-all"] });
  if (!at.length || at.some((f) => f.layer.id === "fishtopo-land")) return [];
  return [h("div", { className: "nav" }, "Low confidence: old survey or chart soundings")];
}
