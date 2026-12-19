import { h } from "./dom";

/** One card at the bottom of the screen for lists and forms. While it's open the readout and the
 * measure bar are hidden (style.css, `body.sheet-open`). */
const title = h("h2");
const body = h("div", { className: "sheet-body" });
const close = h("button", { type: "button", className: "close", ariaLabel: "Close", onclick: () => closeSheet() }, "×");
const sheet = h("section", { id: "sheet", hidden: true }, h("header", {}, title, close), body);
document.body.append(sheet);

export const sheetOpen = () => !sheet.hidden;

export function openSheet(heading: string, ...content: Node[]) {
  title.textContent = heading;
  body.replaceChildren(...content);
  body.scrollTop = 0;
  sheet.hidden = false;
  document.body.classList.add("sheet-open");
}

export function closeSheet() {
  sheet.hidden = true;
  body.replaceChildren();
  document.body.classList.remove("sheet-open");
}
