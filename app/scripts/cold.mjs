// First visit, nothing cached: when each thing arrives and when the map is finished.
//   node scripts/cold.mjs [--url https://fishtopo.com/] [--browser webkit] [--runs 3] [--list]
import { parseArgs } from "node:util";
import { chromium, webkit } from "playwright";

const { values: o } = parseArgs({
  options: {
    url: { type: "string", default: "https://fishtopo.com/" },
    browser: { type: "string", default: "webkit" },
    runs: { type: "string", default: "3" },
    list: { type: "boolean", default: false },
  },
});
const b = o.browser === "webkit" ? await webkit.launch() : await chromium.launch({ args: ["--use-angle=metal"] });
for (let i = 0; i < Number(o.runs); i++) {
  const c = await b.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 3 });
  const p = await c.newPage();
  const reqs = [];
  const start = Date.now();
  p.on("request", (r) => reqs.push({ r, s: Date.now() - start, u: r.url(), range: r.headers().range }));
  p.on("requestfinished", (r) => {
    const q = reqs.find((x) => x.r === r);
    if (q) q.e = Date.now() - start;
  });
  await p.goto(o.url);
  await p.waitForFunction(() => window.__fishtopoMap, null, { timeout: 30_000 });
  const t = await p.evaluate(
    () =>
      new Promise((res) => {
        const m = window.__fishtopoMap;
        const t = { map: performance.now() };
        m.once("load", () => (t.load = performance.now()));
        m.on("sourcedata", (e) => {
          if (e.isSourceLoaded && e.sourceId === "relief") t.relief ??= performance.now();
        });
        const check = () => {
          if (!m.getSource("relief") || !m.areTilesLoaded()) return;
          t.finished = performance.now();
          res(t);
        };
        m.on("idle", check);
        setTimeout(() => res(t), 25_000);
      }),
  );
  console.log(o.browser, `run ${i + 1}:`, Object.entries(t).map(([k, v]) => `${k} ${Math.round(v)}`).join(", "), "ms;", reqs.length, "requests");
  if (o.list && i === 0)
    for (const q of reqs.filter((x) => x.u.startsWith("http")))
      console.log(String(q.s).padStart(6), String(q.e ?? "-").padStart(6), q.u.split("/").slice(-2).join("/").slice(-60), q.range ?? "");
  await c.close();
}
await b.close();
