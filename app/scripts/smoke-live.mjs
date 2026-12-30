// Live location sharing (ADR-082), on the production build with its real headers and the relay, run locally by wrangler:
//   npm run build && npm run smoke:live [-- --shots DIR]
// Faster, side by side (ports R2's CORS policy allows): --browser chromium, and --browser webkit --port 5173
// or on the live site, without the outage: npm run smoke:live -- --url https://fishtopo.com/
// First the relay by itself, then two simulated boats, in Chromium and WebKit.
import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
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
function join(group, { token = hex(16), until = Date.now() + 3_600_000, origin = new URL(url).origin } = {}) {
  const ws = new WebSocket(`${url.replace("http", "ws")}live/${group}?token=${token}&until=${until}`, { headers: { origin } });
  const m = createHash("sha256").update(token).digest("hex").slice(0, 16); // the name the others see
  const c = { ws, token, m, got: [], code: null };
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
  check(a.got.at(-1).on?.length === 2, "relay: everyone connected is listed, sharing or not");
  a.ws.send("AAA2");
  await sleep(300);
  check(!b.got.some((x) => x.p), "relay: no positions for someone who hasn't shared one");
  b.ws.send("BBBB");
  a.ws.send("ping");
  await sleep(300);
  check(b.got.some((x) => x.m === a.m && x.p === "AAA2"), "relay: having shared one, a newcomer gets the last positions");
  check(a.got.some((x) => x.m === b.m && x.p === "BBBB"), "relay: and the others get theirs");
  check(a.got.includes("pong"), "relay: answers pings");
  b.ws.close();
  await sleep(300);
  const c = join(g);
  await c.open;
  c.ws.send("CCCC");
  await sleep(300);
  check(c.got.some((x) => x.m === b.m && x.p === "BBBB"), "relay: the last position outlives a lost connection");
  a.ws.send("bye");
  check((await a.closed) === 4000, "relay: a goodbye is confirmed");
  await sleep(200);
  check(c.got.some((x) => x.m === a.m && x.gone), "relay: the others hear of it");
  const d = join(g);
  await d.open;
  d.ws.send("DDDD");
  await sleep(300);
  check(d.got.some((x) => x.m === c.m) && !d.got.some((x) => x.m === a.m && x.p), "relay: the position is forgotten");
  check(d.got.some((x) => x.m === a.m && x.gone), "relay: whoever connects later hears who left");
  const fake = join(g, { token: d.m.repeat(2) }); // all that the others know of d
  await fake.open;
  fake.ws.send("FAKE");
  await sleep(300);
  check(d.code === null && !c.got.some((x) => x.m === d.m && x.p === "FAKE"), "relay: nobody can take another member's place");
  fake.ws.send("bye");
  const flood = join(hex(16));
  await flood.open;
  for (let i = 0; i < 40; i++) flood.ws.send("AAAA");
  check((await Promise.race([flood.closed, sleep(5000)])) === 4008, "relay: a flood ends the connection");
  const junk = join(hex(16));
  await junk.open;
  junk.ws.send("not/allowed");
  check((await Promise.race([junk.closed, sleep(5000)])) === 4007, "relay: so does a malformed message");
  const d2 = join(g, { token: d.token });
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
  const boat = async (latitude, longitude, { granted = true, seen = true, accuracy = 5 } = {}) => {
    const ctx = await browser.newContext({
      viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, geolocation: { latitude, longitude, accuracy }, permissions: granted ? ["geolocation"] : [],
    });
    if (seen) await ctx.addInitScript(() => location.protocol.startsWith("http") && localStorage.setItem("fishtopo.notice", "1"));
    // Lets the test cut one page's connection: with __cut, new ones go to an address the relay refuses.
    await ctx.addInitScript(() => {
      window.WebSocket = class extends WebSocket {
        constructor(to) {
          super(window.__cut ? new URL("/live/cut", to) : to);
          window.__ws = this;
        }
      };
    });
    const page = await ctx.newPage();
    page.setDefaultTimeout(30_000);
    page.on("pageerror", (e) => errors.push(String(e)));
    page.on("console", (m) => /content.security|refused to/i.test(m.text()) && errors.push(m.text()));
    return { ctx, page };
  };
  const shot = (page, what) => o.shots && page.screenshot({ path: `${o.shots}/${name}-${what}.png` });
  const pill = (page, text) => page.waitForFunction((t) => document.querySelector("#live-status:not([hidden])")?.ariaLabel === t, text);
  const lit = (page, state) => page.waitForFunction((s) => (document.querySelector('button[title="Live location"]')?.dataset.state ?? "off") === s, state);
  const names = (page) => page.$$eval(".member", (els) => els.map((e) => e.ariaLabel).sort());

  const a = await boat(37.6, -122.52);
  await a.page.goto(url);
  await a.page.click('button[title="Live location"]');
  await a.page.waitForFunction(() => !document.getElementById("sheet").getAnimations().length);
  const clear = await a.page.evaluate(() => document.querySelector(".mark-form > .row").getBoundingClientRect().bottom <= document.querySelector(".mark-form > .hint").getBoundingClientRect().top);
  ok(clear, "the form's buttons don't cover the text below them");
  await shot(a.page, "start");
  await a.page.fill('.mark-form input[type="text"]', "Ann Lee");
  await a.page.click("text=Start sharing");
  await pill(a.page, "Live · 1");
  await lit(a.page, "on");
  ok((await a.page.getAttribute('button[title="Live location"]', "aria-label")) === "Live location, sharing", "the button shows that you are sharing");
  const link = await a.page.inputValue('#sheet input[aria-label="Link"], #sheet input[readonly]');
  ok(/#live=[\w-]{22}\.\w+$/.test(link), "starting gives a link");

  const b = await boat(37.62, -122.53);
  const sockets = [];
  b.page.on("websocket", (w) => sockets.push(w.url()));
  await b.page.goto(link);
  await b.page.waitForSelector("text=Join and share");
  await sleep(1500);
  ok(!sockets.length && !(await b.page.$("#live-status:not([hidden])")), "opening the link connects nothing");
  await shot(b.page, "join");
  await b.page.fill('.mark-form input[type="text"]', "bob");
  await b.page.click("text=Join and share");
  await Promise.all([pill(a.page, "Live · 2"), pill(b.page, "Live · 2")]);
  ok((await names(a.page)).join().includes("bob") && (await names(b.page)).join().includes("Ann Lee"), "both see each other");
  ok((await a.page.$$(".member")).length === 1 && (await a.page.isVisible(".here.shared .ring")), "and themselves as the arrow or dot, with a ring");
  const secret = link.split("=")[1].split(".")[0];
  ok(sockets.length === 1 && !sockets[0].includes(secret), "the server isn't given the secret");
  ok(!b.page.url().includes("live="), "the link leaves the address bar");

  // Bob heads north-east at ~10 kn. No speed from the simulated GPS: worked out from the fixes.
  await a.page.click("#sheet .close");
  for (let i = 1; i <= 7; i++) {
    await b.ctx.setGeolocation({ latitude: 37.62 + i * 0.000065, longitude: -122.53 + i * 0.000083, accuracy: 5 });
    await sleep(2000);
  }
  await a.page.waitForFunction(() => /^bob, \d+\.\d kn$/.test(document.querySelector(".member").ariaLabel));
  const kn = Number(/([\d.]+) kn/.exec((await names(a.page)).join())[1]);
  ok(kn > 6 && kn < 14, `speed arrives (${kn} kn)`);
  ok(await a.page.isVisible(".member .arrow"), "with a course arrow");
  await sleep(2000);
  await shot(b.page, "map");
  // Recording as well, on a narrow phone: one GPS for both, and it all fits in the bar
  await b.page.setViewportSize({ width: 360, height: 740 });
  if (await b.page.isVisible("#sheet .close")) await b.page.click("#sheet .close");
  await b.page.click("#record");
  for (let i = 8; i <= 12; i++) {
    await b.ctx.setGeolocation({ latitude: 37.62 + i * 0.000065, longitude: -122.53 + i * 0.000083, accuracy: 5 });
    await sleep(1200);
  }
  const fits = await b.page.evaluate(() => {
    const r = document.getElementById("bar").getBoundingClientRect();
    const inside = [...document.querySelectorAll("#bar button, #bar .cell")].every((e) => e.getBoundingClientRect().right <= r.right + 1);
    return r.left >= 0 && r.right <= innerWidth && inside && document.getElementById("bar").scrollWidth <= Math.ceil(r.width);
  });
  await shot(b.page, "bar");
  ok(fits && (await b.page.isVisible(".motion")), `the bar holds it all at 360 px: ${await b.page.textContent("#bar")}`);
  await b.page.click("#record");
  await b.page.click("#sheet >> text=Stop and save");
  await b.page.waitForSelector("#readout >> text=Edit track");
  await b.page.click("#readout .close");
  ok((await b.page.isVisible(".here")) && (await b.page.isVisible(".motion")), "sharing keeps the location on after the recording stops");
  await b.page.setViewportSize({ width: 390, height: 844 });
  await a.page.click("#live-status");
  await a.page.waitForSelector("#sheet.open");
  await sleep(400);
  await shot(a.page, "list");
  await a.page.click(".mark-list li:has-text('bob') button");
  ok(/From you.*nm · 3[45]\d°/.test(await a.page.textContent("#sheet")), "details give distance and bearing");
  await shot(a.page, "member");
  await a.page.click("text=Show on map");
  await sleep(1500);
  await a.page.locator(".member").click();
  ok(await a.page.isVisible("#sheet h2:text-is('bob')"), "a tap on an icon opens its details");
  ok(await a.page.isHidden("#readout"), "and not the depth");

  await b.page.reload();
  await pill(b.page, "Live · 2");
  ok(true, "sharing goes on after a reload");
  if (!o.url) {
    await down();
    await Promise.all([pill(a.page, "Live · connecting…"), pill(b.page, "Live · connecting…")]);
    await lit(a.page, "warn");
    ok((await a.page.$$(".member")).length === 1, "a lost connection shows, on the button too, and the last positions stay");
    await up();
    await Promise.all([pill(a.page, "Live · 2"), pill(b.page, "Live · 2")]);
    ok(true, "both reconnect by themselves");
  }

  const tab = await b.ctx.newPage();
  await tab.goto(url);
  await tab.waitForFunction(() => window.__fishtopoMap);
  await sleep(500);
  ok(!(await tab.$("#live-status:not([hidden])")), "a new visit doesn't share by itself");
  await tab.close();

  await b.page.click("#live-status");
  await b.page.click("button:text-is('Stop sharing')");
  await pill(a.page, "Live · 1");
  ok(!(await a.page.$(".member")) && !(await b.page.$(".member")) && !(await b.page.$(".here")), "stopping takes the icon away everywhere");
  await lit(b.page, "off");
  ok(await b.page.evaluate(() => localStorage.getItem("fishtopo.live") === null), "and forgets the group");

  await b.page.goto(link); // same page: only the address's # changes
  await b.page.click("text=Join and share");
  await Promise.all([pill(a.page, "Live · 2"), pill(b.page, "Live · 2")]);
  await a.page.evaluate(() => {
    window.__cut = true;
    window.__ws.close();
  });
  await pill(a.page, "Live · connecting…");
  await b.page.click("#live-status");
  await b.page.click("button:text-is('Stop sharing')");
  await b.page.waitForFunction(() => localStorage.getItem("fishtopo.live.leaving") === null);
  ok((await a.page.$$(".member")).length === 1, "without a connection, someone who left still shows");
  await a.page.evaluate(() => {
    window.__cut = false;
    dispatchEvent(new Event("online"));
  });
  await pill(a.page, "Live · 1");
  ok(!(await a.page.$(".member")), "and goes once it's back");

  if (!o.url) {
    const leaving = () => b.page.evaluate(() => localStorage.getItem("fishtopo.live.leaving"));
    await b.page.goto(link); // same page: only the address's # changes
    await b.page.click("text=Join and share");
    await Promise.all([pill(a.page, "Live · 2"), pill(b.page, "Live · 2")]);
    await down();
    await pill(b.page, "Live · connecting…");
    await b.page.click("#live-status");
    await b.page.click("button:text-is('Stop sharing')");
    await b.page.waitForSelector("#sheet h2:text-is('Sharing stopped')");
    ok((await leaving()) !== null, "stopping without a connection is remembered");
    await b.page.goto("about:blank");
    await up();
    await pill(a.page, "Live · 2");
    await b.page.goto(url);
    await pill(a.page, "Live · 1");
    await sleep(500);
    ok((await leaving()) === null && !(await b.page.$("#live-status:not([hidden])")), "and made good at the next visit, without sharing again");
  }

  // A first visit by link, the form closed unanswered; then a laptop's rough position.
  const d = await boat(37.61, -122.54, { seen: false, accuracy: 5000 });
  const heading = (page, text) => page.waitForSelector(`#sheet.open h2:text-is('${text}')`);
  const live = 'button[title="Live location"]';
  await d.page.goto(link);
  await heading(d.page, "Join live location");
  ok(!(await d.page.$("#notice >> text=More about the map")), "the notice offers nothing that would replace the form");
  await d.page.click("#notice >> text=OK");
  await d.page.click("#sheet .close");
  await d.page.waitForSelector("#sheet", { state: "hidden" });
  await d.page.click(live);
  await heading(d.page, "Join live location");
  ok(true, "the Live button asks again about a link not answered");
  await d.page.click("text=Not now");
  await d.page.waitForSelector("#sheet", { state: "hidden" });
  await d.page.click(live);
  await heading(d.page, "Share live location");
  ok(!d.page.url().includes("live="), "and not after Not now");
  await d.page.fill('.mark-form input[type="text"]', "Dee");
  await d.page.click("text=Start sharing");
  await pill(d.page, "Live · 1");
  const link2 = await d.page.inputValue('#sheet input[aria-label="Link"], #sheet input[readonly]');

  // Bob is in Ann's group in one tab, and opens the link to Dee's in another.
  await b.page.goto(link);
  await b.page.click("text=Join and share");
  await Promise.all([pill(a.page, "Live · 2"), pill(b.page, "Live · 2")]);
  const tab2 = await b.ctx.newPage();
  await tab2.goto(link2);
  await tab2.waitForSelector("text=You'll leave the group you're in now.");
  await tab2.click("text=Join and share");
  await Promise.all([pill(tab2, "Live · 2"), pill(d.page, "Live · 2"), pill(a.page, "Live · 1")]);
  await b.page.waitForSelector("text=you left this group in another tab");
  ok(!(await b.page.$("#live-status:not([hidden])")) && !(await b.page.$(".member")), "joining a group in another tab leaves the first one");
  await b.page.reload();
  await b.page.waitForFunction(() => window.__fishtopoMap);
  await tab2.reload();
  await pill(tab2, "Live · 2");
  ok(!(await b.page.$("#live-status:not([hidden])")), "and only the new one goes on after a reload");
  ok((await names(tab2)).some((n) => /Dee.*± 2\.70 nm/.test(n)), "a rough position says so on the map");
  await d.page.waitForSelector("text=Your position is only good to ± 2.70 nm");
  ok(true, "and to whoever sends it");

  if (name === "chromium") {
    const c = await boat(37.6, -122.5, { granted: false });
    await c.ctx.clearPermissions();
    await c.page.addInitScript(() => (navigator.geolocation.watchPosition = (_, fail) => (setTimeout(() => fail({ code: 1, PERMISSION_DENIED: 1 })), 1)));
    await c.page.goto(link);
    await c.page.fill('.mark-form input[type="text"]', "Cy");
    await c.page.click("text=Join and share");
    ok(await c.page.waitForSelector("text=Location is blocked").then(() => true), "blocked location is explained");
    ok(!(await c.page.$("#live-status:not([hidden])")), "and nothing is shared");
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
