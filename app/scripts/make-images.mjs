// Icon files and the link-preview picture, from public/icon.svg and the live data (run again after changing either):
//   npm run build && node scripts/make-images.mjs [--center=-122.516,37.594] [--zoom 14.2] [--out preview.jpg]
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { chromium } from "playwright";
import { serve } from "./serve-dist.mjs";

const { values: o } = parseArgs({ options: { center: { type: "string", default: "-122.516,37.594" }, zoom: { type: "string", default: "14.2" }, out: { type: "string" } } });
const pub = new URL("../public/", import.meta.url);
const icon = readFileSync(new URL("icon.svg", pub), "utf8");
const browser = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });

const render = async (size) => {
  const page = await browser.newPage({ viewport: { width: size, height: size } });
  await page.setContent(`<style>body{margin:0}svg{display:block;width:100vw}</style>${icon}`);
  const png = await page.screenshot();
  await page.close();
  return png;
};
writeFileSync(new URL("apple-touch-icon.png", pub), await render(180));
// An .ico holding one 32 px PNG.
const png = await render(32);
const head = Buffer.alloc(22);
head.writeUInt16LE(1, 2);
head.writeUInt16LE(1, 4);
head.set([32, 32], 6);
head.writeUInt16LE(1, 10);
head.writeUInt16LE(32, 12);
head.writeUInt32LE(png.length, 14);
head.writeUInt32LE(22, 18);
writeFileSync(new URL("favicon.ico", pub), Buffer.concat([head, png]));

const server = await serve(5174).catch(() => null); // null: one is already running there
const page = await browser.newPage({ viewport: { width: 1200, height: 630 } });
await page.addInitScript(() => localStorage.setItem("fishtopo.notice", "1"));
await page.goto("http://localhost:5174/");
await page.waitForFunction(() => window.__fishtopoMap?.getLayer("marks"), null, { timeout: 30_000 });
await page.evaluate(([c, z]) => window.__fishtopoMap.jumpTo({ center: c.split(",").map(Number), zoom: +z }), [o.center, o.zoom]);
await page.waitForTimeout(500);
await page.waitForFunction(() => window.__fishtopoMap.loaded() && window.__fishtopoMap.areTilesLoaded(), null, { timeout: 30_000 });
await page.evaluate((svg) => {
  for (const e of document.querySelectorAll("#panel, .maplibregl-control-container")) e.style.display = "none";
  const d = document.createElement("div");
  d.innerHTML = `<div style="position:fixed;left:0;right:0;bottom:0;padding:26px 36px;display:flex;align-items:center;gap:24px;background:#14406eeb;color:#fff;font-family:system-ui">
    <div style="width:92px;flex:none">${svg}</div>
    <div style="flex:1"><div style="font-size:52px;font-weight:700;line-height:1.1">FishTopo</div><div style="font-size:27px">Seafloor maps for fishing the California coast</div></div>
    <div style="font-size:15px;text-align:right;line-height:1.5">Not for navigation<br>© OpenStreetMap contributors, OpenMapTiles<br>Seafloor: NOAA, USGS, CSUMB, USACE</div></div>`;
  document.body.append(d);
}, icon);
await page.screenshot({ path: o.out ?? fileURLToPath(new URL("preview.jpg", pub)), type: "jpeg", quality: 85 });
await browser.close();
server?.close();
