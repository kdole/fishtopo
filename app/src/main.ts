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
import { colorReliefExpression, decodeTerrarium, formatDepth, parseRamp } from "./lib/depth";
import "./style.css";

const BASEMAP = "https://tiles.openfreemap.org/styles/positron"; // ADR-013
/** Region (pipeline/config.yaml): `?region=<name>` overrides; pedro-point is the small test region. */
const REGION = new URLSearchParams(location.search).get("region") ?? "pacifica-hmb";

interface Manifest {
  region: string;
  bbox: [number, number, number, number];
  min_zoom: number;
  max_zoom: number;
  layers: Record<string, string>;
  dem: { encoding: "terrarium"; format: string; max_zoom: number };
  attribution: string;
}

/** Data base URL: `?data=<url>` overrides; default is the dev server's /data/ (pipeline/data/out). */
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
  const res = await fetch(base + "manifest.json");
  // A missing region gets the dev server's index.html (200, text/html), not a 404.
  if (!res.ok || !res.headers.get("content-type")?.includes("json")) {
    throw new Error(`Region "${REGION}" has no tiles at ${base}: build it with \`fishtopo build --region ${REGION}\`, or pick another with ?region=`);
  }
  const manifest = (await res.json()) as Manifest;
  const url = (k: string) => base + manifest.layers[k];
  const dem = new PMTiles(url("bathy-dem"));
  protocol.add(dem);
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
    addLayers(map, manifest, url, bands);
    wirePanel(map);
    renderLegend(bands);
  });
  map.on("click", (ev: { lngLat: LngLat }) => void showDepth(map, dem, manifest, ev.lngLat));
}

function addLayers(map: MlMap, m: Manifest, url: (k: string) => string, bands: ReturnType<typeof parseRamp>) {
  const bg = (map.getPaintProperty("background", "background-color") as string) ?? "rgb(242,243,240)";
  // Insert right above the base map's water, below its land use, roads and labels.
  const layers = map.getStyle().layers;
  const waterIdx = layers.findIndex((l) => l.id === "water");
  const before = layers[waterIdx + 1]?.id;

  map.addSource("relief", {
    type: "raster",
    url: `pmtiles://${url("bathy-relief")}`,
    tileSize: 256,
  });
  // z18 relief only where the data has 1 m cells (ADR-025): a separate file drawn over the z17 relief, which
  // shows through where it has no tile (a missing tile in one source would draw as a hole instead).
  const hd = "bathy-relief-hd" in m.layers;
  if (hd) {
    map.addSource("relief-hd", {
      type: "raster",
      url: `pmtiles://${url("bathy-relief-hd")}`,
      tileSize: 256,
    });
  }
  map.addSource("dem", {
    type: "raster-dem",
    url: `pmtiles://${url("bathy-dem")}`,
    tileSize: 256,
    encoding: "terrarium",
  });
  map.addSource("contours", { type: "vector", url: `pmtiles://${url("contours")}` });
  map.addSource("land", { type: "geojson", data: url("land") });
  // Outside the region the tiles have no data (DEM tiles decode it as 0 m): cover it with the base map's water.
  const [w, s, e, n] = m.bbox;
  map.addSource("outside", {
    type: "geojson",
    data: {
      type: "Feature",
      properties: {},
      geometry: {
        type: "Polygon",
        coordinates: [
          [[-180, -85], [180, -85], [180, 85], [-180, 85], [-180, -85]],
          [[w, s], [w, n], [e, n], [e, s], [w, s]],
        ],
      },
    },
  });
  const water = (map.getPaintProperty("water", "fill-color") as string) ?? "rgb(194,200,202)";

  const add: LayerSpecification[] = [
    { id: "relief-baked", type: "raster", source: "relief", paint: { "raster-resampling": "linear" } },
    ...(hd
      ? [
          {
            id: "relief-baked-hd",
            type: "raster",
            source: "relief-hd",
            paint: { "raster-resampling": "linear" },
          } as LayerSpecification,
        ]
      : []),
    {
      id: "relief-device-color",
      type: "color-relief",
      source: "dem",
      layout: { visibility: "none" },
      paint: { "color-relief-color": colorReliefExpression(bands) as never },
    },
    {
      id: "relief-device-shade",
      type: "hillshade",
      source: "dem",
      layout: { visibility: "none" },
      paint: {
        // Same single light as the pre-rendered relief (NE, ADR-023).
        "hillshade-method": "basic",
        "hillshade-illumination-direction": 45,
        "hillshade-illumination-altitude": 35,
        "hillshade-illumination-anchor": "map",
        "hillshade-exaggeration": ["interpolate", ["linear"], ["zoom"], 12, 1, 16, 0.85],
        "hillshade-shadow-color": "rgba(20,20,25,0.85)", // neutral: the bands carry the hue (ADR-023)
        "hillshade-highlight-color": "rgba(255,255,255,0.5)",
      } as never,
    },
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
  ];
  for (const l of add) map.addLayer(l, before);
}

function setVis(map: MlMap, ids: string[], on: boolean) {
  for (const id of ids) if (map.getLayer(id)) map.setLayoutProperty(id, "visibility", on ? "visible" : "none");
}

function wirePanel(map: MlMap) {
  const relief = document.getElementById("t-relief") as HTMLInputElement;
  const contours = document.getElementById("t-contours") as HTMLInputElement;
  const modeInputs = [...document.querySelectorAll<HTMLInputElement>('input[name="mode"]')];
  const apply = () => {
    const mode = modeInputs.find((i) => i.checked)?.value ?? "baked";
    setVis(map, ["relief-baked", "relief-baked-hd"], relief.checked && mode === "baked");
    setVis(map, ["relief-device-color", "relief-device-shade"], relief.checked && mode === "device");
    setVis(map, ["contours-line", "contours-label"], contours.checked);
  };
  for (const el of [relief, contours, ...modeInputs]) el.addEventListener("change", apply);
  apply();
}

function renderLegend(bands: ReturnType<typeof parseRamp>) {
  const el = document.getElementById("legend")!;
  const shown = bands.filter((b) => [0, 10, 20, 30, 50, 100, 200, 300].includes(b.toFt));
  el.innerHTML = shown
    .map((b) => `<span style="background:rgb(${b.rgb.join(",")})">${b.toFt}</span>`)
    .join("") + '<span class="unit">ft</span>';
}

/** Tap → depth from the DEM tiles at their max zoom. */
async function showDepth(map: MlMap, dem: PMTiles, m: Manifest, ll: LngLat) {
  const out = document.getElementById("readout")!;
  const z = m.dem.max_zoom;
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
  out.textContent = `${text} · ${ll.lat.toFixed(5)}, ${ll.lng.toFixed(5)}`;
  out.hidden = false;
}

main().catch((err: unknown) => {
  const div = document.createElement("div");
  div.style.cssText = "position:fixed;inset:auto 1rem 1rem 1rem;padding:.75rem;background:#fff;border:1px solid #c33;font:14px system-ui;z-index:10";
  div.textContent = String(err instanceof Error ? err.message : err);
  document.body.append(div);
  throw err;
});
