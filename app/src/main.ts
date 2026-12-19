import {
  addProtocol,
  GeolocateControl,
  type LayerSpecification,
  type LngLat,
  Map as MlMap,
  NavigationControl,
  ScaleControl,
  setWorkerUrl,
} from "maplibre-gl";
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?url";
import "maplibre-gl/dist/maplibre-gl.css";
import { PMTiles, Protocol } from "pmtiles";
import rampText from "../../styles/ramps/depth-ft.txt?raw";
import { decodeTerrarium, formatDepth, parseRamp } from "./lib/depth";
import { colorExpression, MPA_LEGEND, type MpaProps, rulesUrl, typeInfo } from "./lib/mpa";
import { mapZoomForTiles, reliefTileSize } from "./lib/zoom";
import "./style.css";

const BASEMAP = "https://tiles.openfreemap.org/styles/positron"; // ADR-013
/** Region (pipeline/config.yaml): `?region=<name>` overrides; pedro-point is the small test region. */
const REGION = new URLSearchParams(location.search).get("region") ?? "duxbury-pigeonpt";

interface Manifest {
  region: string;
  bbox: [number, number, number, number];
  /** Region polygon (lon/lat ring, clockwise), if the region is one (ADR-020); else the bbox is the region. */
  polygon?: [number, number][] | null;
  min_zoom: number;
  max_zoom: number;
  layers: Record<string, string>;
  /** Relief tiles exist everywhere up to full_zoom, then only where the data is fine enough (ADR-031). */
  relief?: { full_zoom: number; max_zoom: number } | null;
  dem: { encoding: "terrarium"; format: string; zoom: number };
  attribution: string;
}

/** Data base URL: `?data=<url>` overrides; else VITE_DATA_URL (production: R2, `.env.production`, ADR-042);
 * else the dev server's /data/ (pipeline/data/out). Either way `<base><region>/manifest.json` lists the files. */
function dataBase(): string {
  const q = new URLSearchParams(location.search).get("data");
  const base = q ?? import.meta.env.VITE_DATA_URL ?? "/data/";
  return new URL(`${REGION}/`, new URL(base.endsWith("/") ? base : base + "/", location.href)).href;
}

setWorkerUrl(workerUrl); // MapLibre 6 runs its worker as a separate module; Vite must ship it as an asset
const protocol = new Protocol();
addProtocol("pmtiles", protocol.tile);

async function main() {
  const base = dataBase();
  // A plain GET: cache modes like "no-cache" make Safari add a Cache-Control request header, which
  // needs a CORS preflight that R2 refuses ("Load failed"). The published manifest's own max-age=60
  // (ADR-042) is what lets a new build show.
  const manifestUrl = base + "manifest.json";
  const res = await fetch(manifestUrl).catch((e: unknown) => {
    throw new Error(`Couldn't load ${manifestUrl}: ${e instanceof Error ? e.message : String(e)}`);
  });
  // A missing region gets the dev server's index.html (200, text/html), not a 404.
  if (!res.ok || !res.headers.get("content-type")?.includes("json")) {
    throw new Error(
      import.meta.env.DEV
        ? `Region "${REGION}" has no tiles at ${base}: build it with \`fishtopo build --region ${REGION}\`, or pick another with ?region=`
        : `Region "${REGION}" isn't published (${base}): pick another with ?region=`,
    );
  }
  const manifest = (await res.json()) as Manifest;
  const url = (k: string) => base + manifest.layers[k];
  const dem = new PMTiles(url("bathy-dem")); // one zoom, read directly for tap-for-depth (ADR-026)
  const bands = parseRamp(rampText);

  const [w, s, e, n] = manifest.bbox;
  const map = new MlMap({
    container: "map",
    style: BASEMAP,
    bounds: [w, s, e, n],
    fitBoundsOptions: { padding: 20 },
    maxPitch: 0,
    dragRotate: false,
    touchPitch: false,
    attributionControl: { compact: true, customAttribution: manifest.attribution },
  });
  (window as unknown as { __fishtopoMap: MlMap }).__fishtopoMap = map; // for scripts/smoke.mjs
  map.touchZoomRotate.disableRotation();
  map.keyboard.disableRotation();
  map.addControl(new NavigationControl({ showCompass: false }), "top-right");
  map.addControl(new ScaleControl({ unit: "nautical" }), "bottom-left");
  map.addControl(new ScaleControl({ unit: "imperial" }), "bottom-left");
  map.addControl(
    new GeolocateControl({ positionOptions: { enableHighAccuracy: true }, trackUserLocation: true }),
    "top-right",
  );

  map.on("load", () => {
    addLayers(map, manifest, url);
    wirePanel(map, "mpa" in manifest.layers);
    renderLegend(bands);
  });
  map.on("click", (ev: { lngLat: LngLat }) => void showDepth(map, dem, manifest, ev.lngLat));
}

function addLayers(map: MlMap, m: Manifest, url: (k: string) => string) {
  const bg = (map.getPaintProperty("background", "background-color") as string) ?? "rgb(242,243,240)";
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
            minzoom: 9,
            // closures are small (rocks, haul-outs) with long names: labelled only from z13
            filter: ["all", ["==", ["geometry-type"], "Point"], ["any", ["!", isClosure], [">=", ["zoom"], 13]]],
            layout: {
              "text-field": ["get", "label"],
              "text-size": ["interpolate", ["linear"], ["zoom"], 9, 11, 14, 13],
              "text-font": ["Noto Sans Bold"],
              "text-max-width": 8,
            },
            paint: { "text-color": mpaColor, "text-halo-color": "rgba(255,255,255,0.9)", "text-halo-width": 1.5 },
          },
        ]
      : []) as unknown as LayerSpecification[]),
  ];
  for (const l of add) map.addLayer(l, before);
}

function setVis(map: MlMap, ids: string[], on: boolean) {
  for (const id of ids) if (map.getLayer(id)) map.setLayoutProperty(id, "visibility", on ? "visible" : "none");
}

const MPA_LAYERS = ["mpa-fill", "mpa-line", "mpa-line-closure", "mpa-label"];

function wirePanel(map: MlMap, hasMpa: boolean) {
  const relief = document.getElementById("t-relief") as HTMLInputElement;
  const contours = document.getElementById("t-contours") as HTMLInputElement;
  const mpa = document.getElementById("t-mpa") as HTMLInputElement;
  document.getElementById("mpa-row")!.hidden = !hasMpa;
  document.getElementById("mpa-key")!.innerHTML = MPA_LEGEND.map(
    (k) => `<span><i style="border-color:${k.color};background:${k.color}26"></i>${k.text}</span>`,
  ).join("");
  const apply = () => {
    const ids = map.getStyle().layers.map((l) => l.id).filter((id) => id.startsWith("relief-baked"));
    setVis(map, ids, relief.checked);
    setVis(map, ["contours-line", "contours-label"], contours.checked);
    setVis(map, MPA_LAYERS, mpa.checked);
    document.getElementById("mpa-key")!.hidden = !(hasMpa && mpa.checked);
  };
  for (const el of [relief, contours, mpa]) el.addEventListener("change", apply);
  apply();
}

function renderLegend(bands: ReturnType<typeof parseRamp>) {
  const el = document.getElementById("legend")!;
  const shown = bands.filter((b) => [0, 10, 20, 30, 50, 100, 250, 650, 1000, 2000].includes(b.toFt));
  el.innerHTML = shown
    .map((b) => `<span style="background:rgb(${b.rgb.join(",")})">${b.toFt >= 1000 ? `${b.toFt / 1000}k` : b.toFt}</span>`)
    .join("") + '<span class="unit">ft</span>';
}

/** Tap → depth from the DEM tiles (one zoom: manifest `dem.zoom`). */
async function showDepth(map: MlMap, dem: PMTiles, m: Manifest, ll: LngLat) {
  const out = document.getElementById("readout")!;
  const z = m.dem.zoom;
  const n = 2 ** z;
  const x = ((ll.lng + 180) / 360) * n;
  const latR = (ll.lat * Math.PI) / 180;
  const y = ((1 - Math.asinh(Math.tan(latR)) / Math.PI) / 2) * n;
  const tx = Math.floor(x);
  const ty = Math.floor(y);
  const resp = await dem.getZxy(z, tx, ty);
  const onLand = map.queryRenderedFeatures(map.project(ll), { layers: ["fishtopo-land"] }).length > 0;
  let text = "No depth data here";
  if (resp && !onLand) {
    const bmp = await createImageBitmap(new Blob([resp.data]));
    const c = new OffscreenCanvas(bmp.width, bmp.height);
    const ctx = c.getContext("2d")!;
    ctx.drawImage(bmp, 0, 0);
    const px = Math.min(bmp.width - 1, Math.floor((x - tx) * bmp.width));
    const py = Math.min(bmp.height - 1, Math.floor((y - ty) * bmp.height));
    const [r, g, b] = ctx.getImageData(px, py, 1, 1).data;
    text = formatDepth(decodeTerrarium(r!, g!, b!)) + " (MLLW)";
  } else if (onLand) {
    text = "Land";
  }
  const line = document.createElement("div");
  line.textContent = `${text} · ${ll.lat.toFixed(5)}, ${ll.lng.toFixed(5)}`;
  out.replaceChildren(line, ...mpaLines(map, ll));
  out.hidden = false;
}

/** One line per protected area under the tap: name, what it means, a link to CDFW's rules. */
function mpaLines(map: MlMap, ll: LngLat): HTMLElement[] {
  if (!map.getLayer("mpa-fill") || map.getLayoutProperty("mpa-fill", "visibility") === "none") return [];
  const hits = map.queryRenderedFeatures(map.project(ll), { layers: ["mpa-fill"] });
  const seen = new Set<string>();
  return hits.flatMap((f) => {
    const p = f.properties as MpaProps;
    if (seen.has(p.name)) return []; // a polygon cut by tile edges can come back more than once
    seen.add(p.name);
    const div = document.createElement("div");
    div.className = "mpa";
    const b = document.createElement("b");
    b.textContent = p.label;
    const a = document.createElement("a");
    a.href = rulesUrl(p.study_region);
    a.target = "_blank";
    a.rel = "noopener";
    a.textContent = "Rules";
    div.append(b, ` · ${typeInfo(p.type).meaning} · `, a);
    return [div];
  });
}

main().catch((err: unknown) => {
  const div = document.createElement("div");
  div.style.cssText = "position:fixed;inset:auto 1rem 1rem 1rem;padding:.75rem;background:#fff;border:1px solid #c33;font:14px system-ui;z-index:10";
  div.textContent = String(err instanceof Error ? err.message : err);
  document.body.append(div);
  throw err;
});
