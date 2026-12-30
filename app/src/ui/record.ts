/** Recording a track while the page is open and the screen on (ADR-094). What is recorded is stored every few
 * seconds as an "open" track; closing the page loses no more than that, and it can be continued. */
import type { GeoJSONSource, Map as MlMap } from "maplibre-gl";
import { formatNm } from "../lib/geo";
import { averageSpeed, COLORS, formatClock, formatDuration, gapsIn, Meter, newId, type Point, type Segment, thinned, TODAY, type Track, trackName } from "../lib/library";
import { formatSpeed } from "../lib/live";
import type { Chunk, Store } from "../lib/store";
import { formatDateTime, formatDay } from "../lib/sun";
import type { Bar } from "./bar";
import { button, h } from "./dom";
import type { Here } from "./here";
import { gapPaint, IS_GAP, TODAY_WIDTH } from "./trackline";
import { followGps, keepScreenOn, type Moving } from "./gps";
import { closeSheet, openSheet } from "./sheet";

const FLUSH_MS = 5_000;
const GAP_MS = 60_000; // longer without a position: the signal was lost, or the page asleep
const LOST_MS = 35_000; // shown as "no GPS"; a still device is asked every 30 s
const MIN_STEP_MS = 900;
const ROUGH_M = 100; // rougher positions, from a laptop or without "precise location", make no track: left out
const RESUME_MS = 3 * 3600_000; // a reload within this goes on by itself
const HERE_KEY = "fishtopo.recording"; // in sessionStorage: this tab was recording: "<track>" or "<track> paused"
const LOCK = "fishtopo.recording"; // held by the tab that records

const remember = (value: string | null) => {
  try {
    if (value === null) sessionStorage.removeItem(HERE_KEY);
    else sessionStorage.setItem(HERE_KEY, value);
  } catch {
    // blocked: an unfinished track is then offered, not continued by itself
  }
};
const remembered = () => {
  try {
    return sessionStorage.getItem(HERE_KEY)?.split(" ") ?? [];
  } catch {
    return [];
  }
};

/** Only one tab records. A function to let go, or null if another tab has it. */
function takeLock(): Promise<(() => void) | null> {
  return new Promise((got) => {
    if (!("locks" in navigator)) return got(() => {});
    navigator.locks
      .request(LOCK, { ifAvailable: true }, (lock) => (lock ? new Promise<void>((release) => got(release)) : got(null)))
      .catch(() => got(() => {}));
  });
}

interface Recording {
  track: Track | null; // once there is a first position
  meter: Meter;
  lines: Segment[];
  waiting: Chunk[]; // not stored yet
  paused: boolean;
  broken: boolean; // the next point starts a new segment
  last: number; // time of the last point
  heard: number; // of the last position of any kind
  speed: number | null;
  unsaved: boolean; // the last try to store failed
  stopGps: (() => void) | null;
  release: () => void;
}

export interface Recorder {
  active(): boolean;
  /** Start, or see the recording that runs. */
  open(): void;
  /** An unfinished track waits for an answer. */
  unfinished(): boolean;
  /** Start with positions from before. */
  startWith(before: Moving[]): void;
  /** Stop and save. */
  stop(): void;
}

interface Needs {
  map: MlMap;
  store: Store;
  bar: Bar;
  here: Here;
  tracks(): Track[];
  /** A finished track is in the store. */
  finished(id: string): Promise<void>;
  /** Tell the user something that isn't a question. */
  say(text: string): void;
}

export function wireRecorder({ map, store, bar, here, tracks, finished, say }: Needs): Recorder {
  let rec: Recording | null = null;
  let starting = false;
  let offered: Track | null = null; // unfinished, from an earlier visit

  map.addSource("recording", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
  const round = { "line-cap": "round", "line-join": "round" } as const;
  map.addLayer({ id: "recording-gaps", type: "line", source: "recording", filter: IS_GAP, paint: gapPaint(COLORS[TODAY].hex) });
  map.addLayer({ id: "recording-casing", type: "line", source: "recording", filter: ["!", IS_GAP], layout: round, paint: { "line-color": "#fff", "line-width": TODAY_WIDTH.casing } });
  map.addLayer({ id: "recording-line", type: "line", source: "recording", filter: ["!", IS_GAP], layout: round, paint: { "line-color": COLORS[TODAY].hex, "line-width": TODAY_WIDTH.line } });

  let drawnAt = 0;
  function draw(now = false) {
    const lines = rec?.lines ?? [];
    // Long tracks less often: all of it goes to the map's worker each time.
    const every = Math.min(10_000, lines.reduce((n, l) => n + l.length, 0));
    if (!now && Date.now() - drawnAt < every) return;
    drawnAt = Date.now();
    const line = (gap: boolean) => (s: Segment) => ({
      type: "Feature" as const,
      properties: { gap },
      geometry: { type: "LineString" as const, coordinates: s.map((p) => [p.lon, p.lat]) },
    });
    (map.getSource("recording") as GeoJSONSource).setData({
      type: "FeatureCollection",
      features: [...lines.filter((l) => l.length > 1).map(line(false)), ...gapsIn(lines).map(line(true))],
    });
  }

  const lost = (r: Recording) => !r.paused && Date.now() - r.heard > LOST_MS;
  const elapsed = (r: Recording) => (r.track?.start ? (r.paused ? r.last : Date.now()) - r.track.start : 0);
  /** What there is to say before the numbers; "" if all is well. */
  const state = (r: Recording) => (r.unsaved ? "Can't save" : r.paused ? "Paused" : lost(r) ? "No GPS" : r.track ? "" : "Finding GPS…");
  function show() {
    if (!rec) return bar.record({ state: offered ? "unfinished" : "idle" });
    bar.record({ state: "on", note: state(rec), elapsed: rec.track && elapsed(rec), distance: formatNm(rec.meter.get().distance) });
    numbers?.();
  }
  let numbers: (() => void) | null = null; // of the open sheet
  setInterval(() => rec && document.visibilityState === "visible" && show(), 1000);

  function add(r: Recording, f: Moving, quiet = false) {
    if (r !== rec || r.paused) return;
    if (f.accuracy > ROUGH_M) return;
    r.heard = f.t;
    if (f.settling) return;
    if (r.track && f.t - r.last < MIN_STEP_MS) return;
    if (r.track && f.t - r.last > GAP_MS) r.broken = true;
    if (r.broken || !r.lines.length) {
      r.meter.gap();
      r.lines.push([]);
      r.broken = false;
    }
    const p: Point = { t: f.t, lat: f.lat, lon: f.lon, accuracy: f.accuracy, ...f.own };
    const seg = r.lines.length - 1;
    r.meter.add(p);
    r.lines[seg]!.push(p);
    const chunk = r.waiting.at(-1);
    if (chunk?.seg === seg) chunk.points.push(p);
    else r.waiting.push({ seg, points: [p] });
    r.last = f.t;
    r.speed = f.speed;
    if (!r.track) {
      const time = new Date(f.t).toISOString();
      r.track = { id: newId(), name: trackName(formatDay(new Date(f.t)), tracks()), note: "", created: time, changed: time, open: true, ...r.meter.get() };
      remember(r.track.id);
      void flush(r);
    }
    if (quiet) return;
    draw();
    show();
    bar.pulse();
  }

  let storing: Promise<unknown> = Promise.resolve();
  /** Store what is new, or at the end all of it, thinned. False if that failed: it stays in memory for the next try. */
  function flush(r: Recording, end = false): Promise<boolean> {
    const next = storing.then(async () => {
      if (!r.track || (!r.waiting.length && !end)) return true;
      const chunks = r.waiting;
      r.waiting = [];
      const { open: _, ...track } = { ...r.track, ...r.meter.get(), changed: new Date().toISOString() };
      try {
        await (end ? store.finish(thinned(track, r.lines)) : store.append({ ...track, open: true }, chunks));
        r.unsaved = false;
      } catch (e) {
        console.error("the recording can't be stored", e);
        r.waiting = [...chunks, ...r.waiting];
        r.unsaved = true;
      }
      return !r.unsaved;
    });
    storing = next;
    return next;
  }
  setInterval(() => rec && void flush(rec), FLUSH_MS);
  document.addEventListener("visibilitychange", () => {
    if (!rec) return;
    if (document.visibilityState === "hidden") void flush(rec);
    else {
      draw(true);
      show();
    }
  });

  function follow(r: Recording) {
    const gps = followGps(
      (f) => add(r, f),
      (e) => {
        if (e.code !== e.PERMISSION_DENIED || r !== rec) return; // others can pass
        if (r.track) return void pause(r);
        end(r);
        say("Location is off for this site. Allow it in the browser's settings, then try again.");
      },
    );
    const screen = keepScreenOn();
    r.heard = Date.now();
    r.stopGps = () => (gps(), screen(), (r.stopGps = null));
    here.follow();
  }
  function pause(r: Recording) {
    r.paused = true;
    r.broken = true;
    r.speed = null;
    r.stopGps?.();
    if (r.track) remember(`${r.track.id} paused`);
    void flush(r);
    show();
  }
  function goOn(r: Recording) {
    r.paused = false;
    if (r.track) remember(r.track.id);
    follow(r);
    show();
  }
  /** Let go of everything; what is stored stays. */
  function end(r: Recording) {
    r.stopGps?.();
    r.release();
    remember(null);
    rec = null;
    numbers = null;
    draw(true);
    show();
  }

  async function start(from: Track | null, paused = false, before: Moving[] = []) {
    if (rec || starting) return;
    starting = true;
    try {
      const release = await takeLock();
      if (!release) return say("Another tab is recording already.");
      const meter = new Meter();
      const lines: Segment[] = [];
      if (from) {
        try {
          for (const s of (await store.points([from.id])).get(from.id) ?? []) {
            meter.gap();
            for (const p of s) meter.add(p);
            lines.push(s);
          }
        } catch (e) {
          console.error(e);
          release();
          return say("Couldn't read the unfinished track. Reload the page and try again.");
        }
      }
      void navigator.storage?.persist?.().catch(() => false);
      const now = Date.now();
      rec = { track: from, meter, lines, waiting: [], paused, broken: true, last: from?.end ?? now, heard: now, speed: null, unsaved: false, stopGps: null, release };
      offered = null;
      if (from) remember(paused ? `${from.id} paused` : from.id);
      for (const f of before) add(rec, f, true);
      if (!paused) follow(rec);
      draw(true);
      show();
    } finally {
      starting = false;
    }
  }

  async function stop(r: Recording) {
    r.stopGps?.();
    r.paused = true;
    r.broken = true;
    const { track } = r;
    if (!track || r.meter.get().count < 2) {
      await storing;
      if (track) await store.remove([{ kind: "tracks", id: track.id }]).catch((e: unknown) => console.error(e));
      closeSheet();
      end(r);
      return say("Nothing was recorded: no position came in.");
    }
    if (!(await flush(r, true))) {
      show();
      return alert("Couldn't save the end of the track. The browser's storage is full or blocked. Free some space, then stop again.");
    }
    closeSheet();
    end(r);
    await finished(track.id);
  }

  function openRecording() {
    const r = rec!;
    const list = h("dl", { className: "sun-times" });
    const toggle = button("", () => (r.paused ? goOn(r) : pause(r)));
    let stopping = false;
    const done = button("Stop and save", () => {
      if (stopping) return;
      stopping = true;
      void stop(r).finally(() => (stopping = false));
    }, "primary");
    const status = h("div", { className: "message", role: "status" });
    numbers = () => {
      if (!list.isConnected) return void (numbers = null);
      const m = r.meter.get();
      const average = averageSpeed(m);
      const rows: [string, string][] = [
        ["Distance", formatNm(m.distance)],
        ["Time", formatClock(elapsed(r))],
        ["Moving", formatClock(m.moving ?? 0)],
        ["Speed", r.speed !== null && !state(r) ? formatSpeed(r.speed) : "–"],
        ["Average, moving", average === null ? "–" : formatSpeed(average)],
        ["Maximum", m.maxSpeed === undefined ? "–" : formatSpeed(m.maxSpeed)],
      ];
      list.replaceChildren(...rows.flatMap(([k, v]) => [h("dt", {}, k), h("dd", {}, v)]));
      const now = state(r);
      if (status.textContent !== now) status.textContent = now;
      status.hidden = !now;
      toggle.textContent = r.paused ? "Resume" : "Pause";
    };
    const draw = numbers;
    openSheet(
      "Recording",
      status,
      list,
      h("div", { className: "row" }, toggle, done),
      h("div", { className: "hint" }, "Keep this page open and the screen on. While the phone is locked or another app is open, nothing is recorded."),
    );
    draw();
  }

  function openOffer(t: Track) {
    const act = (work: () => Promise<unknown>) => () => {
      closeSheet();
      void work().then(() => look());
    };
    const save = async () => {
      if (t.count < 2) return store.remove([{ kind: "tracks", id: t.id }]);
      const { open: _, ...track } = t;
      const segments = (await store.points([t.id])).get(t.id) ?? [];
      await store.finish(thinned({ ...track, changed: new Date().toISOString() }, segments));
      offered = null;
      await finished(t.id);
    };
    const failed = (e: unknown) => {
      console.error(e);
      say("Couldn't save. The browser's storage is full or blocked.");
    };
    const until = t.end === null ? "" : `, until ${formatDateTime(new Date(t.end))}`;
    openSheet(
      "Unfinished track",
      h("div", {}, `${t.name}: ${formatNm(t.distance)}${t.start !== null && t.end !== null ? ` in ${formatDuration(t.end - t.start)}` : ""}${until}`),
      h(
        "div",
        { className: "row" },
        button("Continue", act(() => start(t)), "primary"),
        button("Save", act(() => save().catch(failed))),
        button("Delete", () => confirm(`Delete "${t.name}"?`) && act(() => store.remove([{ kind: "tracks", id: t.id }]).catch(failed))(), "danger"),
      ),
    );
  }

  /** Unfinished tracks: go on by itself after a reload, else offer the latest. */
  async function look(first = false) {
    if (rec) return;
    let open: Track[] = [];
    try {
      ({ open } = await store.load());
    } catch {
      // the list says so
    }
    offered = null;
    const release = open.length ? await takeLock() : null;
    release?.();
    if (release && !rec && !starting) {
      const [id, paused] = remembered();
      const mine = open.find((t) => t.id === id);
      if (mine && Date.now() - (mine.end ?? 0) < RESUME_MS) {
        await new Promise((r) => setTimeout(r)); // the lock is let go by then
        return start(mine, paused === "paused");
      }
      offered = open.sort((a, b) => (b.end ?? 0) - (a.end ?? 0))[0] ?? null;
      if (offered && first) openOffer(offered);
    }
    show();
  }
  const open = () => {
    if (rec) return openRecording();
    if (offered) return openOffer(offered); // that one first
    closeSheet();
    if (!("geolocation" in navigator)) return say("This browser can't give your location.");
    void start(null);
  };
  bar.onRecord(open);
  show();
  void look(true);

  return { active: () => !!rec, open, unfinished: () => !!offered, startWith: (before) => void start(null, false, before), stop: () => rec && void stop(rec) };
}
