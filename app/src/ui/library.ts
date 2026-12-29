/** The list of marks and tracks (ADR-092): search, sort, folders, show / hide, choosing several, GPX. */
import type { Map as MlMap } from "maplibre-gl";
import { formatDistance } from "../lib/geo";
import {
  COLORS, countText, type Folder, folderOf, formatDuration, hexOf, isShown, type Item, itemsOf, type Library, matches, type Sort, sortFolders, sortItems, SORTS,
} from "../lib/library";
import { typeOf } from "../lib/marks";
import type { Patch, Ref, Store, Undo } from "../lib/store";
import { formatDate, mapDate } from "../lib/sun";
import { button, h, markBadge, svg } from "./dom";
import { colorPicker, folderSelect } from "./fields";
import { exportFile, importFile } from "./files";
import type { Recorder } from "./record";
import { closeSheet, openSheet } from "./sheet";

/** What the list needs from the marks on the map (`marks.ts`). */
export interface Shelf {
  map: MlMap;
  store: Store;
  lib(): Library & { unreadable: number };
  /** Read the store again; the map and an open list follow. */
  refresh(): Promise<void>;
  /** Store a change; null, with a message, if that failed. */
  change<T>(work: Promise<T>): Promise<{ result: T } | null>;
  /** Asks for a name; the new folder's id, or null. */
  newFolder(): Promise<string | null>;
  recorder: Recorder;
  /** Go to it on the map. */
  open(item: Item): void;
}

export const refOf = (i: Item): Ref => ({ kind: i.kind === "mark" ? "marks" : "tracks", id: i.id });
const PREFS = "fishtopo.list"; // localStorage: how the list is shown here
const FILTERS = { all: "All", mark: "Marks", track: "Tracks" } as const;
type Filter = keyof typeof FILTERS;

const EYE = '<path d="M1.8 10S4.8 4.5 10 4.5 18.2 10 18.2 10 15.2 15.5 10 15.5 1.8 10 1.8 10z"/><circle cx="10" cy="10" r="2.4"/>';
const icon = (b: HTMLButtonElement, paths: string, label: string) => {
  b.innerHTML = svg(paths);
  b.title = b.ariaLabel = label;
  return b;
};

/** The colour and type of an item, as on the map. */
function badge(i: Item, folder: Folder | null) {
  if (i.kind === "mark") return markBadge(typeOf(i), hexOf(i, folder), true);
  const el = h("span", { className: "badge line", ariaHidden: "true" });
  el.style.setProperty("--color", hexOf(i, folder));
  return el;
}

/** "4.2 nm · 2 h 10 min · Dec 20, 2026" */
export function trackLine(t: Item & { kind: "track" }): string {
  const time = t.start !== null && t.end !== null && t.end > t.start ? [formatDuration(t.end - t.start)] : [];
  return [formatDistance(t.distance), ...time, ...(t.start !== null ? [formatDate(new Date(t.start))] : [])].join(" · ");
}

function readPrefs(): { sort: Sort; closed: Set<string> } {
  let p: { sort?: unknown; closed?: unknown } = {};
  try {
    p = JSON.parse(localStorage.getItem(PREFS) ?? "{}") ?? {};
  } catch {
    // blocked or damaged: the usual order
  }
  return {
    sort: typeof p.sort === "string" && Object.hasOwn(SORTS, p.sort) ? (p.sort as Sort) : "name",
    closed: new Set(Array.isArray(p.closed) ? p.closed.filter((x) => typeof x === "string") : []),
  };
}

export function wireList(shelf: Shelf) {
  const { store, change, refresh } = shelf;
  const prefs = readPrefs();
  const savePrefs = () => {
    try {
      localStorage.setItem(PREFS, JSON.stringify({ sort: prefs.sort, closed: [...prefs.closed] }));
    } catch {
      // then only until the page is closed
    }
  };
  let redraw: (() => void) | null = null; // of the list as last opened

  const patch = async (refs: Ref[], p: Patch) => {
    if (await change(store.patch(refs, p))) await refresh();
  };
  const today = () => `fishtopo-${mapDate(new Date())}`;
  const only = (items: Item[]): Library => {
    const { marks, tracks, folders } = shelf.lib();
    const ids = new Set(items.map((i) => i.id));
    return { marks: marks.filter((m) => ids.has(m.id)), tracks: tracks.filter((t) => ids.has(t.id)), folders };
  };

  function editFolder(f: Folder) {
    const name = h("input", { type: "text", maxLength: 80, value: f.name, autocomplete: "off" });
    const color = colorPicker(f.color, "None: each type's own color");
    const inside = itemsOf(shelf.lib()).filter((i) => i.folder === f.id);
    const out = button("Export GPX", () => void exportFile(store, only(inside), f.name));
    out.disabled = !inside.length;
    const remove = async () => {
      if (!confirm(`Delete the folder "${f.name}"? What is in it stays, in no folder.`)) return;
      if (!(await change(store.remove([{ kind: "folders", id: f.id }])))) return;
      await openList();
    };
    const form = h(
      "form",
      { className: "mark-form" },
      h("label", {}, "Name", name),
      color.el,
      h("div", { className: "row" }, h("button", { type: "submit", className: "primary" }, "Save"), out, button("Delete", () => void remove(), "danger")),
    );
    form.addEventListener("submit", async (ev) => {
      ev.preventDefault();
      const p = { name: name.value.trim() || f.name, color: color.value() };
      if (await change(store.patch([{ kind: "folders", id: f.id }], p))) await openList();
    });
    openSheet("Edit folder", form);
  }

  async function openList(message = "", undo?: Undo) {
    await refresh();
    let query = "";
    let filter: Filter = "all";
    let choosing = false;
    const chosen = new Set<string>();

    const search = h("input", { type: "text", placeholder: "Search name or note", ariaLabel: "Search", autocomplete: "off", enterKeyHint: "search" });
    search.addEventListener("input", () => {
      query = search.value.trim();
      draw();
    });
    const filters = (Object.keys(FILTERS) as Filter[]).map((k) => {
      const b = button(FILTERS[k], () => {
        filter = k;
        draw();
      });
      b.dataset.filter = k;
      return b;
    });
    const sort = h("select", { ariaLabel: "Sort by" }, ...Object.entries(SORTS).map(([value, text]) => h("option", { value }, text)));
    sort.value = prefs.sort;
    sort.addEventListener("change", () => {
      prefs.sort = sort.value as Sort;
      savePrefs();
      draw();
    });
    const file = h("input", { type: "file", accept: ".gpx,application/gpx+xml,application/xml,text/xml", hidden: true });
    file.addEventListener("change", async () => {
      const f = file.files?.[0];
      if (!f) return;
      const add = async (pick: Parameters<Store["add"]>[0]) => (await change(store.add(pick)))?.result ?? null;
      const { said, undo } = await importFile(f, add);
      if (list.isConnected) await openList(said, undo);
      else {
        await refresh(); // closed meanwhile: don't open it again
        alert(said);
      }
    });
    const find = h("div", { className: "find" }, search, h("div", { className: "row" }, h("div", { className: "segments", role: "group", ariaLabel: "Show" }, ...filters), sort));
    const takeBack = button("Undo", async () => {
      takeBack.disabled = true;
      const r = await change(store.undo(undo!));
      if (r) await openList(`Import undone.${r.result ? ` ${r.result} changed since ${r.result === 1 ? "is" : "are"} kept.` : ""}`);
      else takeBack.disabled = false;
    });
    const list = h("div", { className: "library" });
    const actions = h("div", { className: "row actions" });

    /** What the search and the filter leave. */
    const visible = () => {
      const lib = shelf.lib();
      return itemsOf(lib).filter((i) => (filter === "all" || i.kind === filter) && matches(i, folderOf(lib, i), query));
    };
    const toggle = (ids: string[], on: boolean) => {
      for (const id of ids) on ? chosen.add(id) : chosen.delete(id);
      draw();
    };
    const box = (label: string, key: string, ids: string[]) => {
      const n = ids.filter((id) => chosen.has(id)).length;
      const input = h("input", { type: "checkbox", checked: n > 0 && n === ids.length, indeterminate: n > 0 && n < ids.length, disabled: !ids.length, ariaLabel: label });
      input.dataset.key = key;
      input.addEventListener("change", () => toggle(ids, input.checked));
      return h("label", { className: "box" }, input);
    };
    const eye = (ref: Ref, name: string, hidden: boolean) => {
      const b = button("", () => void patch([ref], { hidden: hidden ? undefined : true }), "eye");
      icon(b, hidden ? `${EYE}<path d="M3.5 16.5l13-13"/>` : EYE, `${hidden ? "Show" : "Hide"} ${name}`);
      b.dataset.key = `eye-${ref.id}`;
      return b;
    };
    const itemRow = (i: Item, folder: Folder | null) => {
      const open = button("", () => (choosing ? toggle([i.id], !chosen.has(i.id)) : (closeSheet(), shelf.open(i))), "main");
      const small = [...(query && folder ? [folder.name] : []), i.kind === "track" ? trackLine(i) : (i.note.split("\n")[0] ?? "")].filter(Boolean).join(" · ");
      open.append(badge(i, folder), h("span", { className: "text" }, i.name, ...(small ? [h("small", {}, small)] : [])));
      open.dataset.key = `item-${i.id}`;
      return h("li", { className: isShown(i, folder) ? "" : "off" }, open, choosing ? box(`Select ${i.name}`, `box-${i.id}`, [i.id]) : eye(refOf(i), i.name, !!i.hidden));
    };
    const folderRow = (f: Folder, items: Item[]) => {
      const shut = prefs.closed.has(f.id);
      const b = button("", () => {
        if (!prefs.closed.delete(f.id)) prefs.closed.add(f.id);
        savePrefs();
        draw();
      }, "main");
      const arrow = h("span", { className: "arrow", ariaHidden: "true" }, shut ? "▸" : "▾");
      b.append(arrow, h("span", { className: "text" }, f.name, h("span", { className: "count" }, ` (${items.length})`)));
      b.ariaExpanded = String(!shut);
      b.dataset.key = `folder-${f.id}`;
      const more = icon(button("", () => editFolder(f), "more"), '<path d="M4 10h.01M10 10h.01M16 10h.01" stroke-width="2.6"/>', `Edit folder ${f.name}`);
      const end = choosing ? [box(`Select all in ${f.name}`, `box-${f.id}`, items.map((i) => i.id))] : [more, eye({ kind: "folders", id: f.id }, f.name, !!f.hidden)];
      return h("li", { className: f.hidden ? "folder off" : "folder" }, b, ...end);
    };

    function drawActions(items: Item[]) {
      const lib = shelf.lib();
      if (!choosing) {
        const select = button("Select", () => {
          choosing = true;
          draw();
        });
        const out = button("Export", () => void exportFile(store, shelf.lib(), today()));
        select.disabled = !items.length;
        out.disabled = !lib.marks.length && !lib.tracks.length;
        const record = button(shelf.recorder.active() ? "Recording…" : "Record track", () => shelf.recorder.open(), "record");
        actions.replaceChildren(record, select, button("New folder", () => void shelf.newFolder()), button("Import", () => file.click()), out);
        return;
      }
      // Only what is in view: nothing is changed that the search has left out.
      const picked = items.filter((i) => chosen.has(i.id));
      const refs = picked.map(refOf);
      const what = countText(picked.filter((i) => i.kind === "mark").length, picked.filter((i) => i.kind === "track").length);
      const move = folderSelect(shelf.lib, shelf.newFolder, undefined, "Move…");
      move.select.ariaLabel = "Move to folder";
      move.select.addEventListener("change", async () => {
        const folder = await move.settle();
        if (folder !== null) await patch(refs, { folder });
      });
      const color = h(
        "select",
        { ariaLabel: "Color" },
        h("option", { value: "?", disabled: true }, "Color…"),
        h("option", { value: "" }, "Folder's color"),
        ...Object.entries(COLORS).map(([value, c]) => h("option", { value }, c.label)),
      );
      color.value = "?";
      color.addEventListener("change", () => void patch(refs, { color: color.value || undefined }));
      const remove = async () => {
        if (!confirm(`Delete ${what}?`)) return;
        if (await change(store.remove(refs))) await refresh();
      };
      const acts = [
        move.select,
        color,
        button("Show", () => void patch(refs, { hidden: undefined })),
        button("Hide", () => void patch(refs, { hidden: true })),
        button("Export", () => void exportFile(store, only(picked), today())),
        button("Delete", () => void remove(), "danger"),
      ];
      for (const a of acts) a.disabled = !picked.length;
      const all = picked.length === items.length;
      const head = h(
        "div",
        { className: "chosen" },
        h("span", { role: "status" }, `${picked.length} selected`),
        button(all ? "None" : "All", () => toggle(items.map((i) => i.id), !all)),
        button("Done", () => {
          choosing = false;
          chosen.clear();
          draw();
        }, "primary"),
      );
      actions.replaceChildren(head, h("div", { className: "line" }, ...acts.slice(0, 4)), h("div", { className: "line" }, ...acts.slice(4)));
    }

    function draw() {
      const lib = shelf.lib();
      const key = document.activeElement instanceof HTMLElement ? document.activeElement.dataset.key : undefined;
      for (const b of filters) b.ariaPressed = String(b.dataset.filter === filter);
      const { lng, lat } = shelf.map.getCenter();
      const items = sortItems(visible(), prefs.sort, [lng, lat]);
      const any = lib.marks.length + lib.tracks.length + lib.folders.length > 0;
      find.hidden = !any;
      let rows: Node[];
      if (query) rows = items.map((i) => itemRow(i, folderOf(lib, i)));
      else {
        rows = items.filter((i) => !folderOf(lib, i)).map((i) => itemRow(i, null));
        for (const f of sortFolders(lib.folders)) {
          const inside = items.filter((i) => i.folder === f.id);
          if (!inside.length && filter !== "all") continue;
          rows.push(folderRow(f, inside));
          if (!prefs.closed.has(f.id) && inside.length) rows.push(h("li", { className: "inside" }, h("ul", {}, ...inside.map((i) => itemRow(i, f)))));
        }
      }
      const none = !any ? (lib.unreadable ? "" : "No marks yet. Tap the map, then Save mark, or import a GPX file.") : rows.length ? "" : query ? "Nothing found." : "None yet.";
      list.replaceChildren(...(rows.length ? [h("ul", { className: "mark-list" }, ...rows)] : []), ...(none ? [h("div", {}, none)] : []));
      drawActions(items);
      if (key) list.querySelector<HTMLElement>(`[data-key="${CSS.escape(key)}"]`)?.focus({ preventScroll: true });
    }
    draw();
    redraw = () => list.isConnected && draw();
    openSheet(
      "Marks and tracks",
      ...(message ? [h("div", { className: "row said" }, h("div", { className: "message", role: "status" }, message), ...(undo ? [takeBack] : []))] : []),
      find,
      list,
      ...(shelf.lib().unreadable ? [h("div", {}, "Some marks can't be read in this browser. What is stored was left as it is.")] : []),
      h("div", { className: "hint" }, "Kept only in this browser. Export to a GPX file now and then as a backup."),
      actions,
      file,
    );
  }

  return { open: () => void openList(), redraw: () => redraw?.() };
}
