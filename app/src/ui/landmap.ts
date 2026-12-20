/** Land map comparison (PLAN Phase 7): base map, shaded topo or aerial photo on land, switchable
 * on the map. Loaded only when the URL has `?land` (`?land=topo|photo|plain`), so the public site is
 * unchanged. Our own sharper test tiles (pipeline/notebooks/land_map.py) are drawn over USGS's hosted
 * ones where they exist; `&own=0` leaves them out. */
import { addProtocol, type LayerSpecification, type Map as MlMap } from "maplibre-gl";
import { PMTiles } from "pmtiles";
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
const HOSTED: Record<Exclude<Mode, "plain">, { service: string; credit: string }> = {
  topo: { service: "USGSShadedReliefOnly", credit: "Land relief: 3DEP data available from U.S. Geological Survey, National Geospatial Program" },
  photo: { service: "USGSImageryOnly", credit: "Aerial photos: USDA NAIP; map services and data available from U.S. Geological Survey, National Geospatial Program" },
};
const VEC = { source: "openmaptiles" };
const PARAMS = new URLSearchParams(location.search);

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
    ctx.globalCompositeOperation = "source-in";
    ctx.drawImage(img, 0, 0, 256, 256);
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

/** Adds every option's layers (hidden) and the switch in the panel. `land`: URL of the region's land polygon. */
export async function wireLandMap(map: MlMap, landUrl: string, dataUrl: string) {
  rings = fetch(landUrl)
    .then((r) => r.json())
    .then((g: { geometry: { type: string; coordinates: Ring[] | Ring[][] } }) =>
      worldRings(g.geometry.type === "Polygon" ? [g.geometry.coordinates as Ring[]] : (g.geometry.coordinates as Ring[][])),
    );
  addProtocol("land", async (req, abort) => ({ data: await clipped(req.url, abort.signal) }));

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

  // `&own=0`: hosted tiles only. A missing file gets the dev server's index.html, not a 404.
  const own =
    PARAMS.get("own") !== "0" &&
    (await fetch(dataUrl + "places.geojson").then((r) => r.ok && !!r.headers.get("content-type")?.includes("json"), () => false));

  for (const mode of ["topo", "photo"] as const) {
    const { service, credit } = HOSTED[mode];
    tiles.set(mode, hosted(service));
    map.addSource(`land-${mode}`, { type: "raster", tiles: [`land://${mode}/{z}/{x}/{y}`], tileSize, maxzoom: HOSTED_MAX_ZOOM, attribution: credit });
    add([mode], { id: `land-${mode}`, type: "raster", source: `land-${mode}`, paint: { "raster-fade-duration": 0 } }, aboveLand);
    if (!own) continue;
    // topo-fine: zoom 17 from the 1 m lidar, test area only; drawn over the region's topo.
    for (const file of mode === "topo" ? ["topo", "topo-fine"] : [mode]) {
      const pm = new PMTiles(`${dataUrl}${file}.pmtiles`);
      const head = await pm.getHeader().catch(() => null); // not built: the hosted tiles alone
      if (!head) continue;
      tiles.set(`own-${file}`, async (z, x, y, signal) => {
        const t = await pm.getZxy(z, x, y, signal);
        return t ? new Blob([t.data]) : null;
      });
      map.addSource(`land-own-${file}`, {
        type: "raster", tiles: [`land://own-${file}/{z}/{x}/{y}`], tileSize, minzoom: head.minZoom, maxzoom: head.maxZoom,
        bounds: [head.minLon, head.minLat, head.maxLon, head.maxLat],
      });
      add([mode], { id: `land-own-${file}`, type: "raster", source: `land-own-${file}`, paint: { "raster-fade-duration": 0 } }, aboveLand);
    }
  }
  const vec = (modes: Mode[], l: object, before = aboveLand) => add(modes, l as LayerSpecification, before);

  // --- Topo: OSM land cover tints the relief, then contours and water. ---
  const cls = ["get", "class"];
  vec(["topo"], { id: "land-wood", type: "fill", ...VEC, "source-layer": "landcover", filter: ["==", cls, "wood"], paint: { "fill-color": "#7fa45c", "fill-opacity": 0.3 } });
  vec(["topo"], { id: "land-sand", type: "fill", ...VEC, "source-layer": "landcover", filter: ["==", cls, "sand"], paint: { "fill-color": "#f7dd83", "fill-opacity": 0.75 } });
  vec(["topo"], { id: "land-lake", type: "fill", ...VEC, "source-layer": "water", filter: ["!=", cls, "ocean"], paint: { "fill-color": "#9cc3dd" } });
  vec(["topo"], { id: "land-stream", type: "line", ...VEC, "source-layer": "waterway", minzoom: 12, paint: { "line-color": "#7fb0d0", "line-width": 1 } });
  if (own) {
    map.addSource("land-contours", { type: "vector", url: `pmtiles://${dataUrl}topo-contours.pmtiles` });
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
  if (own) {
    map.addSource("land-places", { type: "geojson", data: dataUrl + "places.geojson" });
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

  const buttons = new Map(MODES.map(([m, text]) => [m, button(text, () => show(m))]));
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
    const u = new URL(location.href);
    u.searchParams.set("land", mode);
    history.replaceState(null, "", u);
  };
  document.getElementById("panel")!.append(h("div", { id: "land-switch", role: "group", ariaLabel: "Land map" }, ...buttons.values()));
  const first = MODES.find(([m]) => m === PARAMS.get("land"))?.[0] ?? "plain";
  show(first);
}
