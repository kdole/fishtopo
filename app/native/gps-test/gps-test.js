import { summary } from "./summary.js";

const gps = window.Capacitor?.Plugins?.GpsTest;
const $ = (id) => document.getElementById(id);
const s = (ms) => `${(ms / 1000).toFixed(1)} s`;
let running = false;
let count = 0;

async function show() {
  const r = await gps.read();
  running = r.running;
  $("toggle").textContent = running ? "Stop" : "Start";
  const { duration, open, locked, battery, events } = summary(r.log);
  const rows = [
    ["", "Unlocked", "Locked"],
    ["Positions", open.fixes, locked.fixes],
    ["Heard by the page", open.heard, locked.heard],
    ["Longest gap", s(open.longestGap), s(locked.longestGap)],
    ["Slowest to the page", s(open.slowest), s(locked.slowest)],
    ["Usual accuracy", ...[open, locked].map((p) => (p.accuracy === null ? "–" : `${p.accuracy.toFixed(0)} m`))],
  ];
  $("table").replaceChildren(
    ...rows.map((cells) => {
      const tr = document.createElement("tr");
      tr.append(...cells.map((c, i) => Object.assign(document.createElement(i ? "td" : "th"), { textContent: c })));
      return tr;
    }),
  );
  const power = battery ? `, battery ${battery.map((b) => `${Math.round(b * 100)}%`).join(" → ")}` : "";
  $("state").textContent = r.log ? `${Math.round(duration / 60_000)} min${power}` : "No test yet";
  $("events").textContent = events.map((e) => `${new Date(e.at).toLocaleTimeString()}  ${e.name}`).join("\n");
}

const failed = (e) => ($("state").textContent = `Failed: ${e?.message ?? e}`);
if (!gps) failed("this page only works inside the app");
else {
  gps.addListener("fix", (f) => {
    void gps.heard({ t: f.t, js: Date.now() });
    if (running) $("state").textContent = `${++count} positions, accuracy ${Math.round(f.accuracy)} m`;
  });
  gps.addListener("ended", () => void show().catch(failed));
  $("toggle").onclick = () => {
    count = 0;
    (running ? gps.stop() : gps.start()).then(show).catch(failed);
  };
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") setTimeout(() => void show().catch(failed), 1000); // answers still come in
  });
  void show().catch(failed);
}
