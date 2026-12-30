/** The bar at the bottom (ADR-102): how the user moves while the location is on, the Record button or the
 * recording's time and distance, and live sharing. Text is changed in place: an element replaced under a finger would lose the tap. */
import { type Cell, courseCell, depthCell, elapsedCell, speedCell } from "../lib/motion";
import { button, h } from "./dom";

/** `note`: something to say instead of the numbers: "Paused". */
export type RecordShown = { state: "idle" } | { state: "unfinished" } | { state: "on"; note: string; elapsed: number | null; distance: string };

export interface Bar {
  /** Null: the location is off, or lost. */
  motion(m: { speed: number | null; course: number | null } | null): void;
  /** Metres, positive up; null where there is none to show. */
  depth(elevM: number | null): void;
  record(r: RecordShown): void;
  onRecord(action: () => void): void;
  /** A position went into the recording. */
  pulse(): void;
  /** `text` for screen readers, `value` for the bar; null: not sharing. */
  live(l: { text: string; value: string; ok: boolean; open: () => void } | null): void;
}

const setText = (el: HTMLElement, text: string) => {
  if (el.textContent !== text) el.textContent = text;
};

function cell() {
  const value = h("b");
  const label = h("small");
  const el = h("span", { className: "cell" }, value, label);
  return {
    el,
    set(c: Cell | null) {
      el.hidden = !c;
      setText(value, c?.[0] ?? "");
      setText(label, c?.[1] ?? "");
    },
  };
}

export function wireBar(): Bar {
  const [speed, course, depth, time, distance, members] = [cell(), cell(), cell(), cell(), cell(), cell()];
  let action = () => {};
  let openLive = () => {};
  let moving = false;
  let shown: RecordShown | null = null;
  let sharing = false;

  const motion = h("div", { className: "motion" }, speed.el, course.el, depth.el);
  const dot = h("i", { className: "dot" });
  const text = h("span", { className: "what" });
  const record = button("", () => action());
  record.id = "record";
  record.append(dot, text, time.el, distance.el);
  const live = button("", () => openLive());
  live.id = "live-status";
  live.append(h("i", { className: "dot" }), members.el);
  // The numbers belong to the recording while there is one: a tap on them opens it too.
  motion.addEventListener("click", () => shown?.state === "on" && action());
  const el = h("div", { id: "bar", hidden: true }, motion, record, live);
  document.body.append(el);
  depth.set(null);

  function draw() {
    const note = shown?.state === "on" ? shown.note : "";
    motion.hidden = !moving || !!note;
    record.hidden = !shown;
    live.hidden = !sharing;
    el.hidden = !moving && !shown && !sharing;
    el.dataset.state = moving || sharing || (shown && shown.state !== "idle") ? "wide" : "idle";
  }
  draw();

  return {
    motion(m) {
      moving = !!m;
      if (m) {
        speed.set(speedCell(m.speed));
        course.set(courseCell(m.course));
      }
      draw();
    },
    depth: (elev) => depth.set(elev === null ? null : depthCell(elev)),
    record(r) {
      shown = r;
      const on = r.state === "on" ? r : null;
      record.dataset.state = on?.note ? "warn" : r.state;
      setText(text, on ? on.note : r.state === "idle" ? "Record" : "Unfinished track");
      const elapsed = on && on.elapsed !== null ? elapsedCell(on.elapsed) : null;
      const [far = "", unit = ""] = on?.distance.split(" ") ?? [];
      time.set(elapsed);
      distance.set(elapsed && [far, unit]);
      const label = on ? `Recording: ${[on.note, ...(elapsed ? [elapsed.join(" "), on.distance] : [])].filter(Boolean).join(", ")}` : text.textContent;
      if (record.ariaLabel !== label) record.ariaLabel = label;
      draw();
    },
    onRecord: (f) => void (action = f),
    pulse() {
      if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
      dot.animate([{ boxShadow: "0 0 0 0 rgba(255,77,77,0.8)" }, { boxShadow: "0 0 0 9px rgba(255,77,77,0)" }], 800);
    },
    live(l) {
      sharing = !!l;
      if (l) {
        openLive = l.open;
        members.set([l.value, "live"]);
        live.dataset.ok = String(l.ok);
        if (live.ariaLabel !== l.text) live.ariaLabel = l.text;
      }
      draw();
    },
  };
}
