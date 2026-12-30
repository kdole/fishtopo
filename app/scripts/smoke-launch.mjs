// First visit and an OpenFreeMap outage, on the production build, in Chromium and WebKit (ADR-072):
//   npm run build && npm run smoke:launch [-- --url https://fishtopo.com/] [--shots DIR]
// With the base map's host refusing or never answering, depths, contours, hazards and MPAs must still show.
// Also a manifest whose connection drops partway (ADR-079): asked for again, and a way out if that fails too.
import { parseArgs } from "node:util";
import { chromium, webkit } from "playwright";
import { serve } from "./serve-dist.mjs";

const { values: o } = parseArgs({ options: { url: { type: "string" }, shots: { type: "string" } } });
const server = o.url ? null : await serve(5174);
const url = o.url ?? "http://localhost:5174/";
let failed = 0;

async function run(type) {
  const name = type.name();
  const check = (ok, what) => {
    console.log(`${ok ? "ok  " : "FAIL"} ${name}: ${what}`);
    if (!ok) failed++;
  };
  const browser = await type.launch(name === "chromium" ? { args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] } : {});
  const shot = (page, f) => o.shots && page.screenshot({ path: `${o.shots}/${name}-${f}.png` });
  const phone = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 };

  // Alongside the outage checks: on its own pages, and mostly waiting.
  const manifests = (async () => {
    for (const drops of [1, 99]) {
      const context = await browser.newContext(phone);
      // Good headers, then the body fails, as Safari reports it.
      await context.addInitScript((n) => {
        localStorage.setItem("fishtopo.notice", "1");
        const real = window.fetch;
        window.__dropped = 0;
        window.fetch = async (...a) => {
          const res = await real(...a);
          if (String(a[0]).includes("manifest.json") && window.__dropped < n) {
            window.__dropped++;
            res.json = () => Promise.reject(new TypeError("Load failed"));
          }
          return res;
        };
      }, drops);
      const page = await context.newPage();
      await page.goto(url);
      if (drops === 1) {
        const up = await page.waitForFunction(() => window.__dropped === 1 && window.__fishtopoMap?.getLayer("marks"), null, { timeout: 30_000 }).then(() => true, () => false);
        check(up, "manifest cut off once: the map opens anyway");
      } else {
        const again = page.getByRole("button", { name: "Try again" });
        const offered = await again.waitFor({ timeout: 15_000 }).then(() => true, () => false);
        check(offered && (await page.getByText("Check your connection").isVisible()), "manifest never arrives: a plain message and Try again");
        await shot(page, "no-manifest");
        const reloaded = page.waitForEvent("load", { timeout: 10_000 }).then(() => true, () => false);
        if (offered) await again.click();
        check(await reloaded, "Try again reloads the page");
      }
      await context.close();
    }
  })();
  manifests.catch(() => {}); // reported where it is awaited

  // The page's own code missing, as in the middle of a deploy (ADR-104): once, then always
  const noCode = (async () => {
    for (const times of [1, 99]) {
      const context = await browser.newContext(phone);
      await context.addInitScript(() => localStorage.setItem("fishtopo.notice", "1"));
      let n = 0;
      await context.route(/\/assets\/index-[^/]*\.js$/, (r) => (n++ < times ? r.fulfill({ status: 404, body: "" }) : r.continue()));
      const page = await context.newPage();
      await page.goto(url);
      if (times === 1) {
        await page.waitForSelector("text=Loading FishTopo again");
        const up = await page.waitForFunction(() => window.__fishtopoMap?.getLayer("marks"), null, { timeout: 30_000 }).then(() => true, () => false);
        check(up && !(await page.$("#missing-files")), "code missing once: the page reloads by itself");
      } else {
        const offered = await page.getByRole("button", { name: "Try again" }).waitFor({ timeout: 30_000 }).then(() => true, () => false);
        await new Promise((r) => setTimeout(r, 3000));
        check(offered && n === 4, `code always missing: three reloads, then Try again (${n} tries)`);
        await shot(page, "no-code");
      }
      await context.close();
    }
  })();

  for (const how of ["refuses", "never answers"]) {
    const context = await browser.newContext(phone);
    await context.addInitScript(() => localStorage.setItem("fishtopo.notice", "1"));
    let asked = 0;
    await context.route("https://tiles.openfreemap.org/**", (r) => (asked++, how === "refuses" ? r.abort() : undefined));
    const page = await context.newPage();
    await page.goto(url);
    await page.waitForFunction(() => window.__fishtopoMap?.getLayer("marks"), null, { timeout: 30_000 });
    await page.evaluate(() => window.__fishtopoMap.jumpTo({ center: [-122.5225, 37.583], zoom: 13 }));
    const drawn = await page
      .waitForFunction(
        () => {
          const m = window.__fishtopoMap;
          const n = (...layers) => m.queryRenderedFeatures({ layers: layers.filter((l) => m.getLayer(l)) }).length;
          return m.isSourceLoaded("relief") && m.isSourceLoaded("land-topo") && n("contours-line") && n("navaids-icon") && n("mpa-fill") && n("mpa-label", "contours-label") > 0;
        },
        null,
        { timeout: 20_000 },
      )
      .then(() => true, () => false);
    check(asked > 0 && drawn, `base map ${how}: depths, contours, hazards, MPAs and labels show`);
    await page.mouse.click(60, 420);
    const depth = await page.waitForFunction(() => /\d ft · /.test(document.getElementById("readout-body").textContent), null, { timeout: 10_000 }).then(() => true, () => false);
    check(depth, `base map ${how}: a tap reads the depth`);
    await shot(page, how.replace(" ", "-"));
    await context.close();
  }

  await manifests;
  await noCode;

  const context = await browser.newContext(phone);
  const page = await context.newPage();
  let coasts = 0;
  context.on("request", (r) => r.url().endsWith("/land.geojson") && coasts++); // the workers' too
  await page.goto(url);
  await page.waitForSelector("#notice[open]");
  await page.waitForFunction(() => window.__fishtopoMap?.getSource("relief") && window.__fishtopoMap.isSourceLoaded("relief") && window.__fishtopoMap.isSourceLoaded("land"), null, { timeout: 30_000 });
  const cut = await page.waitForFunction(() => window.__fishtopoMap.isSourceLoaded("land-topo"), null, { timeout: 20_000 }).then(() => true, () => false);
  check(cut && coasts === 1, `the land fill and the land tiles share one download of the coastline (${coasts})`);
  await page.waitForFunction(() => /OpenStreetMap/.test(document.querySelector(".maplibregl-ctrl-attrib").textContent));
  const popup = (await page.textContent(".maplibregl-ctrl-attrib-inner")).trim();
  check(/^Not for navigation.*Other sources$/.test(popup) && popup.split("OpenStreetMap").length === 2, `the info popup, each credit once: ${popup}`);
  await shot(page, "notice");
  await page.getByRole("button", { name: "More about the map" }).click();
  const answered = await page.waitForSelector("#notice", { state: "detached", timeout: 3_000 }).then(() => true, () => false);
  check(answered && (await page.isVisible("#sheet")), "the first-visit notice leads to About");
  const credits = await page.locator("#sheet li").allTextContents();
  check(["OpenStreetMap", "NOAA", "CSUMB", "GMRT", "3DEP", "NAIP", "Fish and Wildlife"].every((s) => credits.some((c) => c.includes(s))), `About credits the sources (${credits.length})`);
  await shot(page, "about");
  await page.evaluate(() => (document.querySelector(".sheet-body").scrollTop = 1e6));
  await shot(page, "about-end");
  await page.reload();
  await page.waitForFunction(() => window.__fishtopoMap);
  check(!(await page.$("#notice")), "the notice shows once");
  await page.click('button[title="Layers"]');
  await page.click("#about");
  check(await page.isVisible("#sheet .about"), "About opens from the Layers sheet");
  await page.click("#sheet .close");
  check(await page.waitForSelector("#sheet", { state: "hidden", timeout: 3_000 }).then(() => true, () => false), "× closes About");
  const info = page.locator(".maplibregl-ctrl-attrib");
  const shown = () => info.evaluate((e) => e.classList.contains("maplibregl-compact-show"));
  await page.waitForFunction(() => document.querySelector(".maplibregl-ctrl-attrib") && !document.querySelector(".maplibregl-compact-show"), null, { timeout: 15_000 });
  await info.locator("summary").click();
  const opened = await shown();
  await page.keyboard.press("Escape");
  const closed = !(await shown());
  await info.locator("summary").click();
  check(opened && closed && (await shown()), "Escape closes the info popup, and it opens again");
  await page.click('.maplibregl-ctrl-attrib a[href="#sources"]');
  const inView = await page.evaluate(() => {
    const box = document.querySelector(".sheet-body").getBoundingClientRect();
    const r = [...document.querySelectorAll(".about h3")].find((e) => e.textContent === "Data sources").getBoundingClientRect();
    return r.top >= box.top - 1 && r.bottom < box.top + box.height / 2 && document.scrollingElement.scrollTop === 0;
  });
  check(inView && !page.url().includes("#"), "the info popup's link opens About at the data sources");
  await shot(page, "sources");
  const missing = await page.evaluate(async () => {
    const urls = [...document.querySelectorAll('link[rel="icon"], link[rel="apple-touch-icon"], meta[property="og:image"]')].map((e) => new URL(new URL(e.href ?? e.content).pathname, location.href).href);
    const ok = await Promise.all(urls.map((u) => fetch(u).then((r) => r.ok && /^image/.test(r.headers.get("content-type")))));
    return urls.length === 4 ? urls.filter((_, i) => !ok[i]) : ["a tag is missing"];
  });
  check(!missing.length, `icons and link preview are there ${missing.join(" ")}`);
  await browser.close();
}

const results = await Promise.allSettled([chromium, webkit].map(run));
for (const r of results) if (r.status === "rejected") (failed++, console.error("FAIL", r.reason));
server?.close();
process.exit(failed ? 1 : 0);
