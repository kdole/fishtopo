import { closeButton, h } from "./dom";

/** One card that slides up from the bottom of the screen for layers, lists and forms (ADR-080). The map
 * behind it stays usable. Closed by its ×, Escape, a tap on the map or a swipe down. While it's open the
 * readout and the measure bar are hidden (style.css, `body.sheet-open`). */
const title = h("h2", { id: "sheet-title" });
let body = h("div", { className: "sheet-body" });
const close = closeButton("Close", () => closeSheet());
const header = h("header", {}, title, close);
const sheet = h("section", { id: "sheet", hidden: true }, header, body);
sheet.setAttribute("role", "dialog");
sheet.setAttribute("aria-labelledby", title.id);
document.body.append(sheet);

let open = false;
let changes = 0; // openings and closings so far: a slide that ends after a newer one has no say

export const sheetOpen = () => open;

let ended: (() => void) | null = null;
/** Run once when what is in the sheet now goes: closed, or replaced by something else. */
export const onSheetClose = (f: () => void) => void (ended = f);
const end = () => {
  const f = ended;
  ended = null;
  f?.();
};

export function openSheet(heading: string, ...content: Node[]) {
  end();
  title.textContent = heading;
  // A new element each time: iOS can keep the last content's `touch-action`, and then a long text wouldn't scroll.
  const next = h("div", { className: "sheet-body" }, ...content);
  body.replaceWith(next);
  body = next;
  sheet.hidden = false;
  fit(); // before it's drawn
  resized.disconnect();
  resized.observe(body);
  if (open) return;
  open = true;
  changes++;
  sheet.inert = false;
  sheet.getBoundingClientRect(); // laid out below the screen first, so that it slides
  sheet.classList.add("open");
  document.body.classList.add("sheet-open");
}

export function closeSheet() {
  if (!open) return;
  open = false;
  end();
  const change = ++changes;
  sheet.inert = true; // taps go to the map while it slides away
  sheet.classList.remove("open");
  document.body.classList.remove("sheet-open");
  const gone = () => {
    if (change !== changes) return;
    sheet.hidden = true;
    body.replaceChildren();
  };
  const slides = sheet.getAnimations(); // none with reduced motion
  if (slides.length) void Promise.allSettled(slides.map((a) => a.finished)).then(gone);
  else gone();
}

// Swipe down to close: from the header, and by touch from anywhere if the content has nothing to scroll.
const fit = () => body.classList.toggle("fits", body.clientHeight > 0 && body.scrollHeight <= body.clientHeight);
const resized = new ResizeObserver(fit); // the screen turned, a layer's key shown

const START_PX = 6; // less is a tap
const FLICK = 0.5; // px per ms
let drag: { id: number; from: number; y: number; t: number; speed: number; moving: boolean } | null = null;

sheet.addEventListener("pointerdown", (ev) => {
  const at = ev.target as Element;
  const onHeader = header.contains(at) && !close.contains(at);
  const onBody = ev.pointerType === "touch" && body.contains(at) && body.classList.contains("fits") && !at.closest('[type="text"], [type="date"], [type="range"], textarea');
  if (!ev.isPrimary || ev.button !== 0 || !(onHeader || onBody)) return;
  drag = { id: ev.pointerId, from: ev.clientY, y: ev.clientY, t: ev.timeStamp, speed: 0, moving: false };
});
sheet.addEventListener("pointermove", (ev) => {
  if (ev.pointerId !== drag?.id) return;
  const down = ev.clientY - drag.from;
  if (!drag.moving) {
    if (down < START_PX) return;
    drag.moving = true;
    sheet.setPointerCapture(ev.pointerId);
    sheet.classList.add("dragging");
  }
  drag.speed = (ev.clientY - drag.y) / Math.max(1, ev.timeStamp - drag.t);
  drag.y = ev.clientY;
  drag.t = ev.timeStamp;
  sheet.style.transform = `translateY(${Math.max(0, down)}px)`;
});
const drop = (ev: PointerEvent) => {
  if (ev.pointerId !== drag?.id) return;
  const { moving, from, y, t, speed } = drag;
  drag = null;
  if (!moving) return;
  // The swipe isn't also a tap on what it started from.
  const swallow = (click: Event) => (click.preventDefault(), click.stopPropagation());
  sheet.addEventListener("click", swallow, { capture: true, once: true });
  setTimeout(() => sheet.removeEventListener("click", swallow, { capture: true }), 50);
  sheet.classList.remove("dragging");
  sheet.style.transform = "";
  const flicked = speed > FLICK && ev.timeStamp - t < 100;
  if (ev.type === "pointerup" && (flicked || y - from > sheet.offsetHeight / 3)) closeSheet();
};
sheet.addEventListener("pointerup", drop);
sheet.addEventListener("pointercancel", drop);
