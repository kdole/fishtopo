/** The land map (ADR-050): shaded topo (our tiles), aerial photo or the plain base map on land, with a
 * switch in the panel. The choice is kept on the device; `?land=topo|photo|plain` overrides it. */
import { addProtocol, type LayerSpecification, type Map as MlMap } from "maplibre-gl";
import type { PMTiles } from "pmtiles";
import { decodeElevations, dryingAlpha } from "../lib/drying";
import { type Ring, tilePaths, type WorldRing, worldRings } from "../lib/landclip";
import { reliefTileSize } from "../lib/zoom";
import { button, h } from "./dom";

const MODES = [
  ["plain", "Plain"],
  ["topo", "Topo"],
  ["photo", "Photo"],
] as const;
type Mode = (typeof MODES)[number][0];

const USGS = "https://basemap.nationalmap.gov/arcgis/rest/services";
const HOSTED_MAX_ZOOM = 16; // the caches answer 404 past it
const TOPO_CREDIT = "Land relief: 3DEP data available from U.S. Geological Survey, National Geospatial Program";
const PHOTO_CREDIT = "Aerial photos: USDA NAIP, May 2024";
const HOSTED_PHOTO_CREDIT = "Aerial photos: USDA NAIP; map services and data available from U.S. Geological Survey, National Geospatial Program";
const KEY = "fishtopo-land";
const DRYING_OPACITY = 0.5; // photo over the drying strip: the red still says it covers at high tide
const DRYING_MIN_ZOOM = 13; // tile zoom; narrower than a pixel or two before
const VEC = { source: "openmaptiles" };

/** The option to start with: the address's, the last one chosen here, or topo. */
export function landMode(): Mode {
  let saved: string | null = null;
  try {
    saved = localStorage.getItem(KEY);
  } catch {
    // storage blocked: the default
  }
  const want = new URLSearchParams(location.search).get("land") || saved;
  return MODES.find(([m]) => m === want)?.[0] ?? "topo";
}

/** Raster sources `land://<name>/{z}/{x}/{y}`: the tile with everything seaward of our coastline cut away,
 * so the photo or relief meets the bathymetry exactly where the plain land fill does. */
const tiles = new Map<string, (z: number, x: number, y: number, signal: AbortSignal) => Promise<Blob | null>>();
let rings: Promise<WorldRing[]>;

async function clipped(url: string, signal: AbortSignal): Promise<ImageBitmap> {
  const [name, z, x, y] = url.replace("land://", "").split("/");
  const [tz, tx, ty] = [Number(z), Number(x), Number(y)];
  const paths = tilePaths(await rings, tz, tx, ty, 256);
  const canvas = new OffscreenCanvas(256, 256);
  const ctx = canvas.getContext("2d")!;
  const blob = paths.length ? await tiles.get(name!)!(tz, tx, ty, signal) : null;
  if (blob) {
    const img = await createImageBitmap(blob);
    const path = new Path2D();
    for (const p of paths) {
      for (let i = 0; i < p.length; i += 2) i ? path.lineTo(p[i]!, p[i + 1]!) : path.moveTo(p[i]!, p[i + 1]!);
      path.closePath();
    }
    ctx.fill(path, "evenodd");
    // One tile pixel past the coast: cut exactly there, the soft last pixel lets the plain land fill
    // underneath show as a pale line.
    ctx.lineWidth = 2;
    ctx.lineJoin = "round";
    ctx.stroke(path);
    ctx.globalCompositeOperation = "source-in";
    ctx.drawImage(img, 0, 0, 256, 256);
  }
  return canvas.transferToImageBitmap();
}

/** Elevations of the depth tiles (one zoom, `dem.zoom`) covering tile z/x/y, as one grid, with where the
 * tile sits in it; null when there are none. Past the depth zoom, the ancestor tile. */
let dem: { pm: PMTiles; zoom: number } | undefined;
async function elevations(z: number, x: number, y: number, signal: AbortSignal) {
  const { pm, zoom } = dem!;
  const k = 2 ** Math.max(0, zoom - z); // depth tiles across (when the tile is coarser)
  const up = 2 ** Math.max(0, z - zoom); // tiles per depth tile (when finer)
  const [dx, dy] = [Math.floor((x * k) / up), Math.floor((y * k) / up)];
  const parts = await Promise.all(
    Array.from({ length: k * k }, (_, i) => pm.getZxy(zoom, dx + (i % k), dy + Math.floor(i / k), signal)),
  );
  if (!parts.some(Boolean)) return null;
  let n = 0;
  const bmps = await Promise.all(parts.map((t) => (t ? createImageBitmap(new Blob([t.data])) : null)));
  for (const b of bmps) if (b) n = b.width;
  const c = new OffscreenCanvas(n * k, n * k);
  const ctx = c.getContext("2d", { willReadFrequently: true })!;
  bmps.forEach((b, i) => b && ctx.drawImage(b, (i % k) * n, Math.floor(i / k) * n));
  const elev = decodeElevations(ctx.getImageData(0, 0, n * k, n * k).data);
  // The tile's corner and pixel step in grid pixels.
  const step = (n * k) / up / 256;
  return { elev, w: n * k, x0: (x % up) * 256 * step, y0: (y % up) * 256 * step, step };
}

/** The photo where the ground dries at low water (above MLLW), clear elsewhere; drawn half strength over
 * the bathymetry's red. On land the regular photo covers it. */
async function drying(z: number, x: number, y: number, signal: AbortSignal): Promise<ImageBitmap> {
  const canvas = new OffscreenCanvas(256, 256);
  const ctx = canvas.getContext("2d")!; // even for a clear tile: transferring needs a context
  const [g, blob] = await Promise.all([
    elevations(z, x, y, signal),
    tiles.get(z > 16 ? "land-photo-fine" : "land-photo")!(z, x, y, signal),
  ]);
  if (g && blob) {
    const a = dryingAlpha(g.elev, g.w, g.w, g.x0, g.y0, g.step, 256);
    if (a.some((v) => v)) {
      const rgba = new Uint8ClampedArray(256 * 256 * 4);
      for (let i = 0; i < a.length; i++) rgba[4 * i + 3] = a[i]!;
      ctx.putImageData(new ImageData(rgba, 256, 256), 0, 0);
      ctx.globalCompositeOperation = "source-in";
      ctx.drawImage(await createImageBitmap(blob), 0, 0, 256, 256);
    }
  }
  return canvas.transferToImageBitmap();
}

function hosted(service: string) {
  return async (z: number, x: number, y: number, signal: AbortSignal) => {
    const r = await fetch(`${USGS}/${service}/MapServer/tile/${z}/${y}/${x}`, { signal });
    if (r.status === 404) return null;
    if (!r.ok) throw new Error(`${service} tile ${z}/${x}/${y}: HTTP ${r.status}`);
    return r.blob();
  };
}

/** Our coastline, for cutting land tiles. Asked for early: no land tile shows before it's here. */
export function loadCoast(landUrl: string): Promise<WorldRing[]> {
  const p = fetch(landUrl)
    .then((r) => r.json())
    .then((g: { geometry: { type: string; coordinates: Ring[] | Ring[][] } }) =>
      worldRings(g.geometry.type === "Polygon" ? [g.geometry.coordinates as Ring[]] : (g.geometry.coordinates as Ring[][])),
    );
  p.catch(() => {}); // reported by the tiles that wait for it
  return p;
}

/** Adds every option's layers (hidden) and the switch in the panel. `url`: a manifest layer's URL; `open`: its tiles; `has`:
 * whether the region has it. Without topo, or on a browser that can't cut tiles off the main canvas, the land stays plain. */
export function wireLandMap(
  map: MlMap,
  url: (layer: string) => string,
  open: (layer: string) => PMTiles,
  has: (layer: string) => boolean,
  coast: Promise<WorldRing[]>,
  demZoom?: number,
) {
  if (!has("land-topo") || typeof OffscreenCanvas === "undefined") return;
  rings = coast;
  addProtocol("land", async (req, abort) => {
    const [name, z, x, y] = req.url.replace("land://", "").split("/");
    if (name === "land-drying") return { data: await drying(Number(z), Number(x), Number(y), abort.signal) };
    return { data: await clipped(req.url, abort.signal) };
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
    tiles.set(layer, async (z, x, y, signal) => {
      const t = await pm.getZxy(z, x, y, signal);
      return t ? new Blob([t.data]) : null;
    });
  };
  own("land-topo");
  raster("topo", "land-topo", { minzoom: 8, maxzoom: 16, attribution: TOPO_CREDIT });
  if (has("land-photo")) {
    own("land-photo");
    raster("photo", "land-photo", { minzoom: 8, maxzoom: 16, attribution: PHOTO_CREDIT });
    if (has("land-photo-fine")) {
      own("land-photo-fine"); // near the sea and over the drying strip only; elsewhere z16 shows through
      raster("photo", "land-photo-fine", { minzoom: 17, maxzoom: 18 });
    }
    // Through the drying strip, over the bathymetry (under its contours, MPAs and our land fill).
    if (demZoom !== undefined && has("bathy-dem")) {
      dem = { pm: open("bathy-dem"), zoom: demZoom };
      const maxzoom = has("land-photo-fine") ? 18 : 16;
      map.addSource("land-drying", { type: "raster", tiles: ["land://land-drying/{z}/{x}/{y}"], tileSize, minzoom: DRYING_MIN_ZOOM, maxzoom });
      add(["photo"], { id: "land-drying", type: "raster", source: "land-drying", paint: { "raster-opacity": DRYING_OPACITY, "raster-fade-duration": 0 } }, "fishtopo-outside");
    }
  } else {
    tiles.set("land-photo", hosted("USGSImageryOnly"));
    raster("photo", "land-photo", { maxzoom: HOSTED_MAX_ZOOM, attribution: HOSTED_PHOTO_CREDIT });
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
    });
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
  document.getElementById("panel")!.append(h("div", { id: "land-switch", role: "group", ariaLabel: "Land map" }, ...buttons.values()));
  show(landMode());
}
