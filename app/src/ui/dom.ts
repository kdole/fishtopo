/** Small DOM helpers. Text goes in as text nodes, never as HTML: mark names come from users and files. */

import { inkOn } from "../lib/library";
import { MARK_PATHS } from "../lib/markpaths";
import { MARK_TYPES, type MarkType } from "../lib/marks";

type Props<K extends keyof HTMLElementTagNameMap> = Partial<Omit<HTMLElementTagNameMap[K], "style">>;

export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Props<K> = {},
  ...children: (Node | string)[]
): HTMLElementTagNameMap[K] {
  const el = Object.assign(document.createElement(tag), props);
  el.append(...children);
  return el;
}

export function button(label: string, onclick: () => void, className = ""): HTMLButtonElement {
  return h("button", { type: "button", className, onclick }, label);
}

/** An icon in the app's line style (20 px, 1.6 px rounded stroke), as markup. */
export const svg = (paths: string) =>
  `<svg viewBox="0 0 20 20" width="20" height="20" fill="none" stroke="#333" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;

/** A mark's icon as on the map (ADR-095). `named`: read out by screen readers, where no text says the type. */
export function markBadge(type: MarkType, hex: string, named = false): HTMLSpanElement {
  const el = h("span", { className: "badge", ...(named ? { role: "img", ariaLabel: MARK_TYPES[type] } : { ariaHidden: "true" }) });
  el.innerHTML = `<svg viewBox="0 0 30 30" width="28" height="28"><circle cx="15" cy="15" r="15" fill="${hex}"/><path fill-rule="evenodd" fill="${inkOn(hex)}" d="${MARK_PATHS[type]}"/></svg>`;
  return el;
}

/** Another colour, in place: a badge replaced between press and release would lose the tap. */
export function recolorBadge(el: HTMLElement, hex: string) {
  el.querySelector("circle")!.setAttribute("fill", hex);
  el.querySelector("path")!.setAttribute("fill", inkOn(hex));
}

/** The × in the top right corner of the readout and the sheets. */
export function closeButton(label: string, onclick: () => void): HTMLButtonElement {
  const b = button("", onclick, "close");
  b.ariaLabel = label;
  b.innerHTML = '<svg viewBox="0 0 14 14" width="14" height="14" aria-hidden="true"><path d="M1.5 1.5l11 11M12.5 1.5l-11 11"/></svg>';
  return b;
}
