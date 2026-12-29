/** Form fields shared by marks, tracks and folders (ADR-092). */
import { type Color, COLORS, DEFAULT_HEX, inkOn, type Library, sortFolders } from "../lib/library";
import { h } from "./dom";

const NEW = "new"; // ids are 24 hex digits

/** A folder to choose, or a new one. `make` asks for its name; null if it wasn't made.
 * `first`: the text of the choice that isn't one, for lists that act as soon as one is chosen. */
export function folderSelect(lib: () => Library, make: () => Promise<string | null>, current: string | undefined, first?: string) {
  const fill = (chosen: string | undefined) => {
    const folders = sortFolders(lib().folders);
    select.replaceChildren(
      ...(first ? [h("option", { value: "?", disabled: true }, first)] : []),
      h("option", { value: "" }, "No folder"),
      ...folders.map((f) => h("option", { value: f.id }, f.name)),
      h("option", { value: NEW }, "New folder…"),
    );
    select.value = folders.some((f) => f.id === chosen) ? chosen! : first ? "?" : "";
  };
  const select = h("select", {});
  fill(current);
  let value = select.value;
  /** What is chosen now; undefined for no folder, null if a new one wasn't made. */
  const settle = async (): Promise<string | undefined | null> => {
    if (select.value === NEW) {
      const id = await make();
      fill(id ?? value);
      if (id === null) return null;
    }
    value = select.value;
    return value || undefined;
  };
  return { select, settle };
}

/** Colours as round buttons; the first is "none of its own", and `auto` sets the colour that gives. `drop` goes back to it, unless one was picked here. */
export function colorPicker(current: string | undefined, none: string) {
  let value = current;
  let picked = false;
  const choice = (key: Color | undefined, label: string, hex: string) => {
    const radio = h("input", { type: "radio", name: "color", checked: key === current, ariaLabel: label });
    radio.addEventListener("change", () => {
      value = key;
      picked = true;
    });
    const dot = h("span", {}, key ? "" : "Auto");
    dot.style.setProperty("--color", hex);
    return { radio, dot, label: h("label", { title: label }, radio, dot) };
  };
  const own = choice(undefined, none, DEFAULT_HEX);
  const el = h(
    "div",
    { className: "colors", role: "radiogroup", ariaLabel: "Color" },
    own.label,
    ...(Object.keys(COLORS) as Color[]).map((k) => choice(k, COLORS[k].label, COLORS[k].hex).label),
  );
  const auto = (hex: string) => {
    own.dot.style.setProperty("--color", hex);
    own.dot.style.color = inkOn(hex);
  };
  const drop = () => {
    if (picked) return;
    value = undefined;
    own.radio.checked = true;
  };
  return { el, value: () => value, auto, drop };
}
