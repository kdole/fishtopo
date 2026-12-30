/** The user's own position (ADR-102): an arrowhead when under way, else a dot; the line of the course over
 * ground; and the button that turns the location on and keeps the map centred on it. Shown whenever anything
 * uses the GPS: this button, a recording, live sharing. */
import { type GeoJSONSource, type IControl, LngLat, type Map as MlMap, Marker } from "maplibre-gl";
import { along, type LonLat } from "../lib/geo";
import { type Heading, nextHeading } from "../lib/motion";
import type { Bar } from "./bar";
import { button, h } from "./dom";
import { followGps, type Moving, observeGps } from "./gps";

const STALE_MS = 35_000; // a still device is asked every 25 to 30 s
const LINE_M = 50 * 1852; // past the edge of the screen at any zoom that matters
const TICK_S = 600; // the dot on the line: where this course leads in 10 minutes
const NEAR_ZOOM = 14; // the button zooms in at least this far
const ROUGH_M = 25; // a circle shows how rough a position is from here on
const NO_DEPTH_M = 100; // too rough for the depth to be the one below
const EASE_MS = 400;

const ARROWHEAD = "M0-15L11 12 0 6.5-11 12z";
const ICON = `<svg viewBox="-24 -24 48 48" width="48" height="48" aria-hidden="true"><circle class="edge" r="20"/><circle class="ring" r="20"/><path d="${ARROWHEAD}"/><circle class="still" r="8"/></svg>`;
const BUTTON = '<svg viewBox="0 0 20 20" width="20" height="20" stroke-width="1.6" stroke-linejoin="round" aria-hidden="true"><path d="M17 3L11.4 17 9.2 10.8 3 8.6z"/></svg>';

export interface Here {
  /** The button on the right edge. */
  control: IControl;
  /** Centre the map on the user, now and as they move, for as long as something keeps the GPS on. */
  follow(): void;
  /** While sharing: a ring in the colour the others see. */
  sharedAs(color: string | null): void;
  /** Once the map's style is there. */
  addLayers(): void;
}

interface Needs {
  depthAt(ll: LngLat): Promise<number | null>;
  say(text: string): void;
}

export function wireHere(map: MlMap, bar: Bar, { depthAt, say }: Needs): Here {
  let last: Moving | null = null;
  let heading: Heading | null = null;
  let following = false;
  let on = false; // the GPS, for anyone
  let release: (() => void) | null = null; // the button's own hold on the GPS
  let zoomIn = false; // at the next position

  const el = h("div", { className: "here" });
  el.innerHTML = ICON;
  const marker = new Marker({ element: el, rotationAlignment: "map" });
  const b = button("", press);
  b.innerHTML = BUTTON;
  b.title = b.ariaLabel = "My location";
  const box = h("div", { className: "maplibregl-ctrl maplibregl-ctrl-group tools locate" }, b);

  const stale = () => !last || Date.now() - last.t > STALE_MS;

  function drawButton() {
    b.dataset.state = following ? (last ? "following" : "waiting") : on ? "on" : "off";
    b.ariaPressed = String(following);
  }

  function draw() {
    drawButton();
    const f = last;
    const lost = stale();
    el.dataset.stale = String(lost);
    const course = lost ? null : (heading?.course ?? null);
    el.dataset.moving = String(course !== null);
    if (f) marker.setLngLat([f.lon, f.lat]).setRotation(course ?? 0).addTo(map);
    else marker.remove();
    bar.motion(lost ? null : { speed: f!.settling ? null : f!.speed, course });
    const source = map.getSource("here") as GeoJSONSource | undefined;
    if (!source) return;
    const at: LonLat | null = f && [f.lon, f.lat];
    const feature = <G>(kind: string, geometry: G) => ({ type: "Feature" as const, properties: { kind }, geometry });
    source.setData({
      type: "FeatureCollection",
      features: [
        ...(at && f!.accuracy > ROUGH_M ? [feature("rough", { type: "Polygon" as const, coordinates: [Array.from({ length: 49 }, (_, i) => along(at, (i % 48) * 7.5, f!.accuracy))] })] : []),
        ...(at && course !== null
          ? [feature("course", { type: "LineString" as const, coordinates: [at, along(at, course, LINE_M)] }), feature("tick", { type: "Point" as const, coordinates: along(at, course, (f!.speed ?? 0) * TICK_S) })]
          : []),
      ],
    });
  }

  function centre() {
    if (!last || !following) return;
    if (!zoomIn && map.isZooming()) return; // a pinch under way would be cut off
    const zoom = zoomIn ? { zoom: Math.max(map.getZoom(), NEAR_ZOOM) } : {};
    map.easeTo({ center: [last.lon, last.lat], duration: zoomIn ? 1000 : EASE_MS, ...zoom }, { here: true });
    zoomIn = false;
  }

  function unfollow() {
    if (!following) return;
    following = false;
    drawButton();
  }

  function follow() {
    following = true;
    zoomIn = true;
    if (last) centre();
    drawButton();
  }

  /** Off → on and following → off. Moving the map away only stops the following: the next press goes back. */
  function press() {
    if (following) {
      unfollow();
      const off = release;
      release = null;
      off?.();
      return;
    }
    if (!("geolocation" in navigator)) return say("This browser can't give your location.");
    release ??= followGps(
      () => {},
      (e) => {
        if (e.code !== e.PERMISSION_DENIED) return; // others can pass
        const off = release;
        release = null;
        unfollow();
        off?.();
        say("Location is off for this site. Allow it in the browser's settings, then try again.");
      },
    );
    follow();
  }

  // Any other move of the map ends the following: a drag, the arrow keys, a jump to a mark. Zooming doesn't;
  // MapLibre's wheel zoom gives no originalEvent to tell it by.
  let wheel = 0;
  map.getContainer().addEventListener("wheel", () => (wheel = Date.now()), { passive: true, capture: true });
  map.on("dragstart", unfollow);
  map.on("movestart", (ev) => {
    const { here, originalEvent } = ev as { here?: boolean; originalEvent?: Event };
    if (here || Date.now() - wheel < 500) return;
    if (!originalEvent || (originalEvent instanceof KeyboardEvent && originalEvent.key.startsWith("Arrow"))) unfollow();
  });

  let reading = false;
  async function readDepth(f: Moving) {
    if (f.accuracy > NO_DEPTH_M) return bar.depth(null);
    if (reading) return; // the next position asks again
    reading = true;
    const elev = await depthAt(new LngLat(f.lon, f.lat)).catch(() => null);
    reading = false;
    bar.depth(on ? elev : null);
  }

  observeGps({
    started() {
      on = true;
      drawButton();
    },
    fix(f) {
      if (!f.settling) heading = nextHeading(heading, f);
      else if (last && f.t - last.t > 10_000) heading = null; // before the phone was locked
      last = f;
      draw();
      centre();
      void readDepth(f);
    },
    stopped() {
      on = following = false;
      last = heading = null;
      bar.depth(null);
      draw();
    },
  });
  setInterval(() => last && stale() && draw(), 5000);

  return {
    control: { onAdd: () => box, onRemove: () => box.remove() },
    follow,
    sharedAs(color) {
      el.classList.toggle("shared", !!color);
      if (color) el.style.setProperty("--color", color);
    },
    addLayers() {
      map.addSource("here", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
      const kind = (k: string) => ["==", ["get", "kind"], k] as ["==", ["get", string], string];
      map.addLayer({ id: "here-rough", type: "fill", source: "here", filter: kind("rough"), paint: { "fill-color": "#1a73e8", "fill-opacity": 0.15, "fill-outline-color": "#1a73e8" } });
      map.addLayer({ id: "here-course-casing", type: "line", source: "here", filter: kind("course"), paint: { "line-color": "#fff", "line-width": 4, "line-opacity": 0.7 } });
      map.addLayer({ id: "here-course", type: "line", source: "here", filter: kind("course"), paint: { "line-color": "#0b3d91", "line-width": 1.8 } });
      map.addLayer({ id: "here-tick", type: "circle", source: "here", minzoom: 10, filter: kind("tick"), paint: { "circle-radius": 4, "circle-color": "#0b3d91", "circle-stroke-color": "#fff", "circle-stroke-width": 1.5 } });
      map.addLayer({
        id: "here-tick-label", type: "symbol", source: "here", minzoom: 11, filter: kind("tick"),
        layout: { "text-field": "10 min", "text-font": ["Noto Sans Regular"], "text-size": 12, "text-anchor": "left", "text-offset": [0.8, 0] },
        paint: { "text-color": "#0b3d91", "text-halo-color": "#fff", "text-halo-width": 1.5 },
      });
      draw();
    },
  };
}
