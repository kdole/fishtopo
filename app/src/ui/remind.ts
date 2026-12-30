/** Asks whether to record once the user is under way, and whether to stop once back on land (ADR-105). Only while
 * the location is on and the page is open; nothing starts or stops without a tap. */
import { type Ground, TripWatch } from "../lib/remind";
import { formatTime } from "../lib/sun";
import { button, h } from "./dom";
import { type Moving, observeGps } from "./gps";
import type { Recorder } from "./record";

const LOOK_MS = 5_000;
const MOST = 20_000; // positions kept in memory: some 5 hours

export function wireReminders(recorder: Recorder, groundAt: (p: { lon: number; lat: number }) => Promise<Ground>) {
  const watch = new TripWatch();
  let since: Moving[] = []; // since the user set off
  let ground: Ground = null;
  let looked = 0;
  let asking: "start" | "stop" | null = null;

  const text = h("div", { role: "status" });
  const yes = button("", () => {}, "yes");
  const no = button("", () => hide());
  const el = h("div", { id: "remind", hidden: true }, text, h("div", { className: "row" }, yes, no));
  document.body.append(el);
  const hide = () => {
    asking = null;
    el.hidden = true;
  };
  function ask(what: "start" | "stop") {
    asking = what;
    const start = what === "start";
    text.textContent = start ? `Record this trip? It will start at ${formatTime(new Date(watch.setOff!))}, when you set off.` : "Back ashore? This trip is still being recorded.";
    yes.textContent = start ? "Record" : "Stop and save";
    no.textContent = start ? "Not now" : "Keep recording";
    yes.onclick = () => {
      hide();
      if (start) recorder.startWith(since);
      else recorder.stop();
    };
    el.hidden = false;
  }

  observeGps({
    started() {},
    async fix(f) {
      if (f.settling) return;
      if (f.t - looked >= LOOK_MS || f.t < looked) {
        looked = f.t;
        ground = await groundAt(f);
      }
      const recording = recorder.active();
      const what = watch.next({ t: f.t, speed: f.speed, ground, recording });
      if (watch.setOff === null) since = [];
      else if (since.length < MOST) since.push(f);
      if (asking && (asking === "stop") !== recording) hide(); // started or stopped some other way
      if (asking === "start" && watch.setOff === null) hide(); // back on land
      if (what === "stop" || (what === "start" && !recorder.unfinished())) ask(what);
    },
    stopped() {
      watch.stop();
      since = [];
      hide();
    },
  });
}
