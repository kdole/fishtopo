// How many requests a restless phone user makes for map data: a new spot or zoom every 0.6 s for 35 s.
// Prints the total, the busiest 10 s, how many were cancelled and the bytes received, per tile file.
//   node scripts/requests.mjs [--url https://fishtopo.com/] [--modes Photo,Topo]
import { parseArgs } from "node:util";
import { chromium } from "playwright";

const { values: o } = parseArgs({
  options: {
    url: { type: "string", default: "https://fishtopo.com/" },
    modes: { type: "string", default: "Photo,Topo" },
  },
});
const LAYERS = ["bathy-dem", "bathy-relief", "land-photo-fine", "land-photo", "land-topo", "land-contours", "contours"];
const browser = await chromium.launch({ args: ["--use-angle=metal"] });
async function run(mode) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 3 });
  const page = await ctx.newPage();
  const cdp = await ctx.newCDPSession(page);
  await cdp.send("Network.enable");
  const reqs = new Map();
  const warnings = [];
  page.on("console", (m) => /asking again|rror/.test(m.text()) && warnings.push(m.text().slice(0, 200)));
  cdp.on("Network.requestWillBeSent", ({ requestId, request }) => {
    const file = request.method === "GET" && LAYERS.find((l) => request.url.includes(`/${l}`));
    if (file) reqs.set(requestId, { file, t: Date.now(), bytes: 0, cancelled: false });
  });
  cdp.on("Network.dataReceived", (e) => reqs.has(e.requestId) && (reqs.get(e.requestId).bytes += e.encodedDataLength));
  cdp.on("Network.loadingFailed", (e) => reqs.has(e.requestId) && (reqs.get(e.requestId).cancelled = true));
  await page.addInitScript(() => localStorage.setItem("fishtopo.notice", "1")); // the first-visit notice, answered
  await page.goto(o.url);
  await page.waitForFunction(() => window.__fishtopoMap?.getLayer("marks"), null, { timeout: 30_000 });
  await page.click('button[title="Layers"]');
  await page.click(`#land-switch button:text-is("${mode}")`);
  await page.keyboard.press("Escape");
  const end = Date.now() + 35_000;
  for (let i = 0; Date.now() < end; i++) {
    await page.evaluate((i) => {
      const m = window.__fishtopoMap;
      const k = i % 12;
      if (k === 0) m.jumpTo({ center: [-122.5 - (i % 5) * 0.12, 37.6 + (i % 7) * 0.15], zoom: 11 });
      else if (k % 4 === 0) m.zoomTo(m.getZoom() + 1.3, { duration: 400 });
      else m.panBy([k % 2 ? 700 : 350, 420], { duration: 400 });
    }, i);
    await page.waitForTimeout(600);
  }
  const all = [...reqs.values()];
  const peak = (rs) => {
    let most = 0;
    for (let a = 0, z = 0; z < rs.length; z++) {
      while (rs[z].t - rs[a].t > 10_000) a++;
      most = Math.max(most, z - a + 1);
    }
    return most;
  };
  const row = (name, rs) =>
    console.log(
      `${mode.padEnd(6)}${name.padEnd(17)}${String(rs.length).padStart(6)} requests, busiest 10 s ${String(peak(rs)).padStart(5)}, cancelled ${String(rs.filter((r) => r.cancelled).length).padStart(5)}, ${(rs.reduce((n, r) => n + r.bytes, 0) / 1e6).toFixed(1).padStart(6)} MB`,
    );
  row("all", all);
  for (const l of LAYERS) {
    const rs = all.filter((r) => r.file === l);
    if (rs.length) row(`  ${l}`, rs);
  }
  if (warnings.length) console.log(`${warnings.length} console messages, e.g. ${warnings[0]}`);
  await ctx.close();
}
await Promise.all(o.modes.split(",").map(run)); // at once: under a minute in all
await browser.close();
