// Browser test of the tools against a running dev server: measuring, marks (save, edit, reload, GPX out
// and in, delete) and sun times. Uses a fresh browser profile, so no real marks are touched.
//   node scripts/smoke-tools.mjs [--url http://localhost:5173/] [--browser webkit] [--width 390 --height 844]
//     [--shots DIR]   (saves a screenshot of each tool)
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { chromium, webkit } from "playwright";

const { values: o } = parseArgs({
  options: {
    url: { type: "string", default: "http://localhost:5173/" },
    browser: { type: "string", default: "chromium" },
    width: { type: "string", default: "390" },
    height: { type: "string", default: "844" },
    shots: { type: "string" },
  },
});
const browser =
  o.browser === "webkit"
    ? await webkit.launch()
    : await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
const page = await browser.newPage({ viewport: { width: +o.width, height: +o.height }, deviceScaleFactor: 2 });
page.setDefaultTimeout(20_000);
const errors = [];
page.on("pageerror", (e) => errors.push(String(e)));
page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
page.on("dialog", (d) => d.accept());
const check = (ok, what) => {
  console.log(`${ok ? "ok  " : "FAIL"} ${what}`);
  if (!ok) errors.push(what);
};
const shot = (name) => o.shots && page.screenshot({ path: `${o.shots}/${o.browser}-${name}.png` });
const ready = async () => {
  await page.waitForSelector('button[title="Measure"]', { timeout: 30_000 });
  await page.evaluate(() => window.__fishtopoMap.jumpTo({ center: [-122.52, 37.6], zoom: 14 }));
  await page.waitForFunction(() => window.__fishtopoMap.loaded() && window.__fishtopoMap.areTilesLoaded());
  await page.waitForFunction(() => !document.querySelector(".maplibregl-compact-show"));
};
const tap = async (lon, lat) => {
  const p = await page.evaluate((ll) => window.__fishtopoMap.project(ll), [lon, lat]);
  await page.mouse.click(p.x, p.y);
};
const stored = () => page.evaluate(() => JSON.parse(localStorage.getItem("fishtopo.marks") ?? "null")?.marks ?? []);
const readout = async () => {
  await page.waitForSelector("#readout:not([hidden])");
  await page.waitForFunction(() => !document.getElementById("readout-body").textContent.startsWith("Depth …")); // it follows
  return page.textContent("#readout-body");
};

await page.addInitScript(() => localStorage.setItem("fishtopo.notice", "1")); // the first-visit notice, answered
await page.goto(o.url);
await ready();

// Measure: three points, 0.6 + 0.6 nm north (0.01° of latitude each)
await page.click('button[title="Measure"]');
await tap(-122.52, 37.593);
await page.waitForTimeout(400); // apart, or MapLibre reads two taps as a double click
await tap(-122.52, 37.603);
check(/^0\.60 nm · (000|359)°\sT$/.test(await page.textContent(".measure-text")), "one leg: 0.60 nm north");
await page.waitForTimeout(400);
await tap(-122.514, 37.603);
check(/^Total 0\.8\d nmLast leg 0\.2\d nm · 0(89|9[01])°/.test(await page.textContent(".measure-text")), "total and last leg");
check(await page.isHidden("#readout"), "taps don't open the readout while measuring");
await page.waitForFunction(() => window.__fishtopoMap.queryRenderedFeatures({ layers: ["measure-label"] }).length > 0);
await shot("measure");
await page.click("#measure >> text=Undo");
check(/^0\.60 nm/.test(await page.textContent(".measure-text")), "undo removes the last point");
await page.click("#measure >> text=Done");
check(await page.isHidden("#measure"), "done closes the tool");

// Mark: save, then it's on the map, in the readout and still there after a reload
const at = [-122.518, 37.601];
await page.waitForTimeout(400);
await tap(...at);
check(/ft · /.test(await readout()), "readout shows the depth");
await shot("readout");
await page.click("#readout >> text=Save mark");
await page.fill('.mark-form input[type="text"]', "Reef <b>&");
await page.click(".mark-form label:has-text('Fish')");
await page.fill(".mark-form textarea", "Ledge on the west side");
await shot("mark-form");
await page.click(".mark-form >> text=Save");
check((await readout()).includes("🐟 Reef <b>&"), "saved mark shows in the readout, name as plain text");
const [m] = await stored();
check(m?.type === "fish" && Math.abs(m.lat - at[1]) < 1e-4 && Math.abs(m.lon - at[0]) < 1e-4, "stored at the tapped spot");
await page.reload();
await ready();
await page.waitForFunction(() => window.__fishtopoMap.queryRenderedFeatures({ layers: ["marks"] }).length > 0);
check(true, "mark is drawn after a reload");
await shot("mark-map");

// A tap near the mark picks it; edit it
const p = await page.evaluate((ll) => window.__fishtopoMap.project(ll), at);
await page.mouse.click(p.x + 7, p.y - 6);
check((await readout()).includes("Reef"), "a tap beside the mark picks it");
await page.click("#readout >> text=Edit mark");
await page.fill('.mark-form input[type="text"]', "Reef 2");
await page.click(".mark-form >> text=Save");
await readout();
check((await stored()).length === 1 && (await stored())[0].name === "Reef 2", "edit changes the same mark");

// GPX out, then the same file plus another app's file in
await page.click('button[title="Marks"]');
const [dl] = await Promise.all([page.waitForEvent("download"), page.click("text=Export GPX")]);
const gpx = readFileSync(await dl.path(), "utf8");
check(gpx.includes("<name>Reef 2</name>") && gpx.includes("<type>fish</type>"), "GPX export has the mark");
const importGpx = async (name, text) => {
  await page.setInputFiles('#sheet input[type="file"]', { name, mimeType: "application/gpx+xml", buffer: Buffer.from(text) });
  await page.waitForFunction((n) => {
    const t = document.querySelector("#sheet .message")?.textContent;
    return t && t !== n;
  }, importGpx.last ?? "");
  return (importGpx.last = await page.textContent("#sheet .message"));
};
check((await importGpx("own.gpx", gpx)) === "0 imported, 1 already here.", "importing the export adds nothing");
const other =
  '<gpx xmlns="http://www.topografix.com/GPX/1/0"><wpt lat="37.5" lon="-122.5"><name>Harbor &amp; co</name><cmt>slip</cmt><sym>Anchor</sym></wpt>' +
  '<wpt lat="x" lon="1"/></gpx>';
check((await importGpx("other.gpx", other)) === "1 imported.", "another app's waypoint imports, a bad one is skipped");
check((await stored()).some((x) => x.name === "Harbor & co" && x.note === "slip"), "its name and comment are kept");
check((await importGpx("bad.gpx", "hello")).includes("isn't a GPX file"), "a file that isn't GPX says so");
check((await stored()).length === 2, "and changes nothing");
await shot("mark-list");

// From the list to the map, then delete
await page.click(".mark-list >> text=Reef 2");
check((await readout()).includes("Reef 2"), "list entry goes to the mark");
await page.click("#readout >> text=Edit mark");
await page.click(".mark-form >> text=Delete");
check(!(await readout()).includes("Reef 2") && (await stored()).length === 1, "delete removes it");

// Sun times
await page.click("#readout >> text=Sun, weather");
await page.fill('#sheet input[type="date"]', "2026-12-19");
await page.dispatchEvent('#sheet input[type="date"]', "change");
const sun = await page.textContent(".sun-times");
check(/First light6:5[012] AM PSTSunrise7:(19|20|21) AM PSTSunset4:5[345] PM PSTLast light5:2[345] PM PST/.test(sun), `sun times: ${sun}`);
check(/^https:\/\/www\.windy\.com\/37\.\d+\/-122\.\d+\/waves\?37\./.test(await page.getAttribute("#sheet a", "href")), "windy.com link");
await shot("sun");
await page.keyboard.press("Escape");
check((await page.isHidden("#sheet")) && (await page.isVisible("#readout")), "Escape closes the sheet, the readout is back");

// Marks that can't be read are never overwritten
await page.evaluate(() => localStorage.setItem("fishtopo.marks", "damaged"));
const before = errors.length;
await page.click("#readout >> text=/(Save|Edit) mark/");
await page.click(".mark-form >> text=Save");
errors.splice(before); // the console error is expected here
check((await page.evaluate(() => localStorage.getItem("fishtopo.marks"))) === "damaged", "unreadable stored marks are left alone");

await browser.close();
if (errors.length) {
  console.error("FAIL\n" + errors.join("\n"));
  process.exit(1);
}
console.log("ok");
