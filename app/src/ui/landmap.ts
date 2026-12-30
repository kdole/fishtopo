/** The land map (ADR-050): shaded topo (our tiles), aerial photo or the plain base map on land, with a
 * switch in the Layers sheet. The choice is kept on the device; `?land=topo|photo|plain` overrides it. */
import { addProtocol, type LayerSpecification, type Map as MlMap } from "maplibre-gl";
import type { PMTiles } from "pmtiles";
import { parseView } from "../lib/viewlink";
import { hasTile, shareTiles, type TileBytes } from "../lib/tilebytes";
import { reliefTileSize } from "../lib/zoom";
import { addCredits } from "./about";
import { button } from "./dom";
import { addLandSwitch } from "./layers";
import type { DemParts } from "./landworker";
import type { Ground } from "../lib/remind";

const MODES = [
  ["plain", "Plain"],
  ["topo", "Topo"],
  ["photo", "Photo"],
] as const;
type Mode = (typeof MODES)[number][0];
let shown: Mode | undefined;
/** The option on the map now; undefined without a land map. */
export const landShown = () => shown;

const USGS = "https://basemap.nationalmap.gov/arcgis/rest/services";
const HOSTED_MAX_ZOOM = 16; // the caches answer 404 past it
const TOPO_CREDIT = "Land relief: 3DEP data available from U.S. Geological Survey, National Geospatial Program";
const PHOTO_CREDIT = "Aerial photos: USDA NAIP, May 2024";
const HOSTED_PHOTO_CREDIT = "Aerial photos: USDA NAIP; map services and data available from U.S. Geological Survey, National Geospatial Program";
const KEY = "fishtopo-land";
const DRYING_OPACITY = 0.5; // photo over the drying strip: the red still says it covers at high tide
const DRYING_MIN_ZOOM = 13; // tile zoom; narrower than a pixel or two before
const VEC = { source: "openmaptiles" };

/** The option to start with: the address's (`?land=`, or a shared view's), the last one chosen here, or topo. */
export function landMode(): Mode {
  let saved: string | null = null;
  try {
    saved = localStorage.getItem(KEY);
  } catch {
    // storage blocked: the default
  }
  const want = new URLSearchParams(location.search).get("land") || parseView(location.hash)?.land || saved;
  return MODES.find(([m]) => m === want)?.[0] ?? "topo";
}

/** Raster sources `land://<name>/{z}/{x}/{y}`: the tile with everything seaward of our coastline cut away,
 * so the photo or relief meets the bathymetry exactly where the plain land fill does. The cutting runs in
 * a worker (landworker.ts); here only the tile bytes are fetched. */
const tiles = new Map<string, { get: TileBytes; pm?: PMTiles }>();

/** The worker that cuts land tiles, given the coastline's URL; null without workers or OffscreenCanvas. */
export interface LandCutter {
  worker: Worker;
  pending: Map<number, { res: (b: ImageBitmap) => void; rej: (e: Error) => void; bytes?: () => Promise<ArrayBuffer | null> }>;
  next: number;
  asked: Map<number, (land: boolean | null) => void>;
}

/** Starts the worker, and passes it the coastline once that's here: no land tile shows before. */
export function loadCoast(coast: Promise<string>): LandCutter | null {
  if (typeof OffscreenCanvas === "undefined" || typeof Worker === "undefined") return null;
  const worker = new Worker(new URL("./landworker.ts", import.meta.url), { type: "module" });
  const cut: LandCutter = { worker, pending: new Map(), next: 1, asked: new Map() };
  worker.onmessage = async ({ data: m }) => {
    const asked = cut.asked.get(m.id);
    if (asked) return asked(m.land ?? null);
    const p = cut.pending.get(m.id);
    if (m.want) {
      // The tile has land: its bytes (null once the map stopped wanting it).
      let bytes: ArrayBuffer | null = null;
      try {
        bytes = p?.bytes ? await p.bytes() : null;
      } catch (e) {
        p?.rej(e as Error);
        cut.pending.delete(m.id);
      }
      worker.postMessage({ id: m.id, bytes });
      return;
    }
    cut.pending.delete(m.id);
    if (!p) return m.bmp?.close();
    if (m.error) p.rej(new Error(m.error));
    else p.res(m.bmp);
  };
  void coast.then((url) => worker.postMessage({ type: "coast", url }));
  return cut;
}

const GROUND_MS = 5_000; // without the coastline there is no answer

/** Tells land from water by the coastline (ADR-105): the depth tiles say 0 m on much of the land. Null: not known. */
export const groundReader =
  (cut: LandCutter | null | undefined) =>
  ({ lon, lat }: { lon: number; lat: number }): Promise<Ground> =>
    new Promise((done) => {
      if (!cut) return done(null);
      const id = cut.next++;
      const end = (land: boolean | null) => {
        cut.asked.delete(id);
        clearTimeout(timer);
        done(land === null ? null : land ? "land" : "water");
      };
      const timer = setTimeout(() => end(null), GROUND_MS);
      cut.asked.set(id, end);
      cut.worker.postMessage({ type: "ground", id, lon, lat });
    });

function ask(cut: LandCutter, msg: object, signal: AbortSignal, bytes?: () => Promise<ArrayBuffer | null>) {
  return new Promise<ImageBitmap>((res, rej) => {
    const id = cut.next++;
    cut.pending.set(id, { res, rej, bytes });
    signal.addEventListener("abort", () => {
      cut.pending.delete(id);
      rej(new DOMException("aborted", "AbortError"));
    });
    cut.worker.postMessage({ ...msg, id });
  });
}

/** The depth tiles: `zoom` where they say more than `coarse` (which has every tile, ADR-063). */
let dem: { pm: PMTiles; get: TileBytes; zoom: number; coarse: number | undefined } | undefined;

/** The depth tiles for tile z/x/y of the drying strip; null when it has none. Up to a zoom past the coarse
 * depth tiles, one of those is sharp enough; the strip still stops where the fine ones do (`gaps`), since
 * past the surveys the coarse ones say 0 m. Closer in, the fine ones; past their zoom, the ancestor tile. */
async function demParts(z: number, x: number, y: number, signal: AbortSignal): Promise<DemParts | null> {
  const { pm, get, zoom, coarse } = dem!;
  const from = coarse !== undefined && z <= coarse + 1 ? coarse : zoom;
  const under = (to: number) => {
    const k = 2 ** Math.max(0, to - z); // tiles of zoom `to` across this one (when it is coarser)
    const up = 2 ** Math.max(0, z - to); // tiles like this one across theirs (when finer)
    const [tx, ty] = [Math.floor((x * k) / up), Math.floor((y * k) / up)];
    return { k, up, tiles: Array.from({ length: k * k }, (_, i) => [to, tx + (i % k), ty + Math.floor(i / k)] as const) };
  };
  const fine = await Promise.all(under(zoom).tiles.map((t) => hasTile(pm, ...t, signal)));
  if (!fine.includes(true)) return null;
  const { k, up, tiles } = under(from);
  const parts = await Promise.all(tiles.map((t) => get(...t, signal)));
  return { parts, k, up, x, y, gaps: from === zoom ? undefined : fine.map((has) => !has) };
}

function hosted(service: string) {
  return async (z: number, x: number, y: number, signal: AbortSignal) => {
    const r = await fetch(`${USGS}/${service}/MapServer/tile/${z}/${y}/${x}`, { signal });
    if (r.status === 404) return null;
    if (!r.ok) throw new Error(`${service} tile ${z}/${x}/${y}: HTTP ${r.status}`);
    return r.arrayBuffer();
  };
}

/** Adds every option's layers (hidden) and the switch in the Layers sheet. `url`: a manifest layer's URL; `open`: its tiles; `has`:
 * whether the region has it. Without topo, or on a browser that can't cut tiles off the main canvas, the land stays plain. */
export function wireLandMap(
  map: MlMap,
  url: (layer: string) => string,
  open: (layer: string) => PMTiles,
  has: (layer: string) => boolean,
  cut: LandCutter | null | undefined,
  demZooms?: { zoom: number; coarse_zoom?: number },
) {
  if (!has("land-topo") || !cut) return;
  addProtocol("land", async (req, abort) => {
    const [name, z, x, y] = req.url.replace("land://", "").split("/").map((v, i) => (i ? Number(v) : v)) as [string, number, number, number];
    const signal = abort.signal;
    if (name === "land-drying") {
      // The photos cover land and the drying strip: no photo, nothing to draw, no depths to ask for.
      const photos = tiles.get(z > 16 ? "land-photo-fine" : "land-photo")!;
      const d = (await hasTile(photos.pm!, z, x, y, signal)) ? await demParts(z, x, y, signal) : null;
      const photo = d && (await photos.get(z, x, y, signal));
      return { data: await ask(cut, { type: "dry", dem: d, photo }, signal) };
    }
    return { data: await ask(cut, { type: "clip", z, x, y }, signal, () => tiles.get(name)!.get(z, x, y, signal)) };
  });

  const base = map.getStyle().layers;
  const firstLabel = base.find((l) => l.type === "symbol")?.id;
  // Over our land fill (which stays as the colour until tiles arrive), under its neighbours.
  const aboveLand = base[base.findIndex((l) => l.id === "fishtopo-land") + 1]?.id;
  const layers: Record<Mode, string[]> = { plain: [], topo: [], photo: [] };
  const tileSize = reliefTileSize(window.devicePixelRatio);
  const add = (modes: Mode[], l: LayerSpecification, before?: string) => {
    map.addLayer({ ...l, layout: { ...l.layout, visibility: "none" } } as LayerSpecification, before);
    for (const m of modes) layers[m].push(l.id);
  };

  const raster = (mode: Mode, id: string, spec: object) => {
    map.addSource(id, { type: "raster", tiles: [`land://${id}/{z}/{x}/{y}`], tileSize, ...spec });
    add([mode], { id, type: "raster", source: id, paint: { "raster-fade-duration": 0 } }, aboveLand);
  };
  const own = (layer: string) => {
    const pm = open(layer);
    tiles.set(layer, { get: shareTiles(bytesOf(pm)), pm }); // the photos: the drying strip asks for them too
  };
  const bytesOf = (pm: PMTiles): TileBytes => async (z, x, y, signal) => (await pm.getZxy(z, x, y, signal))?.data ?? null;
  own("land-topo");
  addCredits(TOPO_CREDIT, has("land-photo") ? PHOTO_CREDIT : HOSTED_PHOTO_CREDIT);
  raster("topo", "land-topo", { minzoom: 8, maxzoom: 16 });
  if (has("land-photo")) {
    own("land-photo");
    raster("photo", "land-photo", { minzoom: 8, maxzoom: 16 });
    if (has("land-photo-fine")) {
      own("land-photo-fine"); // near the sea and over the drying strip only; elsewhere z16 shows through
      raster("photo", "land-photo-fine", { minzoom: 17, maxzoom: 18 });
    }
    // Through the drying strip, over the bathymetry (under its contours, MPAs and our land fill).
    if (demZooms && has("bathy-dem")) {
      const pm = open("bathy-dem");
      dem = { pm, get: shareTiles(bytesOf(pm)), zoom: demZooms.zoom, coarse: demZooms.coarse_zoom };
      const maxzoom = has("land-photo-fine") ? 18 : 16;
      map.addSource("land-drying", { type: "raster", tiles: ["land://land-drying/{z}/{x}/{y}"], tileSize, minzoom: DRYING_MIN_ZOOM, maxzoom });
      add(["photo"], { id: "land-drying", type: "raster", source: "land-drying", paint: { "raster-opacity": DRYING_OPACITY, "raster-fade-duration": 0 } }, "fishtopo-outside");
    }
  } else {
    tiles.set("land-photo", { get: hosted("USGSImageryOnly") });
    raster("photo", "land-photo", { maxzoom: HOSTED_MAX_ZOOM });
  }
  const vec = (modes: Mode[], l: object, before = aboveLand) => add(modes, l as LayerSpecification, before);

  // --- Topo: OSM land cover tints the relief, then contours and water. ---
  const cls = ["get", "class"];
  vec(["topo"], { id: "land-wood", type: "fill", ...VEC, "source-layer": "landcover", filter: ["==", cls, "wood"], paint: { "fill-color": "#7fa45c", "fill-opacity": 0.3 } });
  vec(["topo"], { id: "land-sand", type: "fill", ...VEC, "source-layer": "landcover", filter: ["==", cls, "sand"], paint: { "fill-color": "#f7dd83", "fill-opacity": 0.75 } });
  vec(["topo"], { id: "land-lake", type: "fill", ...VEC, "source-layer": "water", filter: ["!=", cls, "ocean"], paint: { "fill-color": "#9cc3dd" } });
  vec(["topo"], { id: "land-stream", type: "line", ...VEC, "source-layer": "waterway", minzoom: 12, paint: { "line-color": "#7fb0d0", "line-width": 1 } });
  if (has("land-contours")) {
    map.addSource("land-contours", { type: "vector", url: `pmtiles://${url("land-contours")}` });
    const index = ["==", ["%", ["get", "ft"], 200], 0];
    vec(["topo"], {
      id: "land-contour", type: "line", source: "land-contours", "source-layer": "contours", minzoom: 12,
      filter: ["any", index, [">=", ["zoom"], 14]],
      paint: { "line-color": "#8a5a2b", "line-opacity": ["case", index, 0.6, 0.32], "line-width": ["case", index, 1.1, 0.6] },
    });
    vec(["topo"], {
      id: "land-contour-label", type: "symbol", source: "land-contours", "source-layer": "contours", minzoom: 13.5, filter: index,
      layout: { "symbol-placement": "line", "text-field": ["concat", ["to-string", ["get", "ft"]], " ft"], "text-size": 10, "text-font": ["Noto Sans Regular"], "symbol-spacing": 350 },
      paint: { "text-color": "#7a4a1e", "text-halo-color": "rgba(245,240,225,0.9)", "text-halo-width": 1.3 },
    }, firstLabel);
  }

  // --- Buildings, roads and trails for both; on photos thin lines, so the ground stays visible. ---
  vec(["topo"], { id: "land-building", type: "fill", ...VEC, "source-layer": "building", minzoom: 13, paint: { "fill-color": "#a99a88", "fill-opacity": ["interpolate", ["linear"], ["zoom"], 13, 0.4, 15, 0.9], "fill-outline-color": "#8b7b69" } });
  const road = { ...VEC, "source-layer": "transportation" };
  const big = ["in", cls, ["literal", ["motorway", "trunk", "primary", "secondary"]]];
  const small = ["in", cls, ["literal", ["tertiary", "minor", "service"]]];
  const trail = ["in", cls, ["literal", ["path", "track"]]];
  const onGround = ["!=", ["get", "brunnel"], "tunnel"];
  const w = (...stops: number[]) => ["interpolate", ["exponential", 1.4], ["zoom"], ...stops];
  for (const [m, casing, fill, minor, path, alpha] of [
    ["topo", "#a5774a", "#fbd58a", "#ffffff", "#8a3b12", 1],
    ["photo", "rgba(0,0,0,0.55)", "#ffd65c", "#ffffff", "#ffe9a8", 0.6],
  ] as const) {
    const s = `land-${m}-`;
    vec([m], { id: s + "minor-casing", type: "line", ...road, minzoom: 13, filter: ["all", small, onGround], paint: { "line-color": casing, "line-opacity": 0.6 * alpha, "line-width": w(13, 1.4, 16, 5, 19, 17) } });
    vec([m], { id: s + "minor", type: "line", ...road, minzoom: 12, filter: ["all", small, onGround], paint: { "line-color": minor, "line-opacity": m === "photo" ? ["interpolate", ["linear"], ["zoom"], 14, 0.6, 17, 0.3] : 1, "line-width": w(12, 0.5, 16, m === "photo" ? 2 : 3.6, 19, m === "photo" ? 5 : 14) } });
    vec([m], { id: s + "trail-casing", type: "line", ...road, minzoom: 13, filter: trail, paint: { "line-color": m === "topo" ? "rgba(255,255,255,0.75)" : "rgba(0,0,0,0.55)", "line-width": w(13, 2, 17, 4.2) } });
    vec([m], { id: s + "trail", type: "line", ...road, minzoom: 13, filter: trail, paint: { "line-color": path, "line-width": w(13, 0.8, 17, 2), "line-dasharray": [3, 1.5] } });
    vec([m], { id: s + "major-casing", type: "line", ...road, filter: ["all", big, onGround], paint: { "line-color": casing, "line-opacity": alpha, "line-width": w(8, 1.2, 13, 4, 16, 8, 19, 22) } });
    vec([m], { id: s + "major", type: "line", ...road, filter: ["all", big, onGround], paint: { "line-color": fill, "line-opacity": m === "photo" ? 0.85 : 1, "line-width": w(8, 0.7, 13, 2.4, 16, m === "photo" ? 3.5 : 6, 19, m === "photo" ? 8 : 18) } });
    vec([m], { id: s + "tunnel", type: "line", ...road, minzoom: 12, filter: ["all", big, ["==", ["get", "brunnel"], "tunnel"]], paint: { "line-color": fill, "line-opacity": 0.8, "line-width": w(13, 2, 19, 10), "line-dasharray": [1, 1] } });
  }

  // --- Landmarks and launch features (OSM): the same on topo and photo. ---
  if (has("land-places")) {
    map.addSource("land-places", { type: "geojson", data: url("land-places") });
    const kind = ["get", "kind"];
    // Over the base map's piers and the charted areas' outlines (ramps lie among them), under the hazard and aid icons.
    const abovePiers = map.getLayer("navaids-light-ring") ? "navaids-light-ring" : firstLabel;
    // Text glyphs the label font has, so the test needs no icon set.
    const glyph = ["match", kind, "peak", "▲", "tower", "┻", "tank", "●", "lighthouse", "★", "ramp", "RAMP", "parking", "P", "•"];
    vec(["topo", "photo"], {
      id: "land-places", type: "symbol", source: "land-places", minzoom: 11,
      filter: ["step", ["zoom"], ["in", kind, ["literal", ["peak", "lighthouse"]]],
        12, ["all", ["in", kind, ["literal", ["peak", "lighthouse", "tower", "beach", "cape"]]], ["any", ["has", "name"], ["==", kind, "tower"]]],
        14, ["!=", kind, "none"]],
      layout: {
        "text-field": ["case",
          ["==", kind, "parking"], "P",
          ["==", kind, "beach"], ["coalesce", ["get", "name"], ""],
          ["==", kind, "cape"], ["coalesce", ["get", "name"], ""],
          ["has", "ft"], ["concat", "▲\n", ["coalesce", ["get", "name"], ""], "\n", ["to-string", ["get", "ft"]], " ft"],
          ["has", "name"], ["concat", glyph, "\n", ["get", "name"]],
          glyph],
        "text-size": ["match", kind, "parking", 12, "tower", 13, 12],
        "text-font": ["match", kind, "beach", ["literal", ["Noto Sans Italic"]], ["literal", ["Noto Sans Bold"]]],
        "text-max-width": 8,
        "text-offset": ["match", kind, "lighthouse", ["literal", [0, 2.2]], ["literal", [0, 0]]], // clear of the nav-aid icon
        "text-padding": 2,
        "symbol-sort-key": ["match", kind, "peak", 0, "lighthouse", 0, "beach", 1, "ramp", 1, "cape", 2, "tower", 3, 4],
      },
      paint: {},
    }, abovePiers);
  }

  // --- The base map's own land layers and labels, per option. ---
  const baseLand = base.filter(
    (l) => "source" in l && l.source === "openmaptiles" && l.type !== "symbol" && "source-layer" in l && l["source-layer"] !== "water" && l["source-layer"] !== "boundary" && !l.id.startsWith("road_"),
  );
  const labels = base.filter((l) => l.type === "symbol" && "source" in l && l.source === "openmaptiles");
  const LABEL_PAINT = ["text-color", "text-halo-color", "text-halo-width", "text-halo-blur"] as const;
  const original = new Map(labels.map((l) => [l.id, LABEL_PAINT.map((k) => map.getPaintProperty(l.id, k))]));
  const isWaterName = (id: string) => id.startsWith("water");

  const buttons = new Map(MODES.map(([m, text]) => [m, button(text, () => choose(m))]));
  const show = (mode: Mode) => {
    shown = mode;
    for (const [m, b] of buttons) b.setAttribute("aria-pressed", String(m === mode));
    const on = new Set(layers[mode]);
    for (const id of new Set(Object.values(layers).flat())) map.setLayoutProperty(id, "visibility", on.has(id) ? "visible" : "none");
    for (const l of baseLand) map.setLayoutProperty(l.id, "visibility", mode === "plain" ? (l.layout?.visibility ?? "visible") : "none");
    for (const l of labels) {
      map.setLayoutProperty(l.id, "visibility", l.layout?.visibility ?? "visible");
      const road = l.id.startsWith("highway-name");
      const paint =
        mode === "photo" && !isWaterName(l.id) && !l.id.includes("shield")
          ? ["#ffffff", "rgba(0,0,0,0.8)", road ? 1.2 : 1.6, 0.3]
          : mode === "topo" && !isWaterName(l.id) && !l.id.includes("shield")
            ? ["#2e2a24", "rgba(250,246,232,0.9)", road ? 1.1 : 1.6, 0]
            : original.get(l.id)!;
      LABEL_PAINT.forEach((k, i) => map.setPaintProperty(l.id, k, paint[i] as never));
    }
    if (map.getLayer("land-places")) {
      const photo = mode === "photo";
      const c = (a: string, b: string, p: string, d: string) => ["match", ["get", "kind"], "beach", a, ["parking", "ramp"], b, "peak", p, d];
      map.setPaintProperty("land-places", "text-color", (photo ? c("#ffe08a", "#a8dcff", "#ffffff", "#ffffff") : c("#8a5a00", "#0b5cad", "#5a3210", "#3a2a1c")) as never);
      map.setPaintProperty("land-places", "text-halo-color", photo ? "rgba(0,0,0,0.85)" : "rgba(255,252,240,0.95)");
      map.setPaintProperty("land-places", "text-halo-width", 1.6);
    }
  };
  const choose = (mode: Mode) => {
    show(mode);
    try {
      localStorage.setItem(KEY, mode);
    } catch {
      // storage blocked: the choice lasts until the page closes
    }
  };
  addLandSwitch([...buttons.values()]);
  show(landMode());
}
