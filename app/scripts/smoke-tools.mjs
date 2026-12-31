// Browser test of the tools against a running dev server: measuring, marks (save, edit, reload, GPX out
// and in, delete) and sun times. Uses a fresh browser profile, so no real marks are touched.
//   node scripts/smoke-tools.mjs [--url http://localhost:5173/] [--browser webkit] [--width 390 --height 844]
//     [--shots DIR]   (saves a screenshot of each tool)
//     [--part tools|library|record|trips|view|water]   (a part of it: measure, marks, sun; or folders, tracks, the list; or
//     recording; or the GPS after a lock, reminders, trim; or layers, sheets, share; or water temperature. They can run side by side)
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
// WebKit reports each request that a reload cuts off as an error of the page, "… due to access control checks".
// Left out only until the reload is done: at any other time that text is a real one (CORS).
let reloading = false;
const reload = async () => {
  reloading = true;
  await page.reload().finally(() => (reloading = false));
};
page.on("pageerror", (e) => (reloading && /due to access control checks\.?$/.test(e.message)) || errors.push(String(e)));
page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
let answer = ""; // to the next question for a name
let refuse = false;
let asked = ""; // the last question
page.on("dialog", (d) => {
  asked = d.message();
  return refuse ? d.dismiss() : d.accept(d.type() === "prompt" ? answer : undefined);
});
const check = (ok, what) => {
  console.log(`${ok ? "ok  " : "FAIL"} ${what}`);
  if (!ok) errors.push(what);
};
const shot = (name) => o.shots && page.screenshot({ path: `${o.shots}/${o.browser}-${name}.png` });
const ready = async () => {
  await page.waitForSelector('button[title="Marks and tracks"]', { timeout: 30_000 });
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
      el.scrollIntoView({ block: "center" }); // clear of the bar at the bottom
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
const entries = (store = "marks") =>
  page.evaluate(
    (s) =>
      new Promise((ok, fail) => {
        const r = indexedDB.open("fishtopo");
        r.onerror = () => fail(r.error);
        r.onsuccess = () => {
          const all = r.result.transaction(s).objectStore(s).getAll();
          all.onerror = () => fail(all.error);
          all.onsuccess = () => (r.result.close(), ok(all.result));
        };
      }),
    store,
  );
const stored = async () => (await entries()).filter((x) => !x.deleted);
const drawn = (n) =>
  page.waitForFunction((k) => window.__fishtopoMap.getSource("marks")?.serialize().data.features?.length === k, n, { timeout: 10_000 }).then(() => true, () => false);
const readout = async () => {
  await page.waitForSelector("#readout:not([hidden])");
  await page.waitForFunction(() => !document.getElementById("readout-body").textContent.startsWith("Depth …")); // it follows
  return page.textContent("#readout-body");
};

/** Leave nothing behind for the other parts. */
const wipe = async () => {
  await page.evaluate(
    () =>
      new Promise((ok) => {
        const r = indexedDB.open("fishtopo");
        r.onsuccess = () => {
          const names = [...r.result.objectStoreNames];
          const t = r.result.transaction(names, "readwrite");
          for (const n of names) t.objectStore(n).clear();
          t.oncomplete = () => (r.result.close(), ok());
        };
      }),
  );
  await reload();
  await ready();
};
/** Import a file in the open list; what the list says then. */
const importGpx = async (name, text) => {
  await page.evaluate(() => document.querySelector("#sheet .message")?.replaceChildren()); // two in a row may say the same
  await page.setInputFiles('#sheet input[type="file"]', { name, mimeType: "application/gpx+xml", buffer: Buffer.from(text) });
  await page.waitForFunction(() => document.querySelector("#sheet .message")?.textContent);
  return page.textContent("#sheet .message");
};

await page.addInitScript(() => localStorage.setItem("fishtopo.notice", "1")); // the first-visit notice, answered
await page.goto(o.url);
await ready();

if (!o.part || o.part === "library") {
  // Mark my position: saved at one tap, with a way back; a rough position is asked about; closing the card stops it
  const gps = async (latitude, longitude, accuracy) => context.setGeolocation({ latitude, longitude, accuracy });
  await context.grantPermissions(["geolocation"]);
  await gps(37.603, -122.518, 4);
  await page.click('button[title="Mark my position"]');
  await page.waitForSelector("#readout >> text=Undo");
  const here = await readout();
  check(/Spot 1Saved \d+:\d\d [AP]M P[SD]T, position good to 14 ft/.test(here), `my position is saved: ${here}`);
  check((await stored()).length === 1 && Math.abs((await stored())[0].lat - 37.603) < 1e-6, "where the GPS says");
  await shot("mark-here");
  await targets("mark just saved");
  await page.click("#readout >> text=Undo");
  check((await drawn(0)) && !(await stored()).length && (await page.isHidden("#readout")), "undo takes it back");
  await gps(37.8, -122.7, 5); // off screen
  await page.click('button[title="Mark my position"]');
  await page.waitForSelector("#readout >> text=Undo");
  check(await page.evaluate(() => window.__fishtopoMap.getBounds().contains([-122.7, 37.8])), "the map goes there if it's off screen");
  await page.click("#readout >> text=Undo");
  await drawn(0);
  await gps(37.603, -122.518, 100);
  refuse = true;
  await page.click('button[title="Mark my position"]');
  await page.waitForFunction(() => document.getElementById("readout").hidden, null, { timeout: 15_000 });
  check(/about 329 ft/.test(asked) && !(await stored()).length, `a rough position is asked about: ${asked}`);
  refuse = false;
  asked = "";
  await page.click('button[title="Mark my position"]');
  await page.click("#readout .close");
  await page.waitForTimeout(6_000); // longer than it waits for a better position
  check(!asked && !(await stored()).length, "closing the card stops it");
  await page.evaluate(() => window.__fishtopoMap.jumpTo({ center: [-122.52, 37.6], zoom: 14 }));

  // Folders, tracks and the list (ADR-092). Two tracks (one without times, one in two parts) and a route of another app
  const all = (store) =>
    page.evaluate(
      (s) =>
        new Promise((ok) => {
          const r = indexedDB.open("fishtopo");
          r.onsuccess = () => {
            const q = r.result.transaction(s).objectStore(s).getAll();
            q.onsuccess = () => (r.result.close(), ok(q.result.filter((x) => !x.deleted)));
          };
        }),
      store,
    );
  const lines = (n) =>
    page.waitForFunction((k) => window.__fishtopoMap.getSource("tracks")?.serialize().data.features?.length === k, n, { timeout: 10_000 }).then(() => true, () => false);
  const until = async (what, test) => {
    for (let i = 0; i < 50; i++) {
      if (await test()) return check(true, what);
      await page.waitForTimeout(100);
    }
    check(false, what);
  };
  const pt = (lat, lon, time) => `<trkpt lat="${lat}" lon="${lon}">${time ? `<ele>1</ele><time>2026-12-20T${time}Z</time>` : ""}</trkpt>`;
  const trip =
    '<gpx xmlns="http://www.topografix.com/GPX/1/1" creator="Other"><rte><name>R</name></rte>' +
    `<trk><name>Drift</name><trkseg>${pt(37.6, -122.53, "15:00:00")}${pt(37.61, -122.53, "15:30:00")}</trkseg><trkseg>${pt(37.612, -122.53, "16:00:00")}${pt(37.62, -122.53, "17:10:00")}</trkseg></trk>` +
    `<trk><name>Old route</name><trkseg>${pt(37.59, -122.54)}${pt(37.6, -122.55)}</trkseg></trk>` +
    '<wpt lat="37.605" lon="-122.535"><name>Trip spot</name></wpt></gpx>';
  await page.click('button[title="Marks and tracks"]');
  const harbor = '<gpx xmlns="http://www.topografix.com/GPX/1/1"><wpt lat="37.5" lon="-122.5"><name>Harbor &amp; co</name><cmt>slip</cmt></wpt></gpx>';
  await importGpx("harbor.gpx", harbor);
  const said = await importGpx("Dec trip.gpx", trip);
  check(said === "Imported 1 mark and 2 tracks into “Dec trip”. 1 route was left out: FishTopo has no routes yet.", `import of tracks: ${said}`);
  check(await lines(3), "tracks are drawn, one line per part");
  const row = (name) => page.locator(".library li:not(.inside)", { hasText: name }).first();
  check(/1\.\d+ nm · 2 h 10 min · Dec 20, 2026/.test(await row("Drift").textContent()), `track in the list: ${await row("Drift").textContent()}`);
  check(/^Track: |^Old route\d\.\d+ nm$/.test(await row("Old route").textContent()), "one without times has its distance only");
  await shot("library");
  await targets("library");
  check((await importGpx("Dec trip.gpx", trip)).startsWith("Nothing new: 3 already here."), "the same file again adds nothing");
  // Undo: gone with its folder; the file's marks are known again after a rename; what was changed since is kept
  const undoImport = async () => {
    await page.click("#sheet .said >> text=Undo");
    await page.waitForFunction(() => document.querySelector("#sheet .message")?.textContent.startsWith("Import undone"));
    return page.textContent("#sheet .message");
  };
  const before = JSON.stringify([await all("marks"), await all("tracks"), await all("folders"), (await all("points")).length]);
  const reefs = '<gpx xmlns="http://www.topografix.com/GPX/1/1" creator="Other"><wpt lat="37.7" lon="-122.6"><name>U1</name></wpt><wpt lat="37.71" lon="-122.6"><name>U2</name></wpt>' +
    `<trk><name>U3</name><trkseg>${pt(37.7, -122.6)}${pt(37.71, -122.61)}</trkseg></trk></gpx>`;
  check((await importGpx("reefs.gpx", reefs)) === "Imported 2 marks and 1 track into “reefs”.", "another import");
  await targets("list with Undo");
  await shot("library-undo");
  check((await undoImport()) === "Import undone.", "is undone");
  check(JSON.stringify([await all("marks"), await all("tracks"), await all("folders"), (await all("points")).length]) === before, "and everything is as before");
  await importGpx("reefs.gpx", reefs);
  await page.evaluate(
    () =>
      new Promise((ok) => {
        const r = indexedDB.open("fishtopo");
        r.onsuccess = () => {
          const t = r.result.transaction("marks", "readwrite");
          const s = t.objectStore("marks");
          s.getAll().onsuccess = (ev) => {
            const m = ev.target.result.find((x) => x.name === "U1");
            s.put({ ...m, name: "Honey hole", changed: new Date(Date.now() + 5).toISOString() });
          };
          t.oncomplete = () => (r.result.close(), ok());
        };
      }),
  );
  check((await undoImport()) === "Import undone. 1 changed since is kept.", "a mark edited since the import is kept");
  check((await all("marks")).some((x) => x.name === "Honey hole") && (await all("folders")).some((f) => f.name === "reefs"), "with its folder");
  check((await importGpx("reefs.gpx", reefs)) === "Imported 1 mark and 1 track into “reefs”, 1 already here.", "and known again under its new name");
  await undoImport();
  // Back to where the next steps expect it
  await page.click(".actions >> text=Select");
  await page.fill(".find input", "Honey hole");
  await page.click(".chosen >> text=All");
  await page.click(".actions >> text=Delete");
  await until("the edited mark is deleted", async () => !(await all("marks")).some((x) => x.name === "Honey hole"));
  await page.fill(".find input", "");
  await page.click(".chosen >> text=Done");
  await row("reefs").locator(".more").click();
  await page.click(".mark-form >> text=Delete");
  await row("reefs").waitFor({ state: "detached" });

  // Search, filter
  await page.fill(".find input", "trip drift");
  check((await page.locator(".library .main").count()) === 1 && (await row("Drift").textContent()).includes("Dec trip"), "search by name and folder");
  await shot("library-search");
  await page.fill(".find input", "");
  await page.click(".segments >> text=Tracks");
  check((await page.locator(".library li:not(.inside):not(.folder)").count()) === 2, "tracks only");
  await page.click(".segments >> text=All");

  // Folder: hide, colour, rename; then a hidden track opened from the list
  await row("Dec trip").locator(".eye").click();
  check((await lines(0)) && (await drawn(1)), "hiding a folder hides what is in it");
  await row("Drift").locator(".main").click();
  check((await lines(2)) && (await page.textContent("#readout-body")).includes("7:00 AM PST to 9:10 AM PST"), "a hidden track shows while its card is open");
  await shot("track-card");
  await targets("track card");
  await page.click("#readout .close");
  check(await lines(0), "and is hidden again after");
  await page.click('button[title="Marks and tracks"]');
  await row("Dec trip").locator(".eye").click();
  check(await lines(3), "showing the folder shows them again");
  await row("Dec trip").locator(".more").click();
  await page.fill('.mark-form input[type="text"]', "Pedro");
  check(!(await page.locator(".mark-form .colors").count()), "a folder has no color");
  await shot("folder-form");
  await targets("folder form");
  await page.click(".mark-form >> text=Save");
  await row("Pedro").waitFor();
  const colors = () => page.evaluate(() => window.__fishtopoMap.getSource("tracks").serialize().data.features.map((f) => f.properties.color).join());
  // Folders had colours until 2026-12-29: what is in them takes them over, as stored here and from an old file (ADR-097)
  await page.evaluate(
    () =>
      new Promise((ok) => {
        const r = indexedDB.open("fishtopo");
        r.onsuccess = () => {
          const t = r.result.transaction("folders", "readwrite");
          const s = t.objectStore("folders");
          s.getAll().onsuccess = (ev) => s.put({ ...ev.target.result.find((x) => x.name === "Pedro"), color: "orange" });
          t.oncomplete = () => (r.result.close(), ok());
        };
      }),
  );
  await reload();
  await ready();
  await until("an old folder's color goes to its tracks", async () => (await colors()) === "#f57c00,#f57c00,#f57c00");
  check((await all("tracks")).every((t) => t.color === "orange") && (await all("folders")).every((f) => !("color" in f)), "and is stored there, not on the folder");
  await page.click('button[title="Marks and tracks"]');
  const wpt = (name, lat, ext) => `<wpt lat="${lat}" lon="-122.7"><name>${name}</name><type>rockfish</type><extensions><ft:folder>Old</ft:folder>${ext}</extensions></wpt>`;
  await importGpx(
    "old.gpx",
    '<gpx xmlns="http://www.topografix.com/GPX/1/1" xmlns:ft="https://fishtopo.com/gpx/1" creator="FishTopo"><metadata><extensions><ft:info><ft:name>Old</ft:name><ft:color>green</ft:color></ft:info></extensions></metadata>' +
      `${wpt("O1", 37.7, "")}${wpt("O2", 37.71, "<ft:color>blue</ft:color>")}</gpx>`,
  );
  const olds = (await all("marks")).filter((x) => /^O\d$/.test(x.name)).map((x) => x.name + x.color).sort().join();
  check(olds === "O1green,O2blue" && (await all("folders")).every((f) => !("color" in f)), `the same from an old file: ${olds}`);
  await undoImport();

  // Several at once: into a new folder, and a colour of their own
  await page.click(".actions >> text=Select");
  await row("Old route").locator("input").check();
  await row("Harbor & co").locator("input").check();
  check((await page.textContent(".chosen span")) === "2 selected", "two are chosen");
  await shot("library-select");
  const tops = await page.$$eval(".actions .line:nth-child(2) > *", (els) => els.map((e) => Math.round(e.getBoundingClientRect().top)));
  check(tops.length === 4 && new Set(tops).size === 1, "move, color, show and hide are on one line");
  await targets("choosing");
  answer = "Second";
  await page.selectOption('.actions select[aria-label="Move to folder"]', { label: "New folder…" });
  await until("they are moved to a new folder", async () => {
    const id = (await all("folders")).find((f) => f.name === "Second")?.id;
    return id && [...(await all("marks")), ...(await all("tracks"))].filter((x) => x.folder === id).length === 2;
  });
  await page.selectOption('.actions select[aria-label="Color"]', { label: "Blue" });
  await until("and get a color of their own", async () => (await colors()).includes("#1e6fe0"));
  await page.click(".actions >> text=Hide");
  check((await lines(2)) && (await drawn(1)), "and are hidden");
  await page.click(".chosen >> text=Done");
  await shot("library-folders");

  // The backup, after everything is deleted, brings it all back
  const summary = async () => {
    const names = new Map((await all("folders")).map((f) => [f.id, f.name]));
    const items = [...(await all("marks")), ...(await all("tracks"))].map((x) => [x.name, names.get(x.folder), x.color, x.hidden, x.start, x.count, x.distance?.toFixed(1), x.created, x.id]);
    return JSON.stringify([items.sort((a, b) => (a[0] < b[0] ? -1 : 1)), (await all("folders")).map((f) => [f.name, f.color]).sort()]);
  };
  const was = await summary();
  const [full] = await Promise.all([page.waitForEvent("download"), page.click(".actions >> text=Export")]);
  const backup = readFileSync(await full.path(), "utf8");
  check(/^fishtopo-\d{4}-\d\d-\d\d\.gpx$/.test(full.suggestedFilename()), "the backup's name has the date");
  await page.click(".actions >> text=Select");
  await page.click(".chosen >> text=All");
  const deletedAt = Date.now();
  await page.click(".actions >> text=Delete");
  await until("all are deleted, with their points", async () => !(await all("marks")).length && !(await all("tracks")).length && !(await all("points")).length);
  await page.click(".chosen >> text=Done");
  for (const f of ["Pedro", "Second"]) {
    await row(f).locator(".more").click();
    await page.click(".mark-form >> text=Delete");
    await row(f).waitFor({ state: "detached" });
  }
  check((await importGpx("backup.gpx", backup)) === "Imported 2 marks and 2 tracks.", "the backup is imported");
  check((await summary()) === was, "with folders, colors, hidden ones, times and points as they were");
  const restored = [...(await all("marks")), ...(await all("tracks")), ...(await all("folders"))];
  check(restored.every((x) => Date.parse(x.changed) >= deletedAt), "as changes of now, so that a later sync won't delete them again");

  // Deleting a folder keeps what is in it
  await row("Pedro").locator(".more").click();
  await page.click(".mark-form >> text=Delete");
  await row("Pedro").waitFor({ state: "detached" });
  check((await all("tracks")).length === 2 && (await lines(2)), "deleting a folder keeps its tracks");

  // A track from the map: named in the readout; rename, delete
  await page.keyboard.press("Escape");
  await page.evaluate(() => window.__fishtopoMap.jumpTo({ center: [-122.53, 37.605], zoom: 14 }));
  await page.waitForFunction(() => window.__fishtopoMap.queryRenderedFeatures({ layers: ["tracks-casing"] }).length > 0);
  await page.waitForTimeout(400);
  await tap(-122.53, 37.608);
  await readout();
  await targets("readout on a track");
  await shot("readout-track");
  await page.click("#readout .track-link");
  await page.click("#readout >> text=Edit track");
  await page.fill('.mark-form input[type="text"]', "Drift 2");
  await targets("track form");
  await shot("track-form");
  await page.click(".mark-form >> text=Save");
  await until("a track is renamed", async () => (await page.textContent("#readout-body")).includes("Drift 2"));
  await page.click("#readout >> text=Edit track");
  await page.click(".mark-form >> text=Delete");
  check((await lines(0)) && (await page.isHidden("#readout")), "a track is deleted");

  await wipe();
}

if (!o.part || o.part === "tools") {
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
  const nameNow = () => page.inputValue('.mark-form input[type="text"]');
  const names = [await nameNow()];
  await page.click(".types >> text=Salmon");
  names.push(await nameNow());
  await page.fill('.mark-form input[type="text"]', "Reef <b>&");
  await page.click(".mark-form label:has-text('Rockfish')");
  names.push(await nameNow());
  check(names.join() === "Spot 1,Salmon 1,Reef <b>&", `the name goes with the type until it is edited: ${names}`);
  const iconOf = (type) => page.$eval(`.types input[value="${type}"] + span circle`, (c) => c.getAttribute("fill"));
  const look = async () => [await iconOf("rockfish"), await iconOf("striper")].join();
  check((await look()) === "#e8391d,#111111", `each type has its own color in the form: ${await look()}`);
  await page.click('.mark-form label[title="Blue"]');
  check((await look()) === "#1e6fe0,#111111", "the chosen one shows the color picked");
  await page.click('.mark-form label[title="Vermilion"]');
  check((await look()) === "#e8391d,#111111", "and its own again when that is picked");
  await page.fill(".mark-form textarea", "Ledge on the west side");
  await shot("mark-form");
  await targets("mark form");
  const sheetCross = await cross("#sheet");
  check(sheetCross === readoutCross, `the × is the same on the readout and the sheet: ${readoutCross} / ${sheetCross}`);
  await page.click(".mark-form >> text=Save");
  check((await readout()).includes("Reef <b>&") && (await page.isVisible('#readout .badge[aria-label="Rockfish"]')), "saved mark shows in the readout, name as plain text");
  const [m] = await stored();
  check(m?.type === "rockfish" && Math.abs(m.lat - at[1]) < 1e-4 && Math.abs(m.lon - at[0]) < 1e-4, "stored at the tapped spot");
  await reload();
  await ready();
  await page.waitForFunction(() => window.__fishtopoMap.queryRenderedFeatures({ layers: ["marks"] }).length > 0);
  check(true, "mark is drawn after a reload");
  const named = (n) => page.waitForFunction((k) => window.__fishtopoMap.queryRenderedFeatures({ layers: ["mark-names"] }).length === k, n, { timeout: 10_000 }).then(() => true, () => false);
  check(await named(1), "with its name");
  const zoomTo = (z) => page.evaluate((zoom) => window.__fishtopoMap.jumpTo({ zoom }), z);
  const zoom = await page.evaluate(() => window.__fishtopoMap.getZoom());
  await zoomTo(11.5);
  check(await named(0), "but not from far away");
  await zoomTo(zoom);
  await named(1);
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
  check((await stored())[0].color === "red", "its color is stored with it");

  // A new mark starts like the last one, as it is after editing: in the form, and at one tap
  await page.click("#readout >> text=Edit mark");
  answer = "Reefs";
  await page.selectOption(".mark-form select", { label: "New folder…" });
  const colorNow = () => page.$eval(".mark-form", (f) => [f.querySelector(".colors :checked").ariaLabel, f.querySelector(".types :checked + span circle").getAttribute("fill")].join());
  await page.click(".types >> text=Lingcod");
  check((await colorNow()) === "Turquoise,#00b8d4", `another type brings its color to a mark that had its type's: ${await colorNow()}`);
  await page.click(".types >> text=Rockfish");
  await page.click('.mark-form label[title="Blue"]');
  await page.click(".mark-form >> text=Save");
  await page.waitForSelector("#sheet", { state: "hidden" });
  await readout();
  await page.click("#readout >> text=Edit mark");
  await page.click(".types >> text=Lingcod");
  check((await colorNow()) === "Blue,#1e6fe0", `but not to one with a color picked before: ${await colorNow()}`);
  await page.keyboard.press("Escape");
  await page.waitForSelector("#sheet", { state: "hidden" });
  await page.waitForTimeout(400);
  await tap(-122.512, 37.598);
  await readout();
  await page.click("#readout >> text=Save mark");
  const form = await page.$eval(".mark-form", (f) => [f.querySelector(".types :checked").value, f.querySelector("select").selectedOptions[0].text, f.querySelector(".colors :checked").ariaLabel].join());
  check(form === "rockfish,Reefs,Blue", `a new mark starts with the last one's type, folder and color: ${form}`);
  await page.click(".types >> text=Lingcod");
  check((await colorNow()) === "Turquoise,#00b8d4", `another type starts with its own color: ${await colorNow()}`);
  check((await nameNow()) === "Lingcod 1", "and its own name");
  await page.click(".types >> text=Rockfish");
  check((await colorNow()) === "Blue,#1e6fe0", `and back again is as at first: ${await colorNow()}`);
  await page.click('.mark-form label[title="Orange"]');
  await page.click(".types >> text=Salmon");
  check((await colorNow()) === "Orange,#f57c00", `a color picked in the form stays: ${await colorNow()}`);
  await page.keyboard.press("Escape");
  await page.waitForSelector("#sheet", { state: "hidden" });
  await context.grantPermissions(["geolocation"]);
  await context.setGeolocation({ latitude: 37.603, longitude: -122.518, accuracy: 4 });
  await page.click('button[title="Mark my position"]');
  await page.waitForSelector("#readout >> text=Undo");
  check((await readout()).includes("Saved in “Reefs”"), "my position goes in the same folder, and says so");
  const [one, two] = await stored();
  check(one.type === two.type && one.folder && one.folder === two.folder && one.color === two.color, "with the same type and color");
  await page.click("#readout >> text=Undo");
  await drawn(1);

  // GPX out, then the same file plus another app's file in
  await page.click('button[title="Marks and tracks"]');
  const [dl] = await Promise.all([page.waitForEvent("download"), page.click(".actions >> text=Export")]);
  const gpx = readFileSync(await dl.path(), "utf8");
  check(gpx.includes("<name>Reef 2</name>") && gpx.includes("<type>rockfish</type>"), "GPX export has the mark");
  check((await importGpx("own.gpx", gpx)) === "Nothing new: 1 already here.", "importing the export adds nothing");
  const edited = (time) => gpx.replace("<name>Reef 2</name>", "<name>Reef 3</name>").replace(/<ft:changed>[^<]*/g, `<ft:changed>${time}`);
  check((await importGpx("older.gpx", edited("2020-01-01T00:00:00Z"))) === "Nothing new: 1 already here.", "an older version of a mark changes nothing");
  // from a clock that is ahead: counts as now
  check((await importGpx("newer.gpx", edited("2099-01-01T00:00:00Z"))) === "Updated 1 mark.", "a newer one updates it");
  const [now] = await stored();
  check(now.name === "Reef 3" && Date.parse(now.changed) <= Date.now(), "with its new name, and no time in the future");
  await page.click("#sheet .said >> text=Undo");
  await page.waitForFunction(() => document.querySelector("#sheet .message")?.textContent === "Import undone.");
  check((await stored())[0].name === "Reef 2", "undo brings the older version back");
  await importGpx("newer.gpx", edited("2099-01-01T00:00:00Z"));
  check((await importGpx("own.gpx", gpx)) === "Nothing new: 1 already here.", "the export from before knows it again under its new name");
  await importGpx("back.gpx", gpx.replace(/<ft:changed>[^<]*/g, "<ft:changed>2099-01-01T00:00:00Z"));
  const other =
    '<gpx xmlns="http://www.topografix.com/GPX/1/0"><wpt lat="37.5" lon="-122.5"><name>Harbor &amp; co</name><cmt>slip</cmt><sym>Anchor</sym></wpt>' +
    '<wpt lat="x" lon="1"/></gpx>';
  check((await importGpx("other.gpx", other)) === "Imported 1 mark.", "another app's waypoint imports, a bad one is skipped");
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
  const gone = (await entries()).filter((x) => x.deleted && x.id === m.id);
  check(gone.length === 1 && !("lat" in gone[0]) && !("name" in gone[0]), "only a note that it was deleted stays");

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
  await reload();
  await ready();
  check((await drawn(3)) && (await stored()).filter((x) => x.changed === "2026-12-19T20:00:00.000Z").length === 2, "marks of the old app are moved");
  check((await page.evaluate(() => JSON.parse(localStorage.getItem("fishtopo.marks")).marks.length)) === 2, "their old text stays");
  const second = await context.newPage(); // another tab: deletes one of them
  await second.addInitScript(() => localStorage.setItem("fishtopo.notice", "1"));
  await second.goto(o.url);
  await second.waitForSelector('button[title="Marks and tracks"]', { timeout: 30_000 });
  second.on("dialog", (d) => d.accept());
  await second.click('button[title="Marks and tracks"]');
  await second.click(".mark-list >> text=Old 1");
  await second.waitForSelector("#readout:not([hidden]) >> text=Edit mark");
  const picked = (await second.textContent("#readout-body")).includes("Old 1") ? "Old 1" : "Old 2"; // same spot
  await second.click("#readout >> text=Edit mark");
  await second.click(".mark-form >> text=Delete");
  check(await drawn(2), "a mark deleted in another tab goes here too");
  await second.close();
  await reload();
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
  await page.click('button[title="Marks and tracks"]');
  check(await page.waitForSelector("#sheet >> text=Some marks can't be read").then(() => true, () => false), "the list says some can't be read");
  await page.keyboard.press("Escape");
  errors.splice(before); // the console errors are expected here
  check((await page.evaluate(() => localStorage.getItem("fishtopo.marks"))) === "damaged", "unreadable stored marks are left alone");

  // A database from before tracks and folders (version 1) keeps its marks
  await page.evaluate(
    (m) =>
      new Promise((ok, fail) => {
        localStorage.removeItem("fishtopo.marks");
        const gone = indexedDB.deleteDatabase("fishtopo");
        gone.onerror = () => fail(gone.error);
        gone.onsuccess = () => {
          const r = indexedDB.open("fishtopo", 1);
          r.onupgradeneeded = () => {
            r.result.createObjectStore("marks", { keyPath: "id" }).put(m);
            r.result.createObjectStore("meta");
          };
          r.onsuccess = () => (r.result.close(), ok());
        };
      }),
    { ...oldMark("v1", "Version 1"), changed: "2026-12-27T20:00:00.000Z" },
  );
  await reload();
  await ready();
  check((await drawn(1)) && (await stored())[0].name === "Version 1", "marks of the first database version are kept");

  // A type this version doesn't have (the old Launch): shown as a spot, kept through an edit and a backup
  const gpxOf = (creator, name) => `<gpx xmlns="http://www.topografix.com/GPX/1/1" creator="${creator}"><wpt lat="37.6" lon="-122.514"><name>${name}</name><type>launch</type></wpt></gpx>`;
  await page.click('button[title="Marks and tracks"]');
  await importGpx("ours.gpx", gpxOf("FishTopo", "Ramp"));
  await importGpx("theirs.gpx", gpxOf("Other app", "Theirs").replace("</gpx>", '<wpt lat="37.61" lon="-122.514"><name>Two</name></wpt></gpx>')); // two: another message to wait for
  const typeNamed = async (name) => (await stored()).find((x) => x.name === name)?.type;
  check((await typeNamed("Ramp")) === "launch" && (await typeNamed("Theirs")) === "spot", "an old type is kept from our own files, not from another app's");
  await page.click(".mark-list >> text=Ramp");
  await page.waitForSelector("#readout:not([hidden]) >> text=Edit mark");
  await page.click("#readout >> text=Edit mark");
  check((await page.$eval(".types :checked", (r) => r.value)) === "spot", "a mark of an old type is shown as a spot");
  await page.fill('.mark-form input[type="text"]', "Ramp 2");
  await page.click(".mark-form >> text=Save");
  await page.waitForSelector("#sheet", { state: "hidden" });
  check((await typeNamed("Ramp 2")) === "launch", "and keeps its type when edited");
}

// A boat going north, about 11 m a step
let lat = 37.6;
const sail = async (p, steps) => {
  for (let i = 0; i < steps; i++) {
    await context.setGeolocation({ latitude: (lat += 0.0001), longitude: -122.53, accuracy: 5 });
    await p.waitForTimeout(1000);
  }
};
const tracks = async () => (await entries("tracks")).filter((x) => !x.deleted);
const bar = (p) => p.getAttribute("#record", "aria-label");

if (!o.part || o.part === "record") {
  // Recording (ADR-094)
  await context.grantPermissions(["geolocation"]);
  await context.setGeolocation({ latitude: lat, longitude: -122.53, accuracy: 5 });
  await page.evaluate(() => window.__fishtopoMap.jumpTo({ center: [-122.53, 37.6], zoom: 15 }));
  // The location button: on, following; a drag stops that, a press goes back, another turns it off
  const locate = 'button[title="My location"]';
  const state = (s) => page.waitForSelector(`${locate}[data-state="${s}"]`).then(() => true, () => false);
  const centred = () =>
    page.waitForFunction(() => {
      const map = window.__fishtopoMap;
      const [h, c] = [document.querySelector(".here")?.getBoundingClientRect(), map.getContainer()];
      return h && !map.isMoving() && Math.hypot(h.x + h.width / 2 - c.clientWidth / 2, h.y + h.height / 2 - c.clientHeight / 2) < 3;
    }).then(() => true, () => false);
  check((await page.isVisible("#record")) && (await page.isHidden(".motion")), "a Record button, and no numbers while the location is off");
  await targets("map with the Record button");
  await shot("record-button");
  await page.click(locate);
  check((await state("following")) && (await centred()), "the location button centres the map on the user");
  check((await page.getAttribute(".here", "data-moving")) === "false", "a dot when still");
  await sail(page, 5);
  check((await page.getAttribute(".here", "data-moving")) === "true" && (await centred()), "an arrow under way, and the map follows");
  const motion = await page.textContent(".motion");
  check(/^[\d.]+kn(000|359|001)°COG T\d+ft charted$/.test(motion), `speed, course and charted depth: ${motion}`);
  const kinds = () => page.evaluate(() => window.__fishtopoMap.getSource("here").serialize().data.features.map((f) => f.properties.kind).join());
  check((await kinds()) === "course,tick", `the course line with its 10 minutes: ${await kinds()}`);
  await targets("under way");
  await shot("under-way");
  await page.mouse.move(195, 420);
  await page.mouse.wheel(0, -100);
  await page.waitForTimeout(600);
  check(await state("following"), "zooming doesn't stop the following");
  await page.mouse.down();
  await page.mouse.move(100, 300, { steps: 5 });
  await page.mouse.up();
  check(await state("on"), "dragging the map does");
  await sail(page, 1);
  check((await page.textContent(".motion")).includes("ft charted"), "and the numbers stay");
  await page.click(locate);
  check((await state("following")) && (await centred()), "a press goes back");
  await page.click(locate);
  check((await state("off")) && !(await page.$(".here")) && (await page.isHidden(".motion")), "another turns the location off");

  await page.click("#record");
  await sail(page, 7);
  check(/^Recording: \d+ s, 0\.\d\d nm$/.test(await bar(page)), `recording: ${await bar(page)}`);
  check((await state("following")) && (await centred()), "recording follows the user");
  await shot("recording");
  let [t] = await tracks();
  check(t?.open === true && t.count >= 3, "stored while it runs, as unfinished");
  await page.click('button[title="Marks and tracks"]');
  check(!(await page.locator(".library .badge.line").count()), "and not in the list yet");
  await page.click(".actions >> text=Recording…");
  await page.waitForFunction(() => !document.getElementById("sheet").getAnimations().length);
  check(/Distance0\.\d\d nm.*Moving0:0[3-9].*Maximum[\d.]+ kn/.test(await page.textContent("#sheet dl")), `numbers: ${await page.textContent("#sheet dl")}`);
  await targets("recording sheet");
  await shot("recording-sheet");

  // A reload goes on, as a new part; then a pause
  await reload();
  await ready();
  await page.waitForSelector("#record[data-state='on'], #record[data-state='warn']");
  await sail(page, 4);
  await page.click("#record");
  await page.click("#sheet >> text=Pause");
  check((await bar(page)).startsWith("Recording: Paused"), "paused");
  const paused = (await tracks())[0];
  await sail(page, 3);
  await page.click("#sheet >> text=Resume");
  await sail(page, 3);
  const holes = await page.evaluate(() => window.__fishtopoMap.getSource("recording").serialize().data.features.filter((f) => f.properties.gap).length);
  check(holes === 2, `a dashed line across the reload and the pause, while recording: ${holes}`);
  await page.click("#sheet >> text=Stop and save");
  await page.waitForSelector("#readout >> text=Edit track");
  [t] = await tracks();
  const parts = new Set((await entries("points")).map((b) => b.seg)).size;
  const kept = (await entries("points")).reduce((n, b) => n + b.data.length / 6, 0);
  check(!t.open && parts === 3 && t.distance > paused.distance, `stopped: one track of ${parts} parts`);
  check(t.count === kept && kept <= 8, `with only the points its straight lines need: ${kept}`);
  check(/^Track [A-Z][a-z]{2} \d+/.test(t.name) && (await page.textContent("#readout-body")).includes(t.name), `its card is open: ${await page.textContent("#readout-body")}`);
  const [, average, max] = /average ([\d.]+) kn · max ([\d.]+) kn/.exec(await page.textContent("#readout-body")) ?? [];
  check(+max >= +average && +average > 10, `the maximum isn't below the average: ${average}, ${max}`);
  check((await bar(page)) === "Record" && !(await page.$(".here")), "and the Record button is back, the location off");
  await shot("recorded");
  const drawnAs = () => page.evaluate(() => window.__fishtopoMap.getSource("tracks").serialize().data.features.map((f) => `${f.properties.color} ${f.properties.today}`)[0]);
  check((await drawnAs()) === "#e8391d true", `today's track is red and wider: ${await drawnAs()}`);
  const gaps = await page.evaluate(() => window.__fishtopoMap.getSource("tracks").serialize().data.features.filter((f) => f.properties.gap).length);
  check(gaps === 2, `its two short gaps have a dashed line: ${gaps}`);
  const save = async () => {
    await page.click(".mark-form >> text=Save");
    await page.waitForSelector("#sheet", { state: "hidden" });
  };
  await page.click("#readout >> text=Edit track");
  check((await page.$eval(".colors :checked", (r) => r.ariaLabel)) === "Vermilion", "its form shows that color");
  await page.fill('.mark-form input[type="text"]', "Morning");
  await save();
  [t] = await tracks();
  check(t.name === "Morning" && t.color === undefined, "renaming it doesn't fix the color");
  await page.click("#readout >> text=Edit track");
  await page.click('.colors label[title="Vermilion"]');
  await save();
  check((await tracks())[0].color === "red", "tapping it does");
  await page.click("#readout >> text=Edit track");
  await page.click('.colors label[title="Gray"]');
  await save();
  check((await drawnAs()) === "#6b7580 true", `another color stays, still wider: ${await drawnAs()}`);

  // Only one tab records. Closed without stopping: offered in the next visit
  const second = await context.newPage();
  second.on("dialog", (d) => d.accept());
  const openHere = async (p) => {
    await p.goto(o.url);
    await p.waitForSelector('button[title="Marks and tracks"]', { timeout: 30_000 });
  };
  await openHere(second);
  await second.click('button[title="Marks and tracks"]');
  await second.click("text=Record track");
  await sail(second, 4);
  await page.bringToFront();
  await page.click('button[title="Marks and tracks"]');
  await page.click("text=Record track");
  check(await page.waitForSelector("#readout >> text=Another tab is recording").then(() => true, () => false), "a second tab can't record too");
  await sail(page, 2);
  await second.close();
  const third = await context.newPage();
  await openHere(third);
  await third.waitForSelector("#sheet >> text=Unfinished track");
  if (o.shots) await third.screenshot({ path: `${o.shots}/${o.browser}-unfinished.png` });
  await third.click("#sheet .row >> text=Save");
  await third.waitForSelector("#readout >> text=Edit track");
  check((await tracks()).filter((x) => !x.open).length === 2, "an unfinished track can be saved in the next visit");
  await third.close();
  await wipe();

}

if (!o.part || o.part === "trips") {
  await context.grantPermissions(["geolocation"]);
  await context.setGeolocation({ latitude: lat, longitude: -122.53, accuracy: 5 });
  // The screen locked and on again: the first positions are off, and stay out of the track (ADR-105)
  await reload();
  await ready();
  await page.click("#record");
  await sail(page, 4);
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  for (const off of [0.0006, -0.0005, 0.0004, -0.0003]) {
    await context.setGeolocation({ latitude: (lat += 0.0001), longitude: -122.53 + off, accuracy: 9 });
    await page.waitForTimeout(1000);
  }
  await sail(page, 7);
  await page.click("#record");
  await page.click("#sheet >> text=Stop and save");
  await page.waitForSelector("#readout >> text=Edit track");
  const lons = (await entries("points")).flatMap((b) => [...b.data].filter((_, i) => i % 6 === 2));
  const spread = Math.max(...lons) - Math.min(...lons);
  check(lons.length > 1 && spread < 1e-6, `no zig-zag after the screen was locked: ${lons.length} points, ${(spread * 88_000).toFixed(0)} m`);
  await wipe();

  // Reminders (ADR-105), on a clock ten times as fast: under way on the water, then home
  const trek = await context.newPage();
  trek.on("pageerror", (e) => errors.push(String(e)));
  await trek.addInitScript(() => {
    const now = Date.now.bind(Date);
    const t0 = now();
    Date.now = () => t0 + (now() - t0) * 10;
  });
  await context.setGeolocation({ latitude: 37.6, longitude: -122.53, accuracy: 5 });
  await trek.goto(o.url);
  await trek.waitForSelector('#record[data-state="idle"]');
  await trek.click('button[title="My location"]');
  const prompt = (what, steps, step, from) => async () => {
    let lon = from;
    for (let i = 0; i < steps; i++) {
      if (await trek.isVisible("#remind")) break;
      await context.setGeolocation({ latitude: 37.6, longitude: (lon += step), accuracy: 5 });
      await trek.waitForTimeout(500);
    }
    return (await trek.isVisible("#remind")) && (await trek.textContent("#remind")).includes(what);
  };
  check(await prompt("Record this trip?", 40, 0.0001, -122.53)(), `under way, it asks to record: ${await trek.textContent("#remind")}`);
  if (o.shots) await trek.screenshot({ path: `${o.shots}/${o.browser}-remind.png` });
  await trek.click("#remind .yes");
  await trek.waitForSelector('#record:not([data-state="idle"])');
  const trip0 = (await tracks()).find((x) => x.open);
  check(trip0?.count > 5 && trip0.end - trip0.start >= 45_000, `with the positions since setting off: ${trip0?.count} in ${(trip0?.end - trip0?.start) / 1000} s`);
  check(!(await prompt("", 16, 0.0001, -122.526)()), "nothing more is asked on the water");
  check(await prompt("Back ashore?", 60, 0.00005, -122.49)(), "on land, it asks to stop");
  await trek.click("#remind .yes");
  await trek.waitForSelector("#readout >> text=Edit track");
  check((await tracks()).every((x) => !x.open) && (await trek.isHidden("#remind")), "and the track is saved");
  await trek.close();
  await wipe();

  // Trim (ADR-103): an hour on the water, then 20 minutes inland with the recording left on
  await reload();
  await ready();
  const t0 = Date.parse("2026-12-20T18:00:00Z");
  const trip = Array.from({ length: 161 }, (_, i) => {
    const lon = i <= 120 ? -122.53 + (i / 120) * 0.02 : -122.51 + ((i - 120) / 40) * 0.05;
    return `<trkpt lat="37.6" lon="${lon.toFixed(6)}"><time>${new Date(t0 + i * 30_000).toISOString()}</time></trkpt>`;
  });
  await page.click('button[title="Marks and tracks"]');
  await importGpx("trip.gpx", `<gpx xmlns="http://www.topografix.com/GPX/1/1"><trk><name>Trip</name><trkseg>${trip.join("")}</trkseg></trk><trk><name>Other</name><trkseg>${trip.slice(0, 50).join("")}</trkseg></trk></gpx>`);
  await page.click('.library [data-key^="item-"] >> text="Trip"');
  await page.click("#readout >> text=Trim");
  const suggestion = await page.waitForSelector(".suggest:not([hidden])").then((b) => b.textContent(), () => "none");
  const [, landed] = /: 10:00 AM.* to (1[01]:\d\d) AM/.exec(suggestion) ?? [];
  check(landed >= "11:00" && landed <= "11:06", `the time on the water is suggested: ${suggestion}`);
  await targets("trim");
  const shownNow = () => page.evaluate(() => [...new Set(window.__fishtopoMap.getSource("tracks").serialize().data.features.map((f) => f.properties.id))].length);
  check((await shownNow()) === 1, "other tracks are hidden meanwhile");
  check(await page.isDisabled("#sheet >> text=/^Trim$/"), "nothing to trim yet");
  // Dragged by its handle, a little downwards too: the sheet must stay
  const s = await page.locator(".trim-slider").boundingBox();
  await page.mouse.move(s.x + s.width, s.y + 24);
  await page.mouse.down();
  await page.mouse.move(s.x + s.width / 2, s.y + 44, { steps: 6 });
  await page.mouse.up();
  const ends = () => page.$$eval(".trim-end b", (b) => b.map((x) => x.textContent).join(" – "));
  check(/^10:00 AM.* – 10:(39|40|41) AM/.test(await ends()), `the end can be dragged: ${await ends()}`);
  await page.click('[aria-label="Start later"]');
  await page.click('[aria-label="Start later"]');
  check((await ends()).startsWith("10:01"), "the start goes a point at a time");
  await page.click(".suggest");
  await shot("trim");
  await page.click("#sheet >> text=/^Trim$/");
  await page.waitForSelector("#readout >> text=Undo");
  const theTrip = async () => (await tracks()).find((x) => x.name === "Trip");
  const cutTo = await theTrip();
  const have = async () => (await entries("points")).reduce((n, b) => n + b.data.length / 6, -50); // the other's
  check(cutTo.count < 135 && cutTo.count === (await have()) && cutTo.end < t0 + 67 * 60_000 && cutTo.distance < 2600, `trimmed: ${cutTo.count} points, ${Math.round(cutTo.distance)} m`);
  const east = () => page.evaluate(() => Math.max(...window.__fishtopoMap.getSource("tracks").serialize().data.features.flatMap((f) => f.geometry.coordinates.map((c) => c[0]))));
  check((await east()) < -122.5, "on the map too");
  await shot("trimmed");
  await page.click("#readout >> text=Undo");
  await page.waitForSelector("#readout >> text=Undo", { state: "detached" });
  const back = await theTrip();
  check(back.count === 161 && (await have()) === 161 && (await east()) > -122.47, "undone, points and all");
  await page.click("#readout >> text=Trim");
  await page.click("#sheet >> text=Cancel");
  await page.waitForSelector("#sheet", { state: "hidden" });
  const preview = await page.evaluate(() => window.__fishtopoMap.getSource("trim").serialize().data.features.length);
  check(preview === 0 && (await page.isVisible("#readout")) && (await theTrip()).count === 161, "Cancel changes nothing");
  check((await shownNow()) === 2, "and the other track is back");
  // The same as a recording left on, stopped at home: its card says so
  await page.evaluate(
    () =>
      new Promise((ok) => {
        const r = indexedDB.open("fishtopo");
        r.onsuccess = () => {
          const t = r.result.transaction("tracks", "readwrite");
          const s = t.objectStore("tracks");
          s.getAll().onsuccess = (ev) => s.put({ ...ev.target.result.find((x) => x.name === "Trip"), open: true });
          t.oncomplete = () => (r.result.close(), ok());
        };
      }),
  );
  await reload();
  await ready();
  await page.click("#sheet .row >> text=Save");
  const said = await page.waitForSelector("#readout >> text=/The last 1[4-9] min are on land/").then(() => true, () => false);
  check(said, `a recording that ends on land says so: ${await page.textContent("#readout-body")}`);
  await targets("card of a track to trim");
  await wipe();
}

if (!o.part || o.part === "view") {
  // Share: a view with a pin, Photo and hazards off opens the same in a fresh profile
  await page.evaluate(() => localStorage.removeItem("fishtopo.marks"));
  await reload();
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
  check(/#map=14\/37\.6\/-122\.52&pin=37\.60\d*,-122\.51\d*&land=photo&water=depth&breaks=0&off=navaids$/.test(link), `link: ${link}`);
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

if (!o.part || o.part === "water") {
  // Water temperature (ADR-108), from made-up files: 59 °F by NOAA-20 in the east, clouds (61 °F estimated) in the west
  page.setDefaultTimeout(12_000);
  const HOST = "https://data.tunatemp.com/";
  const hourAgo = (h) => new Date(Date.now() - h * 3_600_000).toISOString();
  let runAge = 0; // hours
  let down = false;
  let asked = 0;
  const [NONE, OK] = [-32768, { status: "ok" }];
  const grids = { sst_72h: [NONE, 1500], sst_72h_age: [NONE, 300], sst_72h_source: [NONE, 200], mur_bg: [1600, 1600] }; // hundredths
  const answer = (path) => {
    const layer = path.split(".")[0];
    if (path === "latest.json") {
      const files = Object.fromEntries(Object.keys(grids).map((k) => [k, { ...OK, grid: `${k}.bin`, header: `${k}.json`, data_time: hourAgo(runAge), range: [12, 18], data_date: "2026-12-29" }]));
      return JSON.stringify({ schema: 1, runs: [{ t: `${hourAgo(runAge).slice(0, 13)}Z`, prefix: `runs/${runAge}/`, layers: { ...files, fronts_72h: { ...OK, geojson: "fronts.geojson", data_time: hourAgo(runAge) } } }] });
    }
    if (path === "fronts.geojson") return JSON.stringify({ type: "FeatureCollection", features: [{ type: "Feature", properties: { dt_c: 2.5, grad_c_km: 0.24 }, geometry: { type: "LineString", coordinates: [[-122.56, 37.6], [-122.51, 37.6]] } }] });
    if (path.endsWith(".json")) return JSON.stringify({ width: 2, height: 1, dtype: "int16", byte_order: "little", bbox: [-126.55, 36.2, -121.7, 40.35], nodata: NONE, scale: 0.01, offset: 0, transform: null, layer, codes: { 2: "n20" } });
    return Buffer.from(Int16Array.from(grids[layer]).buffer);
  };
  await page.route(`${HOST}**`, (r) => {
    asked++;
    const headers = { "access-control-allow-origin": "*" };
    return down ? r.fulfill({ status: 503, headers, body: "" }) : r.fulfill({ headers, body: answer(new URL(r.request().url()).pathname.slice(1)) });
  });
  const visible = (id) => page.evaluate((id) => !!window.__fishtopoMap.getLayer(id) && window.__fishtopoMap.getLayoutProperty(id, "visibility") !== "none", id);
  const key = (re) => page.waitForFunction((re) => new RegExp(re).test(document.getElementById("water-key").innerText.replace(/\s+/g, " ")), re).then(() => true, () => false);
  const says = (re) => page.waitForFunction((re) => new RegExp(re).test(document.getElementById("readout-body").innerText), re, { timeout: 8000 }).then(() => true, () => false);
  const water = async (name) => {
    await page.click('button[title="Layers"]');
    await page.click(name === "breaks" ? "#breaks-row" : `#water-switch >> text=${name}`);
    await shot(`water-${name}`);
    await page.click("#sheet .close");
    await page.waitForSelector("#sheet", { state: "hidden" });
  };
  await page.evaluate(() => ["fishtopo.water", "fishtopo.breaks", "fishtopo.marks"].forEach((k) => localStorage.removeItem(k)));
  await reload();
  await ready();
  check(asked === 0 && (await page.isHidden("#water-key")) && (await visible("relief-baked")), "depths first, and nothing asked of the satellite host");
  await water("Temperature");
  check(await key("53\\.5 °F 64\\.5 °F Water temperature, 3 days to .* Striped"), `the key: ${await page.innerText("#water-key")}`);
  check((await visible("water-temp")) && !(await visible("relief-baked")) && (await visible("contours-line")) && (await visible("breaks")), "temperature in place of the depth colours, with contours and breaks");
  await page.waitForFunction(() => window.__fishtopoMap.isSourceLoaded("breaks"));
  await page.waitForTimeout(500);
  await tap(-122.523, 37.6);
  check(await says("ft · [^]*Water 59\\.0 °F, seen .* by NOAA-20[^]*Temperature break: 4\\.5 °F, 0\\.8 °F per nm"), `a tap: ${await page.innerText("#readout-body")}`);
  await page.click("#readout >> text=Share");
  const link = await page.inputValue('#sheet input[aria-label="Link"]');
  check(/&water=temp&breaks=1$/.test(link), `link: ${link}`);
  await page.click("#sheet .close");
  await page.evaluate(() => window.__fishtopoMap.jumpTo({ center: [-125, 38], zoom: 9 }));
  await page.waitForFunction(() => window.__fishtopoMap.areTilesLoaded());
  await tap(-125, 38);
  // Also waits for the depth: the reload would cut it off, which WebKit reports as an error
  check(await says("^(?!Depth …)[^]*Water about 61 °F: clouds for 3 days"), "an estimate is called one");
  await reload();
  await ready();
  check((await key("Water temperature, 3 days")) && (await visible("water-temp")), "the choice is kept");
  await water("Depth");
  check((await visible("relief-baked")) && !(await visible("water-temp")) && !(await visible("breaks")), "back to depths, breaks gone with the temperature");
  await water("breaks");
  check((await key("^Temperature breaks, 3 days")) && (await visible("breaks")) && (await visible("relief-baked")), "breaks over the depths");
  // No connection, then old data
  const before = errors.length;
  down = true;
  await page.evaluate(() => localStorage.setItem("fishtopo.water", "temp"));
  await reload();
  await ready();
  check((await key("Couldn't load water temperature")) && !(await visible("relief-baked")), "a failure is said, without depth colours that could pass for temperatures");
  errors.splice(before, Infinity, ...errors.slice(before).filter((e) => !/503/.test(e))); // meant
  down = false;
  runAge = 20;
  await page.evaluate(() => dispatchEvent(new Event("online")));
  check((await key("Old data: water temperature to")) && (await page.isVisible("#water-key.warn")), "back by itself, and old data is called old");
  await shot("water-old");
  await page.evaluate(() => ["fishtopo.water", "fishtopo.breaks"].forEach((k) => localStorage.removeItem(k)));
}

await browser.close();
if (errors.length) {
  console.error("FAIL\n" + errors.join("\n"));
  process.exit(1);
}
console.log("ok");
