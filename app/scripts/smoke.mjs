// Browser smoke test against a running dev server (`npm run dev`): the map loads, the bathymetry
// layers render, a tap on the water shows a depth, and nothing errors. Optionally saves screenshots.
//   node scripts/smoke.mjs [--url http://localhost:5173/] [--screenshot out.png] [--zoom 15] [--center lon,lat]
//     [--browser webkit]   (Safari's engine: `npx playwright install webkit` once)
//     [--tap lon,lat]      (where to tap; default west of Linda Mar. Keep it on screen, clear of the panel)
import { parseArgs } from "node:util";
import { chromium, webkit } from "playwright";

const { values: o } = parseArgs({
  options: {
    url: { type: "string", default: "http://localhost:5173/" },
    screenshot: { type: "string" },
    zoom: { type: "string" },
    center: { type: "string" }, // "lon,lat"
    tap: { type: "string", default: "-122.515,37.6" }, // "lon,lat"
    width: { type: "string", default: "900" },
    height: { type: "string", default: "900" },
    browser: { type: "string", default: "chromium" },
  },
});

const browser =
  o.browser === "webkit"
    ? await webkit.launch()
    : await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
const page = await browser.newPage({ viewport: { width: +o.width, height: +o.height } });
const errors = [];
page.on("pageerror", (e) => errors.push(String(e)));
page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
page.on("requestfailed", (r) => {
  const why = r.failure()?.errorText ?? "";
  // Aborted tile requests (MapLibre cancels tiles that leave the view): Chromium says ERR_ABORTED, WebKit "cancelled".
  if (!why.includes("ERR_ABORTED") && why !== "cancelled") errors.push(`request failed: ${r.url()} ${why}`);
});

await page.goto(o.url);
await page.waitForFunction(() => document.querySelector(".maplibregl-canvas"), null, { timeout: 30_000 });
// Expose the map for the test via the canvas container's internal handle.
await page.waitForTimeout(500);
const idle = () =>
  page.evaluate(
    () =>
      new Promise((res) => {
        const m = window.__fishtopoMap;
        if (!m) return res(false);
        if (m.loaded() && m.areTilesLoaded()) return res(true);
        m.once("idle", () => res(true));
      }),
  );
await page
  .waitForFunction(() => window.__fishtopoMap?.getLayer("relief-baked"), null, { timeout: 30_000 })
  .catch((e) => {
    console.error("FAIL: bathymetry layers never added\n" + errors.join("\n"));
    throw e;
  });
if (o.zoom || o.center) {
  await page.evaluate(
    ([z, c]) => {
      const m = window.__fishtopoMap;
      m.jumpTo({ zoom: z ? +z : m.getZoom(), center: c ? c.split(",").map(Number) : m.getCenter() });
    },
    [o.zoom, o.center],
  );
}
await idle();

// Tap the water (default ~1 km west of Linda Mar).
const pt = await page.evaluate((t) => window.__fishtopoMap.project(t.split(",").map(Number)), o.tap);
await page.mouse.click(pt.x, pt.y);
await page.waitForFunction(() => !document.getElementById("readout").hidden, null, { timeout: 10_000 });
const readout = await page.textContent("#readout");
console.log("readout:", readout);
if (!/ft \(MLLW\)/.test(readout)) errors.push(`unexpected readout: ${readout}`);

if (o.screenshot) await page.screenshot({ path: o.screenshot });
await browser.close();
if (errors.length) {
  console.error("FAIL\n" + errors.join("\n"));
  process.exit(1);
}
console.log("ok");
