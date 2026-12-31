import type { Map as MlMap } from "maplibre-gl";
import { MPA_LEGEND } from "../lib/mpa";
import { openAbout } from "./about";
import { button, h } from "./dom";
import { closeSheet, openSheet, sheetOpen } from "./sheet";

/** What the map shows, in one sheet behind the Layers button (ADR-080): the land map, the layers that can
 * be switched off, and the way to About. Its elements live as long as the page and keep the switches' state. */

/** Each switch and the map layers it shows. The names are used in shared links (ADR-078). */
const SWITCHES: Record<string, { text: string; layers: string[]; key?: HTMLElement }> = {
  mpa: {
    text: "Protected areas (MPA)",
    layers: ["mpa-fill", "mpa-line", "mpa-line-closure", "mpa-label"],
    key: h("div", { id: "mpa-key" }, ...MPA_LEGEND.map(({ color, text }) => {
      const box = h("i");
      box.style.borderColor = color;
      box.style.background = `${color}26`;
      return h("span", {}, box, text);
    })),
  },
  navaids: {
    text: "Hazards and nav aids",
    layers: ["navaids-area-fill", "navaids-area-line", "navaids-light-ring", "navaids-icon", "navaids-label"],
  },
};

const inputs = new Map(
  Object.keys(SWITCHES).map((name) => {
    const input = h("input", { type: "checkbox", id: `t-${name}`, checked: true });
    input.setAttribute("role", "switch");
    return [name, input] as const;
  }),
);
const rows = new Map([...inputs].map(([name, input]) => [name, h("label", { id: `${name}-row`, className: "switch" }, SWITCHES[name]!.text, input)]));
const water = h("div", { id: "water-row", hidden: true });
const land = h("div", { id: "land-row", hidden: true });
const content = h(
  "div",
  { className: "layers" },
  water,
  land,
  ...[...rows].flatMap(([name, row]) => [row, ...(SWITCHES[name]!.key ? [SWITCHES[name]!.key] : [])]),
  button("About FishTopo", () => openAbout(), "about-link"),
);
content.querySelector(".about-link")!.id = "about";

/** The Layers button: a second press closes the sheet. */
export function toggleLayers() {
  if (sheetOpen() && content.isConnected) closeSheet();
  else openSheet("Layers", content);
}

export const layersOff = () => [...inputs].filter(([, i]) => !i.checked).map(([name]) => name);

/** Switch layers off, before `wireLayers`. Unknown names (from a link) are ignored. */
export function switchOff(names: string[]) {
  for (const n of names) {
    const input = inputs.get(n);
    if (input) input.checked = false;
  }
}

/** Connect the switches to the map, once its layers are in; those the region has no data for are left out. */
export function wireLayers(map: MlMap, has: (name: string) => boolean) {
  const apply = () => {
    for (const [name, { layers, key }] of Object.entries(SWITCHES)) {
      const on = inputs.get(name)!.checked;
      for (const id of layers) if (map.getLayer(id)) map.setLayoutProperty(id, "visibility", on ? "visible" : "none");
      rows.get(name)!.hidden = !has(name);
      if (key) key.hidden = !(on && has(name));
    }
  };
  for (const input of inputs.values()) input.addEventListener("change", apply);
  apply();
}

/** The Depth / Temperature buttons and the switch for temperature breaks (`water.ts`), above the land's. */
export function addWaterSwitch(buttons: HTMLButtonElement[], breaks: HTMLInputElement) {
  water.replaceChildren(
    h("div", { className: "label" }, "Water"),
    h("div", { id: "water-switch", role: "group", ariaLabel: "Water colors" }, ...buttons),
    h("label", { id: "breaks-row", className: "switch" }, "Temperature breaks", breaks),
  );
  water.hidden = false;
}

/** The Plain / Topo / Photo buttons (`landmap.ts`). */
export function addLandSwitch(buttons: HTMLButtonElement[]) {
  land.replaceChildren(h("div", { className: "label" }, "Land"), h("div", { id: "land-switch", role: "group", ariaLabel: "Land map" }, ...buttons));
  land.hidden = false;
}
