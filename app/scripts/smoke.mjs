// Browser smoke test against a running dev server (`npm run dev`): the map loads, the bathymetry
// layers render, a tap on the water shows a depth, and nothing errors. Optionally saves screenshots.
//   node scripts/smoke.mjs [--url http://localhost:5173/] [--screenshot out.png] [--device] [--zoom 15]
import { parseArgs } from "node:util";
import { chromium } from "playwright";

const { values: o } = parseArgs({
  options: {
    url: { type: "string", default: "http://localhost:5173/" },
    screenshot: { type: "string" },
    device: { type: "boolean", default: false }, // also screenshot the drawn-on-device mode
    zoom: { type: "string" },
    center: { type: "string" }, // "lon,lat"
    width: { type: "string", default: "900" },
    height: { type: "string", default: "900" },
  },
});

const browser = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
const page = await browser.newPage({ viewport: { width: +o.width, height: +o.height } });
const errors = [];
page.on("pageerror", (e) => errors.push(String(e)));
page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
page.on("requestfailed", (r) => {
  const why = r.failure()?.errorText ?? "";
  if (!why.includes("ERR_ABORTED")) errors.push(`request failed: ${r.url()} ${why}`); // aborts = cancelled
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

// Tap the water ~1 km west of Linda Mar.
const pt = await page.evaluate(() => window.__fishtopoMap.project([-122.515, 37.6]));
await page.mouse.click(pt.x, pt.y);
await page.waitForFunction(() => !document.getElementById("readout").hidden, null, { timeout: 10_000 });
const readout = await page.textContent("#readout");
console.log("readout:", readout);
if (!/ft \(MLLW\)/.test(readout)) errors.push(`unexpected readout: ${readout}`);

if (o.screenshot) await page.screenshot({ path: o.screenshot });
if (o.device) {
  await page.check('input[name="mode"][value="device"]');
  await idle();
  await page.screenshot({ path: o.screenshot.replace(/\.png$/, "-device.png") });
}
await browser.close();
if (errors.length) {
  console.error("FAIL\n" + errors.join("\n"));
  process.exit(1);
}
console.log("ok");
