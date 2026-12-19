import type { GeoJSONSource, LngLat, Map as MlMap } from "maplibre-gl";
import { formatCourse, formatDistance, leg, type LonLat } from "../lib/geo";
import { button, h } from "./dom";

export interface Measure {
  active(): boolean;
  start(first?: LngLat): void;
  add(ll: LngLat): void;
  stop(): void;
}

/** Measure tool: each tap adds a point; legs carry their length and course, the bar the total. */
export function wireMeasure(map: MlMap): Measure {
  let on = false;
  let pts: LonLat[] = [];
  const text = h("div", { className: "measure-text", ariaLive: "polite" });
  const undo = button("Undo", () => {
    pts.pop();
    draw();
  });
  const bar = h("div", { id: "measure", hidden: true }, text, undo, button("Done", () => stop()));
  document.body.append(bar);

  const empty = { type: "FeatureCollection" as const, features: [] };
  map.addSource("measure", { type: "geojson", data: empty });
  const isLine = ["==", ["geometry-type"], "LineString"] as never;
  const isPoint = ["==", ["geometry-type"], "Point"] as never;
  const round = { "line-cap": "round", "line-join": "round" } as const;
  map.addLayer({ id: "measure-casing", type: "line", source: "measure", filter: isLine, layout: round, paint: { "line-color": "#fff", "line-width": 6 } });
  map.addLayer({ id: "measure-line", type: "line", source: "measure", filter: isLine, layout: round, paint: { "line-color": "#d0121b", "line-width": 2.5 } });
  map.addLayer({
    id: "measure-point",
    type: "circle",
    source: "measure",
    filter: isPoint,
    paint: { "circle-radius": 5, "circle-color": "#d0121b", "circle-stroke-color": "#fff", "circle-stroke-width": 2 },
  });
  map.addLayer({
    id: "measure-label",
    type: "symbol",
    source: "measure",
    filter: isLine,
    layout: {
      "symbol-placement": "line-center",
      "text-field": ["get", "label"],
      "text-size": 13,
      "text-font": ["Noto Sans Bold"],
      "text-offset": [0, -1],
    },
    paint: { "text-color": "#8d0c13", "text-halo-color": "#fff", "text-halo-width": 2 },
  });

  function draw() {
    const legs = pts.slice(1).map((b, i) => ({ a: pts[i]!, b, ...leg(pts[i]!, b) }));
    const last = legs.at(-1);
    (map.getSource("measure") as GeoJSONSource).setData({
      type: "FeatureCollection",
      features: [
        ...legs.map((l) => ({
          type: "Feature" as const,
          properties: { label: `${formatDistance(l.m)} · ${formatCourse(l.course)}` },
          geometry: { type: "LineString" as const, coordinates: [l.a, l.b] },
        })),
        ...pts.map((p) => ({
          type: "Feature" as const,
          properties: {},
          geometry: { type: "Point" as const, coordinates: p },
        })),
      ],
    });
    const total = legs.reduce((s, l) => s + l.m, 0);
    if (!last) text.textContent = pts.length ? "Tap the next point" : "Tap the first point";
    else if (legs.length === 1) text.textContent = `${formatDistance(total)} · ${formatCourse(last.course)}`;
    else {
      const leg = `Last leg ${formatDistance(last.m)} · ${formatCourse(last.course)}`;
      text.replaceChildren(h("div", {}, `Total ${formatDistance(total)}`), h("div", {}, leg));
    }
    undo.disabled = !pts.length;
  }
  function stop() {
    on = false;
    pts = [];
    bar.hidden = true;
    draw();
  }
  const add = (ll: LngLat) => {
    pts.push([ll.lng, ll.lat]);
    draw();
  };
  return {
    active: () => on,
    start(first) {
      on = true;
      pts = [];
      bar.hidden = false;
      if (first) add(first);
      else draw();
    },
    add,
    stop,
  };
}
