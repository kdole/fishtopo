// Browser smoke test against a running dev server (`npm run dev`): the map loads, the bathymetry
// layers render, a tap on the water shows a depth, and nothing errors. Optionally saves screenshots.
//   node scripts/smoke.mjs [--url http://localhost:5173/] [--screenshot out.png] [--zoom 15] [--center lon,lat]
//     [--browser webkit]   (Safari's engine: `npx playwright install webkit` once)
//     [--tap lon,lat]      (where to tap; default west of Linda Mar. Keep it on screen, clear of the buttons)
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

await page.addInitScript(() => localStorage.setItem("fishtopo.notice", "1")); // the first-visit notice, answered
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
// The readout opens at once; the depth in it ("Depth …") follows.
const hasDepth = () => !document.getElementById("readout").hidden && !document.getElementById("readout-body").textContent.startsWith("Depth …");
await page.waitForFunction(hasDepth, null, { timeout: 10_000 });
const readout = await page.textContent("#readout-body");
console.log("readout:", readout);
if (!/\d ft · /.test(readout)) errors.push(`unexpected readout: ${readout}`);
// The mark sits on the tapped point (compared in lon/lat's screen position: the map may have slid up).
const off = await page.evaluate((p) => {
  const r = document.querySelector(".tap-mark").getBoundingClientRect();
  const q = window.__fishtopoMap.project(p.split(",").map(Number));
  return Math.hypot(r.x + r.width / 2 - q.x, r.y + r.height / 2 - q.y);
}, o.tap);
if (off > 1.5) errors.push(`tap mark is ${off.toFixed(1)} px off the tapped point`);

if (o.screenshot) await page.screenshot({ path: o.screenshot });

await page.click("#readout .close");
if ((await page.isVisible("#readout")) || (await page.$(".tap-mark"))) errors.push("× didn't clear the readout and mark");

// A tap where the readout appears: the map slides so the mark isn't hidden under it.
// (Once the attribution has folded: on a phone it covers that spot for the first seconds.)
await page.waitForFunction(() => !document.querySelector(".maplibregl-compact-show"), null, { timeout: 10_000 });
await page.mouse.click(+o.width / 2, +o.height - 80);
await page.waitForFunction(() => !document.getElementById("readout").hidden, null, { timeout: 10_000 });
await page
  .waitForFunction(
    () =>
      document.querySelector(".tap-mark").getBoundingClientRect().bottom <=
      document.getElementById("readout").getBoundingClientRect().top,
    null,
    { timeout: 5_000 },
  )
  .catch(() => errors.push("tap mark stays hidden under the readout"));
await page.keyboard.press("Escape");
if ((await page.isVisible("#readout")) || (await page.$(".tap-mark"))) errors.push("Escape didn't clear the readout and mark");

// Low-confidence depths (ADR-073): the chart-sounding shallows inside Duxbury Reef are hatched and say so on tap; the surveyed reef isn't.
if (await page.evaluate(() => !!window.__fishtopoMap.getLayer("confidence-hatch"))) {
  const was = await page.evaluate(() => [window.__fishtopoMap.getCenter().toArray(), window.__fishtopoMap.getZoom()]);
  await page.evaluate(() => window.__fishtopoMap.jumpTo({ center: [-122.7, 37.888], zoom: 13.6 }));
  await idle();
  for (const [at, low] of [[[-122.6915, 37.89], true], [[-122.705, 37.8825], false]]) {
    const { x, y, hatched } = await page.evaluate((ll) => {
      const p = window.__fishtopoMap.project(ll);
      return { x: p.x, y: p.y, hatched: window.__fishtopoMap.queryRenderedFeatures(p, { layers: ["confidence-hatch"] }).length > 0 };
    }, at);
    await page.mouse.click(x, y);
    await page.waitForFunction(hasDepth, null, { timeout: 10_000 });
    const said = (await page.textContent("#readout-body")).includes("Low confidence");
    if (hatched !== low || said !== low) errors.push(`low confidence at ${at}: hatched ${hatched}, said ${said}, expected ${low}`);
    await page.keyboard.press("Escape");
  }
  await page.evaluate(([center, zoom]) => window.__fishtopoMap.jumpTo({ center, zoom }), was);
  await idle();
}

// Land map (ADR-050): topo first, each option switches and draws, and the choice survives a reload.
const landLayers = () =>
  page.evaluate(() => {
    const m = window.__fishtopoMap;
    return ["land-topo", "land-photo"].filter((id) => m.getLayer(id) && m.getLayoutProperty(id, "visibility") !== "none").join();
  });
await page.click('button[title="Layers"]');
if (await page.waitForSelector("#land-switch", { timeout: 10_000 }).catch(() => null)) {
  if ((await landLayers()) !== "land-topo") errors.push(`land map starts as "${await landLayers()}", not topo`);
  for (const [name, want] of [["Photo", "land-photo"], ["Topo", "land-topo"], ["Plain", ""]]) {
    await page.getByRole("button", { name, exact: true }).click();
    await idle();
    if ((await landLayers()) !== want) errors.push(`land map: ${name} shows "${await landLayers()}"`);
  }
  await page.reload();
  await page.waitForFunction(() => window.__fishtopoMap?.getLayer("marks"), null, { timeout: 30_000 });
  if ((await landLayers()) !== "") errors.push("land map: the choice didn't survive a reload");
} else errors.push("no land map switch");
await browser.close();
if (errors.length) {
  console.error("FAIL\n" + errors.join("\n"));
  process.exit(1);
}
console.log("ok");
