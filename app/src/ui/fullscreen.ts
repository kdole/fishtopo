/** The map behind the clock and the address bar of Safari on an iPhone held upright (ADR-110). Safari draws what
 * is in the page there, but nothing `fixed`: so the map is taller than the visible part (`--over-top`,
 * `--over-bottom` in style.css) and the page is scrolled down by the part above. Everywhere else both are 0. */
import type { Map as MlMap } from "maplibre-gl";
import { over } from "../lib/over";

let top = 0;
let bottom = 0;

function measure() {
  const o = over({
    ua: navigator.userAgent,
    installed: (navigator as { standalone?: boolean }).standalone === true,
    screen: { width: screen.width, height: screen.height },
    visible: { width: innerWidth, height: innerHeight },
  });
  if (o.top === top && o.bottom === bottom) return false;
  ({ top, bottom } = o);
  const { style } = document.documentElement;
  style.setProperty("--over-top", `${top}px`);
  style.setProperty("--over-bottom", `${bottom}px`);
  document.documentElement.classList.toggle("over", top > 0);
  return true;
}

const typing = () => document.activeElement?.matches("input, textarea, select") ?? false;
/** Not while typing: Safari then scrolls the page itself, to keep the field above the keyboard. */
const settle = () => {
  if (top && scrollY !== top && !typing()) scrollTo(0, top);
};

/** Before the map is made, so that it starts at its full size. */
export function fillScreen() {
  measure();
  settle();
  addEventListener("scroll", settle, { passive: true });
  addEventListener("focusout", () => setTimeout(settle, 100));
  addEventListener("pageshow", settle);
}

/** The map's centre, and views fitted to something, go by the visible part. */
export function keepVisible(map: MlMap) {
  const pad = () => map.setPadding({ top, bottom, left: 0, right: 0 });
  if (top) pad();
  addEventListener("resize", () => {
    if (measure()) pad();
    settle();
  });
}
