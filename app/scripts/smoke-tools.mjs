// Browser test of the tools against a running dev server: measuring, marks (save, edit, reload, GPX out
// and in, delete) and sun times. Uses a fresh browser profile, so no real marks are touched.
//   node scripts/smoke-tools.mjs [--url http://localhost:5173/] [--browser webkit] [--width 390 --height 844]
//     [--shots DIR]   (saves a screenshot of each tool)
//     [--part tools|view]   (half of it: measure, marks, sun; or layers, sheets, share. They can run side by side)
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
    part: { type: "string" },
  },
});
const browser =
  o.browser === "webkit"
    ? await webkit.launch()
    : await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
const context = await browser.newContext({ viewport: { width: +o.width, height: +o.height }, deviceScaleFactor: 2 });
const page = await context.newPage();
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
  await page.waitForSelector('button[title="Marks"]', { timeout: 30_000 });
  await page.evaluate(() => window.__fishtopoMap.jumpTo({ center: [-122.52, 37.6], zoom: 14 }));
  await page.waitForFunction(() => window.__fishtopoMap.loaded() && window.__fishtopoMap.areTilesLoaded());
  await page.waitForFunction(() => !document.querySelector(".maplibregl-compact-show"));
};
const tap = async (lon, lat) => {
  const p = await page.evaluate((ll) => window.__fishtopoMap.project(ll), [lon, lat]);
  await page.mouse.click(p.x, p.y);
};
/** Every control on screen takes a touch over at least 48 × 48 px (45 for rounding and shared edges): found by
 * probing outwards from its middle. The base map's credits in the ⓘ popup are left out. */
const targets = async (where) => {
  await page.waitForFunction(() => !document.getElementById("sheet").getAnimations().length);
  const small = await page.evaluate(() => {
    const out = [];
    for (const e of document.querySelectorAll('button, summary, a[href]:not([target="_blank"][href*="open"]), label, input, textarea')) {
      const el = e.closest("label") ?? e;
      el.scrollIntoView({ block: "nearest" });
      const r = el.getBoundingClientRect();
      if (!r.width || !el.checkVisibility()) continue;
      const [x, y] = [r.x + Math.min(r.width / 2, 100), r.y + r.height / 2];
      const hit = (dx, dy) => el.contains(document.elementFromPoint(x + dx, y + dy));
      if (!hit(0, 0)) continue; // scrolled away or covered
      const reach = (dx, dy) => {
        let n = 0;
        while (n < 200 && hit(dx * (n + 1), dy * (n + 1))) n++;
        return n;
      };
      const [w, h] = [reach(-1, 0) + reach(1, 0) + 1, reach(0, -1) + reach(0, 1) + 1];
      if (w < 45 || h < 45) out.push(`${(el.ariaLabel || el.textContent || el.className).trim().slice(0, 30)} ${w}×${h}`);
    }
    return out;
  });
  check(!small.length, `${where}: controls are big enough to hit ${small.join(", ")}`);
};
/** Where the × sits: its centre from the card's top and right edges, its size and its stroke. */
const cross = (card) =>
  page.evaluate((c) => {
    const [r, b, s] = [c, `${c} .close`, `${c} .close svg`].map((q) => document.querySelector(q).getBoundingClientRect());
    const stroke = getComputedStyle(document.querySelector(`${c} .close path`)).strokeWidth;
    return [r.right - (s.left + s.right) / 2, (s.top + s.bottom) / 2 - r.top, s.width, b.width, b.height, stroke].map((v) => (typeof v === "number" ? Math.round(v) : v)).join();
  }, card);
/** What the marks store holds, notes of deleted marks included. */
const entries = () =>
  page.evaluate(
    () =>
      new Promise((ok, fail) => {
        const r = indexedDB.open("fishtopo");
        r.onerror = () => fail(r.error);
        r.onsuccess = () => {
          const all = r.result.transaction("marks").objectStore("marks").getAll();
          all.onerror = () => fail(all.error);
          all.onsuccess = () => (r.result.close(), ok(all.result));
        };
      }),
  );
const stored = async () => (await entries()).filter((x) => !x.deleted);
const drawn = (n) =>
  page.waitForFunction((k) => window.__fishtopoMap.getSource("marks")?.serialize().data.features?.length === k, n, { timeout: 10_000 }).then(() => true, () => false);
const readout = async () => {
  await page.waitForSelector("#readout:not([hidden])");
  await page.waitForFunction(() => !document.getElementById("readout-body").textContent.startsWith("Depth …")); // it follows
  return page.textContent("#readout-body");
};

await page.addInitScript(() => localStorage.setItem("fishtopo.notice", "1")); // the first-visit notice, answered
await page.goto(o.url);
await ready();

if (o.part !== "view") {
  // Measure: three points, 0.6 + 0.6 nm north (0.01° of latitude each)
  await tap(-122.52, 37.593);
  await readout();
  await page.click("#readout >> text=Measure");
  await page.waitForTimeout(400); // apart, or MapLibre reads two taps as a double click
  await tap(-122.52, 37.603);
  check(/^0\.60 nm · (000|359)°\sT$/.test(await page.textContent(".measure-text")), "one leg: 0.60 nm north");
  await page.waitForTimeout(400);
  await tap(-122.514, 37.603);
  check(/^Total 0\.8\d nmLast leg 0\.2\d nm · 0(89|9[01])°/.test(await page.textContent(".measure-text")), "total and last leg");
  check(await page.isHidden("#readout"), "taps don't open the readout while measuring");
  await page.waitForFunction(() => window.__fishtopoMap.queryRenderedFeatures({ layers: ["measure-label"] }).length > 0);
  await shot("measure");
  await targets("measuring");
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
  await targets("readout");
  const readoutCross = await cross("#readout");
  await page.click("#readout >> text=Save mark");
  await page.fill('.mark-form input[type="text"]', "Reef <b>&");
  await page.click(".mark-form label:has-text('Fish')");
  await page.fill(".mark-form textarea", "Ledge on the west side");
  await shot("mark-form");
  await targets("mark form");
  const sheetCross = await cross("#sheet");
  check(sheetCross === readoutCross, `the × is the same on the readout and the sheet: ${readoutCross} / ${sheetCross}`);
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
  await targets("mark list");

  // From the list to the map, then delete
  await page.click(".mark-list >> text=Reef 2");
  check((await readout()).includes("Reef 2"), "list entry goes to the mark");
  await page.click("#readout >> text=Edit mark");
  await page.click(".mark-form >> text=Delete");
  check(!(await readout()).includes("Reef 2") && (await stored()).length === 1, "delete removes it");
  const gone = (await entries()).filter((x) => x.deleted);
  check(gone.length === 1 && gone[0].id === m.id && !("lat" in gone[0]) && !("name" in gone[0]), "only a note that it was deleted stays");

  // Sun times
  await page.click("#readout >> text=Sun, weather");
  await page.fill('#sheet input[type="date"]', "2026-12-19");
  await page.dispatchEvent('#sheet input[type="date"]', "change");
  const sun = await page.textContent(".sun-times");
  check(/First light6:5[012] AM PSTSunrise7:(19|20|21) AM PSTSunset4:5[345] PM PSTLast light5:2[345] PM PST/.test(sun), `sun times: ${sun}`);
  check(/^https:\/\/www\.windy\.com\/37\.\d+\/-122\.\d+\/waves\?37\./.test(await page.getAttribute("#sheet a", "href")), "windy.com link");
  await shot("sun");
  await targets("sun");
  await page.keyboard.press("Escape");
  await page.waitForSelector("#sheet", { state: "hidden" }); // it slides away
  check((await page.isHidden("#sheet")) && (await page.isVisible("#readout")), "Escape closes the sheet, the readout is back");

  // Marks of the old app (localStorage, before ADR-089) move to the store; the old text stays
  const oldMark = (id, name) => ({ id, name, type: "fish", note: "", lat: 37.602, lon: -122.519, created: "2026-12-19T20:00:00.000Z" });
  const putOld = (...marks) => page.evaluate((t) => localStorage.setItem("fishtopo.marks", t), JSON.stringify({ version: 1, marks }));
  await putOld(oldMark("old1", "Old 1"), oldMark("old2", "Old 2"));
  await page.reload();
  await ready();
  check((await drawn(3)) && (await stored()).filter((x) => x.changed === "2026-12-19T20:00:00.000Z").length === 2, "marks of the old app are moved");
  check((await page.evaluate(() => JSON.parse(localStorage.getItem("fishtopo.marks")).marks.length)) === 2, "their old text stays");
  const second = await context.newPage(); // another tab: deletes one of them
  await second.addInitScript(() => localStorage.setItem("fishtopo.notice", "1"));
  await second.goto(o.url);
  await second.waitForSelector('button[title="Marks"]', { timeout: 30_000 });
  second.on("dialog", (d) => d.accept());
  await second.click('button[title="Marks"]');
  await second.click(".mark-list >> text=Old 1");
  await second.waitForSelector("#readout:not([hidden]) >> text=Edit mark");
  const picked = (await second.textContent("#readout-body")).includes("Old 1") ? "Old 1" : "Old 2"; // same spot
  await second.click("#readout >> text=Edit mark");
  await second.click(".mark-form >> text=Delete");
  check(await drawn(2), "a mark deleted in another tab goes here too");
  await second.close();
  await page.reload();
  await ready();
  check((await drawn(2)) && !(await stored()).some((x) => x.name === picked), "a deleted mark isn't moved again");

  // An old text that can't be read is left alone, and doesn't stop new marks
  await page.evaluate(() => localStorage.setItem("fishtopo.marks", "damaged"));
  const before = errors.length;
  await page.waitForTimeout(400);
  await tap(-122.512, 37.598);
  await readout();
  await page.click("#readout >> text=Save mark");
  await page.click(".mark-form >> text=Save");
  await page.waitForSelector("#sheet", { state: "hidden" });
  check((await drawn(3)) && (await stored()).length === 3, "a new mark is saved beside an unreadable old text");
  await page.click('button[title="Marks"]');
  check(await page.waitForSelector("#sheet >> text=Some marks can't be read").then(() => true, () => false), "the list says some can't be read");
  await page.keyboard.press("Escape");
  errors.splice(before); // the console errors are expected here
  check((await page.evaluate(() => localStorage.getItem("fishtopo.marks"))) === "damaged", "unreadable stored marks are left alone");
}

if (o.part !== "tools") {
  // Share: a view with a pin, Photo and hazards off opens the same in a fresh profile
  await page.evaluate(() => localStorage.removeItem("fishtopo.marks"));
  await page.reload();
  await ready();
  const closed = () => page.waitForSelector("#sheet", { state: "hidden" }).then(() => true, () => false);
  const layers = async () => {
    await page.click('button[title="Layers"]');
    await page.waitForFunction(() => !document.getElementById("sheet").getAnimations().length);
  };
  check(await page.isHidden(".maplibregl-ctrl-zoom-in"), "no zoom buttons on a small screen");
  await layers();
  await page.click("#land-switch >> text=Photo");
  await page.click("#navaids-row");
  await shot("layers");
  await targets("layers");
  const scrolls = await page.evaluate(() => {
    document.getElementById("about").click();
    const { touchAction, overscrollBehaviorY } = getComputedStyle(document.querySelector(".sheet-body"));
    return `${touchAction} ${overscrollBehaviorY}`; // before anything is drawn
  });
  check(scrolls === "auto contain", `About scrolls by touch from the first moment, and only itself: ${scrolls}`);
  await targets("about");
  await shot("about");
  await page.click("#sheet .close");
  await page.waitForSelector("#sheet", { state: "hidden" });
  await page.click(".maplibregl-ctrl-attrib summary");
  await targets("info popup");
  await shot("info");
  await page.keyboard.press("Escape");
  await layers();
  await tap(-122.517, 37.602);
  check((await closed()) && (await page.isHidden("#readout")), "a tap on the map closes the sheet and does nothing else");
  await layers();
  check(!(await page.isChecked("#t-navaids")) && (await page.isChecked("#t-mpa")), "the switches keep their state");
  await page.click('button[title="Layers"]');
  check(await closed(), "a second press closes it");
  // Dragging its header: a little springs back, far down closes
  const drag = async (dy) => {
    const b = await page.locator("#sheet header").boundingBox();
    await page.mouse.move(b.x + b.width / 2, b.y + 12);
    await page.mouse.down();
    await page.mouse.move(b.x + b.width / 2, b.y + 12 + dy, { steps: 5 });
    await page.waitForTimeout(150); // held still: not a flick
    await page.mouse.up();
  };
  await layers();
  await drag(30);
  await page.waitForTimeout(400);
  check(await page.isVisible("#sheet.open"), "a short drag springs back");
  await drag(200);
  check(await closed(), "a long drag closes it");
  await page.waitForTimeout(400); // apart from the last tap
  await tap(-122.517, 37.602);
  const pinned = await readout();
  await page.click("#readout >> text=Share");
  const link = await page.inputValue('#sheet input[aria-label="Link"]');
  check(/#map=14\/37\.6\/-122\.52&pin=37\.60\d*,-122\.51\d*&land=photo&off=navaids$/.test(link), `link: ${link}`);
  await shot("share");
  await targets("share");
  const friend = await (await browser.newContext({ viewport: { width: 1200, height: 800 } })).newPage();
  friend.on("pageerror", (e) => errors.push(String(e)));
  await friend.addInitScript(() => localStorage.setItem("fishtopo.notice", "1"));
  const opened = async () => {
    await friend.waitForSelector("#readout:not([hidden])", { timeout: 30_000 });
    await friend.waitForFunction(() => !document.getElementById("readout-body").textContent.startsWith("Depth …"));
  };
  await friend.goto(link);
  await opened();
  const there = await friend.evaluate(() => {
    const m = window.__fishtopoMap;
    const { lat, lng } = m.getCenter();
    return { view: [m.getZoom(), +lat.toFixed(3), +lng.toFixed(3)].join(), land: ["land-topo", "land-photo"].filter((id) => m.getLayoutProperty(id, "visibility") !== "none").join(), nav: m.getLayoutProperty("navaids-icon", "visibility"), mpa: m.getLayoutProperty("mpa-fill", "visibility"), saved: localStorage.getItem("fishtopo-land") };
  });
  check(JSON.stringify(there) === JSON.stringify({ view: "14,37.6,-122.52", land: "land-photo", nav: "none", mpa: "visible", saved: null }), `opened: ${JSON.stringify(there)}`);
  check((await friend.textContent("#readout-body")).split("·")[0] === pinned.split("·")[0], "same depth at the pin");
  await friend.goto(link.replace(/#.*/, "#pin=37.59,-122.53")); // another link in the same tab
  await friend.waitForFunction(() => window.__fishtopoMap?.getZoom() === 15);
  await opened();
  check(/37° 35\.400′ N, 122° 31\.800′ W/.test(await friend.textContent("#readout-body")), "a second link in the same tab");
}

await browser.close();
if (errors.length) {
  console.error("FAIL\n" + errors.join("\n"));
  process.exit(1);
}
console.log("ok");
