import {
  addProtocol,
  type GeoJSONSource,
  type IControl,
  type LayerSpecification,
  LngLat,
  Map as MlMap,
  Marker,
  NavigationControl,
  prewarm,
  setMaxParallelImageRequests,
  setWorkerUrl,
} from "maplibre-gl";
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?url";
import "maplibre-gl/dist/maplibre-gl.css";
import { type PMTiles, Protocol } from "pmtiles";
import { basemapStyle, glyphUrl } from "./lib/basemap";
import { coastUrl } from "./lib/coast";
import { dateOf } from "./lib/marks";
import { formatLatLon } from "./lib/coords";
import { splitCredits } from "./lib/credits";
import { type DataSource, devSource, REGION, regionBase } from "./lib/datasource";
import { formatDepth } from "./lib/depth";
import { type Depths, depthReader, LAND_M } from "./lib/depths";
import { allowedIntro, colorExpression, type MpaProps, mpaRules, rulesLink, typeInfo } from "./lib/mpa";
import { fetchManifest, NoManifest } from "./lib/manifest";
import { COLORS, describe as describeNavaid, ICON_ID_EXPRESSION, iconImage, type NavaidProps } from "./lib/navaids";
import { openTiles, type Parts } from "./lib/parts";
import { scaleBar } from "./lib/scale";
import { passing, retrying } from "./lib/retry";
import { startView } from "./lib/startview";
import { parseView, parseWater, viewLink } from "./lib/viewlink";
import { mapZoomForTiles, reliefTileSize } from "./lib/zoom";
import { addCredits, openAbout, showNotice } from "./ui/about";
import { button, closeButton, h, svg } from "./ui/dom";
import { fillScreen, keepVisible } from "./ui/fullscreen";
import { confidenceLayers, confidenceNote } from "./ui/hatch";
import { layersOff, switchOff, toggleLayers, wireLayers } from "./ui/layers";
import { groundReader, landMode, landShown, loadCoast, wireLandMap } from "./ui/landmap";
import { markIcon, type Marks, wireMarks } from "./ui/marks";
import { wireBar } from "./ui/bar";
import { wireHere } from "./ui/here";
import { wireLive } from "./ui/live";
import { type Measure, wireMeasure } from "./ui/measure";
import { openShare } from "./ui/share";
import { closeSheet, sheetOpen } from "./ui/sheet";
import { openSun } from "./ui/sun";
import { type WaterView, wireWater } from "./ui/water";
import "./style.css";

interface Manifest {
  region: string;
  bbox: [number, number, number, number];
  /** Region polygon (lon/lat ring, clockwise), if the region is one (ADR-020); else the bbox is the region. */
  polygon?: [number, number][] | null;
  min_zoom: number;
  max_zoom: number;
  layers: Record<string, string>;
  /** Layers published in pieces (ADR-061); `layers` has the first one. */
  parts?: Record<string, Parts>;
  /** Relief tiles exist everywhere up to full_zoom, then only where the data is fine enough (ADR-031). */
  relief?: { full_zoom: number; max_zoom: number } | null;
  /** Depth tiles: `coarse_zoom` everywhere, `zoom` only where it adds something (ADR-063). */
  dem: { encoding: "terrarium"; format: string; zoom: number; coarse_zoom?: number };
  attribution: string;
}

setWorkerUrl(workerUrl); // MapLibre 6 runs its worker as a separate module; Vite must ship it as an asset
prewarm(); // start the worker while the manifest loads
// The default 16 let land tiles waiting for the coastline hold up the depth tiles.
setMaxParallelImageRequests(64);
/** Bytes read ahead from the start of each tile file (ADR-065): its directory and the first view's tiles.
 * For the depths, all the directories (61 KB for the full area), so a tap asks for one tile and nothing else. */
const HEAD: Record<string, number> = { "bathy-relief": 512 * 1024, "land-topo": 256 * 1024, navaids: 64 * 1024, "bathy-dem": 96 * 1024 };
const protocol = new Protocol();
// A source asks for its header ("json") once, and stays blank if that fails: ask until it's here (ADR-081).
addProtocol("pmtiles", (req, abort) =>
  req.type === "json" ? retrying(() => protocol.tile(req, abort), { signal: abort.signal, forever: true }) : protocol.tile(req, abort),
);

/** GeoJSON layers whose download failed and is being asked for again: MapLibre asks once (ADR-081). */
const missing = new Set<string>();
function retryGeojson(map: MlMap) {
  const tries = new Map<string, number>();
  map.on("error", (ev) => {
    const id = (ev as { sourceId?: string }).sourceId;
    const source = id && map.getSource(id);
    if (!source || source.type !== "geojson" || !passing(ev.error)) return;
    const data = (source as GeoJSONSource).serialize().data;
    if (typeof data !== "string") return;
    const n = tries.get(id) ?? 0;
    tries.set(id, n + 1);
    missing.add(id);
    setTimeout(() => (map.getSource(id) as GeoJSONSource | undefined)?.setData(data), Math.min(500 * 4 ** n, 8000));
  });
  map.on("sourcedata", (ev) => ev.sourceDataType === "content" && missing.delete(ev.sourceId));
}

/** Resolves once the page's stylesheets are in (or failed). Safari may run this script first, and a map
 * without its size throws on the first scale bar: no depth layers at all. */
function stylesLoaded(): Promise<unknown> {
  const pending = [...document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]')].filter((l) => !l.sheet);
  return Promise.all(
    pending.map(
      (l) =>
        new Promise((done) => {
          l.addEventListener("load", done);
          l.addEventListener("error", done);
        }),
    ),
  );
}

/** Where the satellite data is (ADR-108), ending in "/": the build's own, like the map data's (`.env.production`).
 * A build without it has no temperatures; development reads TunaTemp's address, the same files. */
const SATELLITE_URL: string | undefined = import.meta.env.VITE_SATELLITE_URL ?? (import.meta.env.DEV ? "https://data.tunatemp.com/" : undefined);

async function main() {
  const styles = stylesLoaded(); // listen before anything else is waited for
  // `<base>manifest.json` lists the region's files. Data URL: VITE_DATA_URL (production: R2, `.env.production`,
  // ADR-042), else the dev server's /data/ (pipeline/data/out). Only development reads it from the address (ADR-071).
  const source: DataSource = import.meta.env.DEV ? devSource(location.search) : { region: REGION, data: null };
  const base = regionBase(source, import.meta.env.VITE_DATA_URL ?? "/data/", location.href);
  // A plain GET with a query that differs on every load, so no cache can hand back an old build:
  // Safari kept one in memory past its max-age until it was quit. (Cache modes like "no-cache" make
  // Safari add a Cache-Control request header, which needs a CORS preflight that R2 refuses.) The
  // production page starts this fetch itself, before the code arrives (vite.config.ts).
  const manifestUrl = base + "manifest.json";
  const early = (window as { __fishtopoManifest?: Promise<Response | null> }).__fishtopoManifest;
  const manifest = (await fetchManifest(manifestUrl, early).catch((e: unknown) => {
    console.error(manifestUrl, e);
    if (!(e instanceof NoManifest)) throw new Error("Couldn't load the map. Check your connection.");
    throw new Error(
      import.meta.env.DEV
        ? `Region "${source.region}" has no tiles at ${base}: build it with \`fishtopo build --region ${source.region}\`, or pick another with ?region=`
        : `Couldn't load the map data (${base})`,
    );
  })) as Manifest;
  addCredits(...splitCredits(manifest.attribution));
  const url = (k: string) => base + manifest.layers[k];
  const opened = new Map<string, PMTiles>();
  const open = (k: string) => {
    let t = opened.get(k);
    if (!t) opened.set(k, (t = openTiles(url(k), base, manifest.parts?.[k], k === "land-topo" && landMode() !== "topo" ? 0 : HEAD[k])));
    return t;
  };
  // For pmtiles:// sources; the rest are opened when needed.
  for (const k of new Set([...Object.keys(HEAD), ...Object.keys(manifest.parts ?? {})])) if (k in manifest.layers) protocol.add(open(k));
  const coastFile = new URL(url("land"), location.href).href;
  const coast = coastUrl(coastFile); // one download for the land fill and the land tiles (ADR-087)
  const land = "land-topo" in manifest.layers ? loadCoast(coast) : undefined;
  const depths = depthReader(open("bathy-dem"), manifest.dem, manifest.polygon); // one zoom, read directly (ADR-026)

  const [w, s, e, n] = manifest.bbox;
  await styles;
  const container = document.getElementById("map")!;
  const outline = manifest.polygon ?? ([[w, s], [w, n], [e, n], [e, s]] as [number, number][]);
  const view = parseView(location.hash); // a shared view (ADR-078)
  switchOff(view?.off ?? []);
  addEventListener("hashchange", () => (parseView(location.hash) || parseWater(location.hash).water) && location.reload()); // another link opened in this tab
  const map = new MlMap({
    container,
    style: basemapStyle(location.href),
    transformRequest: (url, type) =>
      url === coastFile ? coast.then((url) => ({ url })) : { url: type === "Glyphs" ? glyphUrl(url, location.href) : url },
    ...(view ? { center: toLngLat(view.center), zoom: view.zoom } : startView(outline, container.clientWidth, container.clientHeight)),
    maxPitch: 0,
    dragRotate: false,
    touchPitch: false,
    attributionControl: { compact: true, customAttribution: ATTRIBUTION },
  });
  (window as unknown as { __fishtopoMap: MlMap }).__fishtopoMap = map; // for scripts/smoke.mjs
  keepVisible(map);
  retryGeojson(map);
  autoHideAttribution(map, ATTRIBUTION_SHOW_MS);
  map.touchZoomRotate.disableRotation();
  map.keyboard.disableRotation();
  map.addControl(toolbar([["Layers", ICON_LAYERS, toggleLayers]]), "top-right");
  map.addControl(new NavigationControl({ showCompass: false }), "top-right"); // not on small or touch screens (style.css)
  map.addControl(scaleControl(), "bottom-left");
  const groundAt = groundReader(land);
  const bar = wireBar();
  const here = wireHere(map, bar, {
    depthAt: (ll) => depthBelow(depths, groundAt, ll),
    say: (text) => readout.card([h("div", { role: "alert", className: "nav" }, text)], []),
  });
  map.addControl(here.control, "top-right");
  map.addControl(wireLive(map, here, bar), "top-right");

  // Not "load": that waits for the base map's tiles first.
  map.once("style.load", () => {
    addLayers(map, manifest, url);
    wireLayers(map, (k) => k in manifest.layers);
    if (land) wireLandMap(map, url, open, (k) => k in manifest.layers, land, manifest.dem);
    if (SATELLITE_URL) tools.water = wireWater(map, SATELLITE_URL);
    tools.marks = wireMarks(map, readout, here, bar, groundAt);
    tools.measure = wireMeasure(map);
    here.addLayers(); // over all the others
    if (view?.pin) readout.showWhenDrawn(toLngLat(view.pin));
    map.addControl(toolbar([["Mark my position", ICON_SAVE_HERE, tools.marks.saveHere]]), "top-right");
    map.addControl(toolbar([["Marks and tracks", ICON_LIBRARY, tools.marks.openList]]), "top-right");
  });
  const tools: Tools = {};
  const readout = wireReadout(map, depths, tools);
  // Nav-aid icons are drawn when first needed (buoys and beacons in each colour they come in). The
  // resolver, unlike the styleimagemissing event, lets MapLibre wait for the image before laying out.
  map.setMissingStyleImageResolver((id) => {
    const ratio = Math.max(2, Math.ceil(window.devicePixelRatio));
    const img = iconImage(id, ratio) ?? markIcon(id, ratio);
    if (img && !map.hasImage(id)) map.addImage(id, img, { pixelRatio: ratio });
  });
}

function addLayers(map: MlMap, m: Manifest, url: (k: string) => string) {
  const bg = (map.getPaintProperty("background", "background-color") as string) ?? "rgb(242,243,240)";
  // State and county lines: only California here, and OSM runs county lines 3 nm out over the water.
  if (map.getLayer("boundary_3")) map.removeLayer("boundary_3");
  // Insert right above the base map's water, below its land use, roads and labels.
  const layers = map.getStyle().layers;
  const waterIdx = layers.findIndex((l) => l.id === "water");
  const before = layers[waterIdx + 1]?.id;

  // Relief (ADR-031): every tile up to full_zoom; past it, a zoom's tiles exist only where the data is
  // fine enough for it. One source per partial zoom (same file, minzoom = maxzoom = that zoom), each
  // drawn over the ones below, which show through enlarged where it has no tile (a missing tile in one
  // source would draw as a hole instead). This also covers the z18 file of ADR-025.
  const rz = m.relief ?? { full_zoom: m.max_zoom + 1, max_zoom: m.max_zoom + 1 };
  const tileSize = reliefTileSize(window.devicePixelRatio); // one zoom earlier on 2×+ screens (ADR-033)
  const reliefUrl = `pmtiles://${url("bathy-relief")}`;
  map.addSource("relief", { type: "raster", url: reliefUrl, tileSize, maxzoom: rz.full_zoom });
  const partial: number[] = [];
  for (let z = rz.full_zoom + 1; z <= rz.max_zoom; z++) {
    map.addSource(`relief-z${z}`, { type: "raster", url: reliefUrl, tileSize, minzoom: z, maxzoom: z });
    partial.push(z);
  }
  map.addSource("contours", { type: "vector", url: `pmtiles://${url("contours")}` });
  map.addSource("land", { type: "geojson", data: url("land") });
  // Marine protected areas (ADR-045): polygons plus one label point each; older builds have none.
  const hasMpa = "mpa" in m.layers;
  if (hasMpa) map.addSource("mpa", { type: "geojson", data: url("mpa") });
  const mpaColor = colorExpression() as unknown as string;
  const isArea = ["==", ["geometry-type"], "Polygon"]; // also matches MultiPolygon
  const isClosure = ["==", ["get", "type"], "Special Closure"];
  // Hazards and aids from NOAA ENCs (ADR-046).
  const hasNav = "navaids" in m.layers;
  if (hasNav) map.addSource("navaids", { type: "vector", url: `pmtiles://${url("navaids")}` });
  const kind = ["get", "kind"];
  const isPoint = ["==", ["geometry-type"], "Point"];
  const isAid = ["in", kind, ["literal", ["buoy", "beacon"]]];
  const isHazard = ["in", kind, ["literal", ["rock", "obstruction", "wreck"]]];
  // Crowded hazards wait for a closer zoom (ADR-074); tiles from before that have no show_z.
  const hazardShown = [">=", ["zoom"], ["coalesce", ["get", "show_z"], 12]];
  const nav = { source: "navaids", "source-layer": "navaids" };
  // Outside the region there are no tiles: cover it with the base map's water. The hole must wind
  // opposite to the outer ring (clockwise), or MapLibre reads it as a second polygon.
  const [w, s, e, n] = m.bbox;
  const hole: [number, number][] = m.polygon ?? [[w, s], [w, n], [e, n], [e, s], [w, s]];
  map.addSource("outside", {
    type: "geojson",
    data: {
      type: "Feature",
      properties: {},
      geometry: {
        type: "Polygon",
        coordinates: [
          [[-180, -85], [180, -85], [180, 85], [-180, 85], [-180, -85]],
          hole,
        ],
      },
    },
  });
  const water = (map.getPaintProperty("water", "fill-color") as string) ?? "rgb(194,200,202)";

  const add: LayerSpecification[] = [
    { id: "relief-baked", type: "raster", source: "relief", paint: { "raster-resampling": "linear" } },
    ...partial.map(
      (z) =>
        ({
          id: `relief-baked-z${z}`,
          type: "raster",
          source: `relief-z${z}`,
          minzoom: mapZoomForTiles(z, tileSize), // a map zoom, unlike the source's tile zoom
          paint: { "raster-resampling": "linear" },
        }) as LayerSpecification,
    ),
    { id: "fishtopo-outside", type: "fill", source: "outside", paint: { "fill-color": water } },
    ...("confidence" in m.layers ? confidenceLayers(map, url("confidence")) : []),
    {
      id: "contours-line",
      type: "line",
      source: "contours",
      "source-layer": "contours",
      paint: {
        "line-color": "rgba(35,35,45,0.55)",
        "line-width": ["match", ["get", "kind"], "index", 1.4, "major", 1.1, 0.6],
      },
    },
    ...((hasMpa
      ? [
          { id: "mpa-fill", type: "fill", source: "mpa", filter: isArea, paint: { "fill-color": mpaColor, "fill-opacity": 0.12 } },
          {
            id: "mpa-line",
            type: "line",
            source: "mpa",
            filter: ["all", isArea, ["!", isClosure]],
            paint: { "line-color": mpaColor, "line-width": ["interpolate", ["linear"], ["zoom"], 8, 1, 14, 2.5] },
          },
          {
            id: "mpa-line-closure",
            type: "line",
            source: "mpa",
            filter: ["all", isArea, isClosure],
            paint: {
              "line-color": mpaColor,
              "line-width": ["interpolate", ["linear"], ["zoom"], 8, 1, 14, 2.5],
              "line-dasharray": [2, 1.5],
            },
          },
        ]
      : []) as unknown as LayerSpecification[]),
    // Land drawn over the bathymetry so the coast matches the pipeline's mask (ADR-011).
    { id: "fishtopo-land", type: "fill", source: "land", paint: { "fill-color": bg } },
    {
      id: "contours-label",
      type: "symbol",
      source: "contours",
      "source-layer": "contours",
      minzoom: 13,
      filter: ["any", ["!=", ["get", "kind"], "minor"], [">=", ["zoom"], 15]],
      layout: {
        "symbol-placement": "line",
        "text-field": ["concat", ["to-string", ["get", "depth_ft"]], ""],
        "text-size": 11,
        "text-font": ["Noto Sans Regular"],
        "symbol-spacing": 300,
      },
      paint: { "text-color": "#23232d", "text-halo-color": "rgba(255,255,255,0.85)", "text-halo-width": 1.5 },
    },
    ...((hasMpa
      ? [
          {
            id: "mpa-label",
            type: "symbol",
            source: "mpa",
            minzoom: 11, // z9 put the big MPAs' names up too early (Krishna, 2026-12-18)
            // closures are small (rocks, haul-outs) with long names: labelled only from z13
            filter: ["all", ["==", ["geometry-type"], "Point"], ["any", ["!", isClosure], [">=", ["zoom"], 13]]],
            layout: {
              "text-field": ["get", "label"],
              "text-size": ["interpolate", ["linear"], ["zoom"], 11, 11, 14, 13],
              "text-font": ["Noto Sans Bold"],
              "text-max-width": 8,
            },
            paint: { "text-color": mpaColor, "text-halo-color": "rgba(255,255,255,0.9)", "text-halo-width": 1.5 },
          },
        ]
      : []) as unknown as LayerSpecification[]),
    // Over our land: rocks that cover and uncover lie on the drying strip, lights on headlands.
    ...((hasNav
      ? [
          {
            id: "navaids-area-fill",
            type: "fill",
            ...nav,
            minzoom: 11,
            filter: ["all", ["!", isPoint], ["==", kind, "kelp"]],
            paint: { "fill-color": COLORS.kelp, "fill-opacity": 0.15 },
          },
          {
            id: "navaids-area-line",
            type: "line",
            ...nav,
            minzoom: 12,
            filter: ["!", isPoint],
            paint: {
              "line-color": ["match", kind, "kelp", COLORS.kelp, COLORS.ink],
              "line-width": 1.2,
              "line-dasharray": [1, 2],
            },
          },
          {
            id: "navaids-light-ring", // a lit buoy or beacon: magenta ring, as the chart's light flare
            type: "circle",
            ...nav,
            minzoom: 10,
            filter: ["all", isPoint, isAid, ["has", "light"]],
            paint: {
              "circle-radius": ["interpolate", ["linear"], ["zoom"], 10, 6, 15, 11],
              "circle-opacity": 0,
              "circle-stroke-color": COLORS.light,
              "circle-stroke-width": 1.5,
            },
          },
          {
            id: "navaids-icon",
            type: "symbol",
            ...nav,
            minzoom: 8,
            // lighthouses from z8, buoys and beacons from z10, kelp from z11, rocks / obstructions / wrecks from z12
            filter: [
              "all",
              isPoint,
              [
                "any",
                ["==", kind, "light"],
                ["all", isAid, [">=", ["zoom"], 10]],
                ["all", ["==", kind, "kelp"], [">=", ["zoom"], 11]],
                ["all", isHazard, hazardShown],
              ],
            ],
            layout: {
              "icon-image": ICON_ID_EXPRESSION,
              "icon-size": ["interpolate", ["linear"], ["zoom"], 10, 0.6, 15, 0.9],
              "icon-allow-overlap": true, // never hide a hazard for a label
              "icon-ignore-placement": true,
            },
          },
          {
            id: "navaids-label",
            type: "symbol",
            ...nav,
            minzoom: 13,
            filter: ["all", isPoint, ["any", ["has", "light"], ["all", isHazard, ["has", "elev_m"], [">=", ["zoom"], 14], hazardShown]]],
            layout: {
              // light characteristics, or a hazard's depth in ft ("(2)" = dries 2 ft, as on charts)
              "text-field": [
                "case",
                ["has", "light"],
                ["get", "light"],
                [">=", ["get", "elev_m"], 0],
                ["concat", "(", ["to-string", ["round", ["*", ["get", "elev_m"], 3.28084]]], ")"],
                ["to-string", ["round", ["*", ["get", "elev_m"], -3.28084]]],
              ],
              "text-size": 10,
              "text-font": ["Noto Sans Regular"],
              "text-offset": [0, 1.1],
              "text-anchor": "top",
              "text-optional": true,
            },
            paint: {
              "text-color": ["case", ["has", "light"], COLORS.light, COLORS.ink],
              "text-halo-color": "rgba(255,255,255,0.9)",
              "text-halo-width": 1.3,
            },
          },
        ]
      : []) as unknown as LayerSpecification[]),
  ];
  // Nav aids go above the base map's piers, breakwaters and roads (lights stand on them), below its labels.
  const firstLabel = layers.find((l) => l.type === "symbol")?.id;
  for (const l of add) map.addLayer(l, l.id.startsWith("navaids-") ? firstLabel : before);
}

/** The base map's credit, word for word as OpenFreeMap sends it: MapLibre drops its copy when a longer entry
 * contains it. OpenStreetMap wants it on the map. */
const BASEMAP_CREDIT =
  '<a href="https://openfreemap.org" target="_blank">OpenFreeMap</a> <a href="https://www.openmaptiles.org/" target="_blank">&copy; OpenMapTiles</a> Data from <a href="https://www.openstreetmap.org/copyright" target="_blank">OpenStreetMap</a>';

/** The info (ⓘ) popup, as one entry since MapLibre sorts them by length. The other sources are listed in About. */
const ATTRIBUTION = `<strong class="nfn">Not for navigation</strong> | ${BASEMAP_CREDIT} | <a href="#sources">Other sources</a>`;

/** How long the attribution stays expanded at start if the user doesn't move the map. */
const ATTRIBUTION_SHOW_MS = 3000;

/** MapLibre opens the compact attribution at start and folds it only on a drag. Fold it once, on the
 * user's first pan or zoom of any kind or after `ms`; if they open it themselves first, leave it open. */
function autoHideAttribution(map: MlMap, ms: number) {
  const el = map.getContainer().querySelector<HTMLElement>(".maplibregl-ctrl-attrib");
  if (!el) return;
  const stop = () => {
    clearTimeout(timer);
    map.off("movestart", onMove);
  };
  const hide = () => {
    stop();
    el.classList.remove("maplibregl-compact-show");
  };
  // Any move after load: the initial fit happens before it, and MapLibre 6's wheel zoom fires
  // movestart without an originalEvent, so that can't tell user moves apart.
  const onMove = () => hide();
  const timer = setTimeout(hide, ms);
  map.once("load", () => map.on("movestart", onMove));
  el.querySelector("summary")?.addEventListener("click", stop, { once: true });
}

const toLngLat = (p: { lat: number; lon: number }) => new LngLat(p.lon, p.lat);

/** Scale bar in nautical miles, yards when zoomed in (MapLibre's own ScaleControl has no yards). */
function scaleControl(): IControl {
  // The shortest bar, half of it, still holds its label; on a phone it stays clear of the Record button.
  const maxPx = innerWidth <= 640 ? 110 : 140;
  const el = document.createElement("div");
  el.className = "maplibregl-ctrl maplibregl-ctrl-scale";
  let map: MlMap | undefined;
  const update = () => {
    if (!map) return;
    const { clientWidth: w, clientHeight: h } = map.getContainer();
    const left = map.unproject([(w - maxPx) / 2, h / 2]);
    const bar = scaleBar(left.distanceTo(map.unproject([(w + maxPx) / 2, h / 2])), maxPx);
    el.style.width = `${bar.px}px`;
    el.textContent = bar.text;
  };
  return {
    onAdd(m) {
      map = m;
      map.on("move", update);
      update();
      return el;
    },
    onRemove() {
      map?.off("move", update);
      map = undefined;
      el.remove();
    },
  };
}

const ICON_LAYERS = svg('<path d="M10 2.5l7.5 4.2L10 10.9 2.5 6.7zM2.5 10.2l7.5 4.2 7.5-4.2M2.5 13.6l7.5 4.2 7.5-4.2"/>');
const ICON_SAVE_HERE = svg('<path d="M10 18s5.5-5.6 5.5-10a5.5 5.5 0 0 0-11 0c0 4.4 5.5 10 5.5 10zM10 5.4v5.2M7.4 8h5.2"/>');
/** A list, of a pin and a track: the library, not a button that drops a pin. */
const ICON_LIBRARY = svg('<path d="M4.7 9.2S7.4 6.6 7.4 4.5a2.7 2.7 0 0 0-5.4 0c0 2.1 2.7 4.7 2.7 4.7zM1.8 17c.4-3.6 2.6-3.6 2.9-1.8s2.6 1.6 2.9-2M11 5.5h7.2M11 15h7.2"/>');

/** A group of buttons on the right edge: [name, icon, action]. */
function toolbar(items: [string, string, () => void][]): IControl {
  const el = h("div", { className: "maplibregl-ctrl maplibregl-ctrl-group tools" });
  for (const [name, icon, action] of items) {
    const b = button("", action);
    b.innerHTML = icon;
    b.title = b.ariaLabel = name;
    el.append(b);
  }
  return { onAdd: () => el, onRemove: () => el.remove() };
}

/** Set once the map has loaded; taps before that only read the depth. */
interface Tools {
  marks?: Marks;
  measure?: Measure;
  water?: WaterView;
}

/** Tap → a crosshair on the exact spot (or on the mark tapped) and the readout for it, with what can be
 * done there; × or Escape clears both. While measuring, taps add points instead. */
function wireReadout(map: MlMap, depths: Depths, tools: Tools) {
  const out = document.getElementById("readout")!;
  const body = document.getElementById("readout-body")!;
  const actions = document.getElementById("readout-actions")!;
  const el = document.createElement("div");
  el.className = "tap-mark";
  const mark = new Marker({ element: el }); // centred on the point
  let tap = 0; // the latest tap; an answer for an older or dismissed one is dropped
  const dismiss = () => {
    tap++;
    mark.remove();
    out.hidden = true;
    tools.marks?.opened(null);
  };
  const measure = (from: LngLat) => {
    dismiss();
    tools.measure?.start(from);
  };
  const share = (at: LngLat) => {
    const { lat, lng: lon } = map.getCenter().wrap();
    const pin = { lat: at.lat, lon: at.wrap().lng };
    openShare(viewLink(location.origin + location.pathname, { center: { lat, lon }, zoom: map.getZoom(), pin, land: landShown(), off: layersOff(), ...tools.water?.shown() }));
  };
  const show = (at: LngLat) => {
    const id = ++tap;
    const saved = tools.marks?.at(map.project(at)) ?? null;
    tools.marks?.opened(saved?.id ?? null);
    const ll = saved ? new LngLat(saved.lon, saved.lat) : at;
    mark.setLngLat(ll).addTo(map);
    // Everything but the depth is known now: show it at once, the depth when its tile is in.
    const line = h("div", {}, `Depth … · ${formatLatLon(ll.lat, ll.lng)}`);
    void depthText(map, depths, ll)
      .catch((e: unknown) => {
        console.error(e);
        return "Couldn't load the depth";
      })
      .then((depth) => {
        if (id === tap) line.textContent = `${depth} · ${formatLatLon(ll.lat, ll.lng)}`;
      });
    const note = saved?.note ? [h("div", { className: "nav note" }, saved.note)] : [];
    const saving = saved && tools.marks?.justSaved(saved);
    const made = saved && !saving ? dateOf(saved) : ""; // one just saved has its time in a line of its own
    const name = saved ? [h("div", { className: "nav saved" }, tools.marks!.badge(saved), h("span", {}, h("b", {}, saved.name), made && ` · ${made}`))] : [];
    const found = () => [...(tools.water && !onLand(map, ll) ? tools.water.lines(ll) : []), ...confidenceNote(map, ll), ...name, ...(saving ? [saving.line] : []), ...note, ...(tools.marks?.tracksAt(map.project(ll)) ?? []), ...navaidLines(map, ll), ...mpaLines(map, ll)];
    let shown = found();
    body.replaceChildren(line, ...shown);
    // Tapped before all of it was in: a hazard or protected area must not stay unsaid.
    const lookAgain = () =>
      setTimeout(() => {
        if (id !== tap) return;
        const loading = !answersLoaded(map) || tools.water?.loading();
        const now = map.getBounds().contains(ll) ? found() : [];
        const text = (els: HTMLElement[]) => els.map((e) => e.textContent).join("\n");
        if (now.length >= shown.length && text(now) !== text(shown)) body.replaceChildren(line, ...(shown = now));
        if (loading) lookAgain(); // else that was the last look, with everything drawn
      }, 700);
    if (!answersLoaded(map) || tools.water?.loading()) lookAgain();
    const { marks } = tools;
    if (saving) actions.replaceChildren(button("Edit mark", () => marks?.edit(saved)), saving.undo);
    else actions.replaceChildren(
      ...(marks ? [button(saved ? "Edit mark" : "Save mark", () => marks.edit(saved ?? ll))] : []),
      ...(tools.measure ? [button("Measure", () => measure(ll))] : []),
      button("Sun, weather", () => openSun(ll.lat, ll.lng)),
      button("Share", () => share(ll)),
    );
    out.hidden = false;
    // A tap low on the map can land under the readout: slide the map up until the mark clears it.
    const a = el.getBoundingClientRect();
    const b = out.getBoundingClientRect();
    if (a.right > b.left && a.left < b.right && a.bottom > b.top && a.top < b.bottom) {
      map.panBy([0, a.bottom - b.top + 8], {}, { here: true }); // goes on following the boat
    }
  };
  map.on("click", (ev: { lngLat: LngLat }) => {
    if (sheetOpen()) closeSheet();
    else if (tools.measure?.active()) tools.measure.add(ev.lngLat);
    else show(ev.lngLat);
  });
  out.append(closeButton("Close", dismiss));
  document.addEventListener("keydown", (ev) => {
    if (ev.key !== "Escape") return;
    const info = map.getContainer().querySelector(".maplibregl-ctrl-attrib.maplibregl-compact-show");
    if (sheetOpen()) closeSheet();
    else if (info) info.classList.remove("maplibregl-compact-show"); // as MapLibre folds it
    else if (tools.measure?.active()) tools.measure.stop();
    else dismiss();
  });
  /** Mark a spot, and show its readout once its tiles are drawn (the readout looks at them). */
  const showWhenDrawn = (ll: LngLat) => {
    dismiss();
    const id = tap;
    mark.setLngLat(ll).addTo(map);
    const ready = () => {
      clearTimeout(timer);
      map.off("idle", ready);
      if (id === tap) show(ll);
    };
    const timer = setTimeout(ready, 4000); // slow connection: the depth is worth more than the wait
    map.on("idle", ready);
  };
  return {
    show,
    showWhenDrawn,
    dismiss,
    /** Something that isn't about a spot: a track. */
    card(lines: Node[], buttons: HTMLButtonElement[]) {
      tools.measure?.stop();
      dismiss();
      body.replaceChildren(...lines);
      actions.replaceChildren(...buttons);
      out.hidden = false;
    },
    goTo(ll: LngLat) {
      tools.measure?.stop();
      showWhenDrawn(ll);
      map.jumpTo({ center: ll, zoom: Math.max(map.getZoom(), 13) });
    },
  };
}

/** Whether what the readout looks up on the map is in. */
function answersLoaded(map: MlMap): boolean {
  return !missing.has("mpa") && ["land", "confidence", "navaids", "mpa"].every((s) => !map.getSource(s) || map.isSourceLoaded(s));
}

const onLand = (map: MlMap, ll: LngLat) => map.queryRenderedFeatures(map.project(ll), { layers: ["fishtopo-land"] }).length > 0;

/** Depth at a tapped point, or why there is none. */
async function depthText(map: MlMap, depths: Depths, ll: LngLat): Promise<string> {
  // Asked now, while the spot is on screen, and again at the end: our land may have come in meanwhile.
  if (map.getLayer("fishtopo-land") && onLand(map, ll)) return "Land";
  const elev = await depths(ll);
  if (onLand(map, ll)) return "Land";
  return elev === null ? "No depth data here" : formatDepth(elev);
}

/** The depth under the boat, wherever the map is; null on land, without data, or if it can't be loaded. */
async function depthBelow(depths: Depths, groundAt: ReturnType<typeof groundReader>, ll: LngLat): Promise<number | null> {
  if ((await groundAt({ lon: ll.lng, lat: ll.lat })) === "land") return null;
  const elev = await depths(ll).catch(() => null);
  return elev === null || elev >= LAND_M ? null : elev;
}

/** One line per hazard or aid near the tap (icons are small: within 14 px), at most four. */
function navaidLines(map: MlMap, ll: LngLat): HTMLElement[] {
  const layers = ["navaids-icon", "navaids-area-fill", "navaids-area-line"].filter(
    (id) => map.getLayer(id) && map.getLayoutProperty(id, "visibility") !== "none",
  );
  if (!layers.length) return [];
  const p = map.project(ll);
  const r = 14;
  const hits = map.queryRenderedFeatures(
    [
      [p.x - r, p.y - r],
      [p.x + r, p.y + r],
    ],
    { layers },
  );
  const texts = [...new Set(hits.map((f) => describeNavaid(f.properties as NavaidProps)))].slice(0, 4);
  return texts.map((t) => {
    const div = document.createElement("div");
    div.className = "nav";
    div.textContent = t;
    return div;
  });
}

/** Each protected area under the tap (an SMRMA's rules unfolded: all it has is a ban on take): name, what may be taken, its commercial and other rules folded away, a link to CDFW. */
function mpaLines(map: MlMap, ll: LngLat): HTMLElement[] {
  if (!map.getLayer("mpa-fill") || map.getLayoutProperty("mpa-fill", "visibility") === "none") return [];
  // Silence would read as "no protected area here".
  if (missing.has("mpa")) return [h("div", { className: "nav" }, "Protected areas haven't loaded yet")];
  const hits = map.queryRenderedFeatures(map.project(ll), { layers: ["mpa-fill"] });
  const seen = new Set<string>();
  return hits.flatMap((f) => {
    const p = f.properties as MpaProps;
    if (seen.has(p.name)) return []; // a polygon cut by tile edges can come back more than once
    seen.add(p.name);
    const rules = mpaRules(p);
    const list = (items: string[]) => h("ul", {}, ...items.map((t) => h("li", {}, t)));
    const terms = (notes: string[]) => notes.map((t) => h("div", { className: "term" }, t));
    const intro = p.allowed?.length && rules ? allowedIntro(p.type) : typeInfo(p.type).meaning;
    const { href, text } = rulesLink(p);
    const link = h("a", { href, target: "_blank", rel: "noopener" }, text);
    return [
      h(
        "div",
        { className: "mpa" },
        h("b", {}, p.label),
        ` · ${intro}`,
        ...(rules?.allowed.items.length ? [list(rules.allowed.items), ...terms(rules.allowed.notes)] : []),
        ...(rules?.commercial.items.length
          ? [h("details", {}, h("summary", {}, "Commercial take"), list(rules.commercial.items), ...terms(rules.commercial.notes.filter((t) => !rules.allowed.notes.includes(t))))]
          : []),
        ...(rules?.other.length
          ? [h("details", { open: p.type === "SMRMA" }, h("summary", {}, ["Special Closure", "GEA", "SMRMA"].includes(p.type) ? "Restrictions" : "Other rules here"), list(rules.other))]
          : []),
        h("div", { className: "term" }, ...(rules ? [`Checked ${rules.checked}. `] : []), link),
      ),
    ];
  });
}

// The link in the info popup, which MapLibre redraws.
document.addEventListener("click", (ev) => {
  if (!(ev.target as Element).closest?.('a[href="#sources"]')) return;
  ev.preventDefault();
  openAbout(true);
});
fillScreen();
showNotice(!location.hash.startsWith("#live="));
main().catch((err: unknown) => {
  const div = document.createElement("div");
  div.style.cssText = "position:fixed;inset:auto 1rem 1rem 1rem;padding:.75rem;background:#fff;border:1px solid #c33;font:14px system-ui;z-index:10";
  div.append(String(err instanceof Error ? err.message : err), " ", button("Try again", () => location.reload(), "again"));
  document.body.append(div);
  throw err;
});
