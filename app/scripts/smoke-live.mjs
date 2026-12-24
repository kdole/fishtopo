// Live location sharing (ADR-082), on the production build with its real headers and the relay, run locally by wrangler:
//   npm run build && npm run smoke:live [-- --shots DIR]
// Faster, side by side (ports R2's CORS policy allows): --browser chromium, and --browser webkit --port 5173
// or on the live site, without the outage: npm run smoke:live -- --url https://fishtopo.com/
// First the relay by itself, then two simulated boats, in Chromium and WebKit.
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { chromium, webkit } from "playwright";

const { values: o } = parseArgs({ options: { shots: { type: "string" }, url: { type: "string" }, browser: { type: "string" }, port: { type: "string", default: "5174" } } });
const app = fileURLToPath(new URL("..", import.meta.url));
const url = o.url ?? `http://localhost:${o.port}/`;
let failed = 0;
const check = (ok, what) => {
  console.log(`${ok ? "ok  " : "FAIL"} ${what}`);
  if (!ok) failed++;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const start = () => spawn("./deploy/node_modules/.bin/wrangler", ["dev", "--port", o.port, "--persist-to", `.wrangler/smoke-${o.port}`, "--show-interactive-dev-session=false"], {
  cwd: app, env: { ...process.env, WRANGLER_SEND_METRICS: "false" }, stdio: ["ignore", "pipe", "pipe"],
});
let log = "";
let server;
const up = async () => {
  server = start();
  for (const s of [server.stdout, server.stderr]) s.on("data", (d) => (log += d));
  for (let i = 0; i < 60; i++, await sleep(500)) if (await fetch(url).then((r) => r.ok, () => false)) return;
  throw new Error(`wrangler dev didn't start:\n${log}`);
};

const down = () => new Promise((r) => (server.once("exit", r), server.kill()));

const hex = (n) => randomBytes(n).toString("hex");
/** A bare connection to the relay. */
function join(group, { m = hex(8), until = Date.now() + 3_600_000, origin = new URL(url).origin } = {}) {
  const ws = new WebSocket(`${url.replace("http", "ws")}live/${group}?m=${m}&until=${until}`, { headers: { origin } });
  const c = { ws, m, got: [], code: null };
  ws.onmessage = (e) => c.got.push(e.data === "pong" ? "pong" : JSON.parse(e.data));
  c.closed = new Promise((r) => (ws.onclose = (e) => r((c.code = e.code))));
  c.open = new Promise((r) => ((ws.onopen = () => r(true)), c.closed.then(() => r(false))));
  return c;
}

async function relay() {
  const g = hex(16);
  const a = join(g);
  await a.open;
  a.ws.send("AAAA");
  await sleep(300);
  const b = join(g);
  await b.open;
  await sleep(300);
  check(b.got.some((x) => x.m === a.m && x.p === "AAAA"), "relay: a newcomer gets the last positions");
  check(a.got.at(-1).on?.length === 2, "relay: everyone connected is listed, sharing or not");
  b.ws.send("BBBB");
  b.ws.send("CCCC"); // too soon
  b.ws.send("not/allowed");
  a.ws.send("ping");
  await sleep(300);
  check(a.got.filter((x) => x.m === b.m).map((x) => x.p).join() === "BBBB", "relay: too fast or malformed messages are dropped");
  check(a.got.includes("pong"), "relay: answers pings");
  b.ws.close();
  await sleep(300);
  const c = join(g);
  await c.open;
  await sleep(300);
  check(c.got.some((x) => x.m === b.m && x.p === "BBBB"), "relay: the last position outlives a lost connection");
  a.ws.send("bye");
  check((await a.closed) === 4000, "relay: a goodbye is confirmed");
  await sleep(200);
  check(c.got.some((x) => x.m === a.m && x.gone), "relay: the others hear of it");
  const d = join(g);
  await d.open;
  await sleep(300);
  check(!d.got.some((x) => x.m === a.m), "relay: the position is forgotten");
  const d2 = join(g, { m: d.m });
  check((await d.closed) === 4001 && (await d2.open), "relay: the same member again replaces the old connection");
  check(!(await join(g, { origin: "https://evil.example" }).open), "relay: refuses other websites");
  check((await join(g, { until: Date.now() - 1 }).closed) === 4004, "relay: refuses a group that has ended");
  check((await join(hex(16), { until: Date.now() + 48 * 3_600_000 }).closed) === 4004, "relay: refuses more than 24 hours");
  const short = join(hex(16), { until: Date.now() + 2000 });
  check((await short.closed) === 4004, "relay: closes the group when its time is up");
  const full = hex(16);
  const many = Array.from({ length: 20 }, () => join(full));
  await Promise.all(many.map((x) => x.open));
  check((await join(full).closed) === 4003, "relay: no more than 20 members");
  for (const x of [c, d2, ...many]) x.ws.close();
}

async function boats(type) {
  const name = type.name();
  const ok = (v, what) => check(v, `${name}: ${what}`);
  const browser = await type.launch(name === "chromium" ? { args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] } : {});
  const errors = [];
  const boat = async (latitude, longitude, granted = true) => {
    const ctx = await browser.newContext({
      viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, geolocation: { latitude, longitude, accuracy: 5 }, permissions: granted ? ["geolocation"] : [],
    });
    await ctx.addInitScript(() => localStorage.setItem("fishtopo.notice", "1"));
    const page = await ctx.newPage();
    page.setDefaultTimeout(30_000);
    page.on("pageerror", (e) => errors.push(String(e)));
    page.on("console", (m) => /content.security|refused to/i.test(m.text()) && errors.push(m.text()));
    return { ctx, page };
  };
  const shot = (page, what) => o.shots && page.screenshot({ path: `${o.shots}/${name}-${what}.png` });
  const pill = (page, text) => page.waitForFunction((t) => document.getElementById("live-pill")?.textContent === t, text);
  const names = (page) => page.$$eval(".member", (els) => els.map((e) => e.ariaLabel).sort());

  const a = await boat(37.6, -122.52);
  await a.page.goto(url);
  await a.page.click('button[title="Live location"]');
  await shot(a.page, "start");
  await a.page.fill('.mark-form input[type="text"]', "Ann Lee");
  await a.page.click("text=Start sharing");
  await pill(a.page, "Live · 1");
  const link = await a.page.inputValue('#sheet input[aria-label="Link"], #sheet input[readonly]');
  ok(/#live=[\w-]{22}\.\w+$/.test(link), "starting gives a link");

  const b = await boat(37.62, -122.53);
  const sockets = [];
  b.page.on("websocket", (w) => sockets.push(w.url()));
  await b.page.goto(link);
  await b.page.waitForSelector("text=Join and share");
  await sleep(1500);
  ok(!sockets.length && !(await b.page.$("#live-pill")), "opening the link connects nothing");
  await shot(b.page, "join");
  await b.page.fill('.mark-form input[type="text"]', "bob");
  await b.page.click("text=Join and share");
  await Promise.all([pill(a.page, "Live · 2"), pill(b.page, "Live · 2")]);
  ok((await names(a.page)).join().includes("bob") && (await names(b.page)).join().includes("Ann Lee"), "both see each other");
  const secret = link.split("=")[1].split(".")[0];
  ok(sockets.length === 1 && !sockets[0].includes(secret), "the server isn't given the secret");
  ok(!b.page.url().includes("live="), "the link leaves the address bar");

  // Bob heads north-east at ~10 kn. No speed from the simulated GPS: worked out from the fixes.
  await a.page.click("#sheet .close");
  for (let i = 1; i <= 7; i++) {
    await b.ctx.setGeolocation({ latitude: 37.62 + i * 0.000065, longitude: -122.53 + i * 0.000083, accuracy: 5 });
    await sleep(2000);
  }
  await a.page.waitForFunction(() => /^bob, \d+\.\d kn$/.test(document.querySelector(".member:not(.mine)").ariaLabel));
  const kn = Number(/([\d.]+) kn/.exec((await names(a.page)).join())[1]);
  ok(kn > 6 && kn < 14, `speed arrives (${kn} kn)`);
  ok(await a.page.isVisible(".member:not(.mine) .arrow"), "with a course arrow");
  await sleep(2000);
  await shot(b.page, "map");
  await a.page.click("#live-pill");
  await a.page.waitForSelector("#sheet.open");
  await sleep(400);
  await shot(a.page, "list");
  await a.page.click(".mark-list li:has-text('bob') button");
  ok(/From you.*nm · 3[45]\d°/.test(await a.page.textContent("#sheet")), "details give distance and bearing");
  await shot(a.page, "member");
  await a.page.click("text=Show on map");
  await sleep(1500);
  await a.page.locator(".member:not(.mine)").click();
  ok(await a.page.isVisible("#sheet h2:text-is('bob')"), "a tap on an icon opens its details");
  ok(await a.page.isHidden("#readout"), "and not the depth");

  await b.page.reload();
  await pill(b.page, "Live · 2");
  ok(true, "sharing goes on after a reload");
  if (!o.url) {
    await down();
    await Promise.all([pill(a.page, "Live · connecting…"), pill(b.page, "Live · connecting…")]);
    ok((await a.page.$$(".member")).length === 2, "a lost connection shows, and the last positions stay");
    await up();
    await Promise.all([pill(a.page, "Live · 2"), pill(b.page, "Live · 2")]);
    ok(true, "both reconnect by themselves");
  }

  const tab = await b.ctx.newPage();
  await tab.goto(url);
  await tab.waitForFunction(() => window.__fishtopoMap);
  await sleep(500);
  ok(!(await tab.$("#live-pill")), "a new visit doesn't share by itself");
  await tab.close();

  await b.page.click("#live-pill");
  await b.page.click("text=Stop sharing");
  await pill(a.page, "Live · 1");
  ok((await a.page.$$(".member")).length === 1 && !(await b.page.$(".member")), "stopping takes the icon away everywhere");
  ok(await b.page.evaluate(() => localStorage.getItem("fishtopo.live") === null), "and forgets the group");

  if (name === "chromium") {
    const c = await boat(37.6, -122.5, false);
    await c.ctx.clearPermissions();
    await c.page.addInitScript(() => (navigator.geolocation.watchPosition = (_, fail) => (setTimeout(() => fail({ code: 1, PERMISSION_DENIED: 1 })), 1)));
    await c.page.goto(link);
    await c.page.fill('.mark-form input[type="text"]', "Cy");
    await c.page.click("text=Join and share");
    ok(await c.page.waitForSelector("text=Location is blocked").then(() => true), "blocked location is explained");
    ok(!(await c.page.$("#live-pill")), "and nothing is shared");
  }
  ok(!errors.length, `no errors ${errors.join(" | ").slice(0, 400)}`);
  await browser.close();
}

const types = [chromium, webkit].filter((t) => !o.browser || t.name() === o.browser);
try {
  if (o.url) await Promise.all([relay(), ...types.map(boats)]);
  else {
    await up();
    if (o.browser !== "webkit") await relay();
    for (const t of types) await boats(t); // one at a time: each stops the relay
  }
} catch (e) {
  failed++;
  console.error("FAIL", e);
}
if (server) await down();
process.exit(failed ? 1 : 0);
