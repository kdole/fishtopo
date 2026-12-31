// The production build under its real headers, in Chromium and WebKit (ADR-071):
//   npm run build && npm run smoke:security [-- --url https://fishtopo.com/]
// Hostile addresses must not reach another server, and the content policy must block one but nothing of ours.
import { parseArgs } from "node:util";
import { chromium, webkit } from "playwright";
import { serve } from "./serve-dist.mjs";

const { values: o } = parseArgs({ options: { url: { type: "string" } } });
const server = o.url ? null : await serve(5174);
const url = o.url ?? "http://localhost:5174/";
const EVIL = "https://evil.example";
const SATELLITE = "https://sat.fishtopo.com/";
const HOSTILE = [`?data=${EVIL}/`, `?region=${EVIL}/x`, "?region=//evil.example/x", `?%64ata=${EVIL}/`];
let failed = 0;

async function run(type) {
  const name = type.name();
  const check = (ok, what) => {
    console.log(`${ok ? "ok  " : "FAIL"} ${name}: ${what}`);
    if (!ok) failed++;
  };
  const browser = await type.launch(name === "chromium" ? { args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] } : {});
  const open = async (query) => {
    const page = await browser.newPage({ viewport: { width: 800, height: 600 } });
    const seen = { evil: [], blocked: [], manifests: [], satellite: 0 };
    page.on("request", (r) => {
      if (r.url().startsWith(EVIL)) seen.evil.push(r.url());
      if (r.url().startsWith(SATELLITE)) seen.satellite++;
      if (r.url().includes("manifest.json")) seen.manifests.push(r.url());
    });
    page.on("console", (m) => /content.security.policy|refused to/i.test(m.text()) && seen.blocked.push(m.text()));
    await page.route(`${EVIL}/**`, (r) => r.fulfill({ status: 404, headers: { "access-control-allow-origin": "*" }, body: "" }));
    // Its CORS rules don't have this test's port. The policy is applied before a request gets here.
    if (!o.url) await page.route(`${SATELLITE}**`, async (r) => {
      const headers = { "access-control-allow-origin": "*" };
      const from = r.request().url().replace(SATELLITE, "https://data.tunatemp.com/"); // the same bucket
      const body = await fetch(from).then((a) => a.arrayBuffer(), () => null);
      return body ? r.fulfill({ headers, body: Buffer.from(body) }) : r.fulfill({ status: 503, headers, body: "" });
    });
    await page.addInitScript(() => localStorage.setItem("fishtopo.notice", "1")); // the first-visit notice, answered
    await page.goto(url + query);
    await page.waitForFunction(() => window.__fishtopoMap?.getLayer("marks"), null, { timeout: 30_000 });
    return { page, seen };
  };
  await Promise.all(
    HOSTILE.map(async (q) => {
      const { page, seen } = await open(q);
      const own = seen.manifests.length === 1 && seen.manifests[0].startsWith("https://data.fishtopo.com/tiles/norcal/");
      check(own && !seen.evil.length, `${q} is ignored`);
      await page.close();
    }),
  );
  const { page, seen } = await open("");
  await page.evaluate(() => window.__fishtopoMap.jumpTo({ center: [-122.5175, 37.5975], zoom: 13 }));
  await page.click('button[title="Layers"]');
  for (const mode of ["Plain", "Topo", "Photo"]) {
    await page.click(`#land-switch button:text-is("${mode}")`);
    await page.waitForFunction(() => window.__fishtopoMap.areTilesLoaded(), null, { timeout: 20_000 });
  }
  check(seen.satellite === 0, "nothing asked of the satellite host before it is wanted");
  await page.click('#water-switch button:text-is("Temperature")');
  const temperature = await page.waitForFunction(() => window.__fishtopoMap.getLayer("water-temp"), null, { timeout: 20_000 }).then(() => true, () => false);
  check(temperature && seen.satellite > 0, "water temperature loads under the policy");
  await page.click('#water-switch button:text-is("Depth")');
  await page.keyboard.press("Escape");
  await page.mouse.click(300, 400);
  await page.waitForFunction(() => /\d|Land/.test(document.querySelector("#readout-body div")?.textContent.split("·")[0] ?? ""), null, { timeout: 15_000 });
  check(!seen.blocked.length, `the map works with nothing blocked ${seen.blocked.join(" | ").slice(0, 400)}`);
  const reached = await page.evaluate((u) => fetch(u).then(() => true, () => false), `${EVIL}/x`);
  check(!reached && seen.blocked.length > 0, "the policy blocks another server");
  const inline = await page.evaluate(() => {
    const s = document.createElement("script");
    s.textContent = "window.__injected = 1";
    document.body.append(s);
    return "__injected" in window;
  });
  check(!inline, "the policy blocks an injected script");
  await browser.close();
}

const results = await Promise.allSettled([chromium, webkit].map(run));
for (const r of results) if (r.status === "rejected") (failed++, console.error("FAIL", r.reason));
server?.close();
process.exit(failed ? 1 : 0);
