// Screenshots of the land map (ADR-050) against a running dev server: every option
// at the same spots and zooms, at phone size.
//   node scripts/landmap-shots.mjs OUT_DIR [--url http://localhost:5173/] [--only montara-close] [--modes topo,photo] [--browser webkit]
import { mkdirSync } from "node:fs";
import { parseArgs } from "node:util";
import { chromium, webkit } from "playwright";

const { values: o, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    url: { type: "string", default: "http://localhost:5173/" },
    only: { type: "string" },
    modes: { type: "string", default: "plain,topo,photo" },
    browser: { type: "string", default: "chromium" },
  },
});
const out = positionals[0] ?? ".";
mkdirSync(out, { recursive: true });
const VIEWS = {
  "pedro-far": [[-122.505, 37.592], 12.6],
  "pedro-close": [[-122.5045, 37.5975], 15.3],
  "montara-far": [[-122.512, 37.545], 12.6],
  "montara-close": [[-122.5165, 37.5455], 15.3],
  "pillar-far": [[-122.492, 37.503], 12.8],
  "pillar-close": [[-122.4845, 37.5025], 15.3],
};
const browser =
  o.browser === "webkit"
    ? await webkit.launch()
    : await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: o.browser !== "webkit", hasTouch: true });
const errors = [];
const page = await ctx.newPage();
page.on("pageerror", (e) => errors.push(String(e)));
page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
await page.addInitScript(() => localStorage.setItem("fishtopo.notice", "1")); // the first-visit notice, answered
await page.goto(`${o.url}?land=plain`);
await page.waitForFunction(() => window.__fishtopoMap?.getLayer("marks"), null, { timeout: 60_000 });
for (const [name, [center, zoom]] of Object.entries(VIEWS)) {
  if (o.only && !o.only.split(",").includes(name)) continue;
  for (const mode of o.modes.split(",")) {
    const label = { plain: "Plain", topo: "Topo", photo: "Photo" }[mode];
    await page.click('button[title="Layers"]');
    await page.getByRole("button", { name: label, exact: true }).click();
    await page.keyboard.press("Escape");
    const ms = await page.evaluate(
      ([c, z]) =>
        new Promise((res) => {
          const m = window.__fishtopoMap;
          const t0 = performance.now();
          m.once("idle", () => res(performance.now() - t0));
          m.jumpTo({ center: c, zoom: z });
          m.triggerRepaint();
        }),
      [center, zoom],
    );
    await page.screenshot({ path: `${out}/${name}-${mode}.png` });
    console.log(name, mode, `${Math.round(ms)} ms to idle`);
  }
}
await browser.close();
if (errors.length) {
  console.error("errors:\n" + [...new Set(errors)].join("\n"));
  process.exit(1);
}
