// How long a tap takes to show its depth, on a slowed connection, and the depth-file requests behind it.
//   node scripts/tap-time.mjs [--url https://fishtopo.com/] [--latency 150] [--mbps 5] [--cpu 4]
import { parseArgs } from "node:util";
import { chromium } from "playwright";

const { values: o } = parseArgs({
  options: {
    url: { type: "string", default: "https://fishtopo.com/" },
    latency: { type: "string", default: "150" }, // ms added to every request
    mbps: { type: "string", default: "5" },
    cpu: { type: "string", default: "4" }, // slowdown
  },
});
const browser = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
const page = await browser.newPage({ viewport: { width: 390, height: 750 } });
const cdp = await page.context().newCDPSession(page);
await cdp.send("Network.enable");
await cdp.send("Network.emulateNetworkConditions", {
  offline: false, latency: +o.latency, downloadThroughput: (+o.mbps * 1e6) / 8, uploadThroughput: 1e6 / 8,
});
await cdp.send("Emulation.setCPUThrottlingRate", { rate: +o.cpu });
let reqs = [];
page.on("request", (r) => /bathy-dem/.test(r.url()) && reqs.push(r.headers().range ?? "whole"));
await page.addInitScript(() => localStorage.setItem("fishtopo.notice", "1")); // the first-visit notice, answered
await page.goto(o.url);
await page.waitForFunction(() => window.__fishtopoMap?.getLayer("relief-baked"), null, { timeout: 60_000 });

// [name, lon, lat, zoom, wait for the map to finish first]
const spots = [
  ["first tap, map settled", -122.515, 37.6, 13, true],
  ["30 m away", -122.5153, 37.6, 13, true],
  ["same spot again", -122.5153, 37.6, 13, true],
  ["new area, settled", -121.93, 36.65, 13, true],
  ["new area, still loading", -122.6, 37.75, 13, false],
  ["deep water (coarse)", -123.9, 37.3, 10, true],
];
for (const [name, lon, lat, zoom, settle] of spots) {
  await page.evaluate(([c, z]) => window.__fishtopoMap.jumpTo({ center: c, zoom: z }), [[lon, lat], zoom]);
  if (settle)
    await page.evaluate(() => new Promise((res) => {
      const m = window.__fishtopoMap;
      if (m.loaded() && m.areTilesLoaded()) return res();
      m.once("idle", res);
      setTimeout(res, 20_000);
    }));
  else await page.waitForTimeout(100);
  reqs = [];
  const t = await page.evaluate((c) => new Promise((res) => {
    const m = window.__fishtopoMap, out = document.getElementById("readout"), body = document.getElementById("readout-body");
    const p = m.project(c), el = m.getCanvas(), r = el.getBoundingClientRect();
    const old = body.firstChild;
    const t0 = performance.now();
    let shown = 0;
    const look = () => {
      const now = performance.now() - t0;
      const fresh = !out.hidden && body.firstChild !== old;
      if (fresh && !shown) shown = now;
      if (fresh && / ft ·|^Land|No depth|Couldn't/.test(body.textContent)) return res({ shown, depth: now, text: body.firstChild.textContent });
      if (now > 30_000) return res({ shown, depth: now, text: "TIMEOUT" });
      requestAnimationFrame(look);
    };
    const at = { bubbles: true, clientX: r.x + p.x, clientY: r.y + p.y, button: 0 };
    for (const type of ["mousedown", "mouseup", "click"]) el.dispatchEvent(new MouseEvent(type, at));
    look();
  }), [lon, lat]);
  console.log(`${name.padEnd(26)} readout ${String(Math.round(t.shown)).padStart(5)} ms, depth ${String(Math.round(t.depth)).padStart(5)} ms, ${reqs.length} requests  ${t.text}`);
}
await browser.close();
