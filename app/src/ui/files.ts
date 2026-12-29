/** GPX files in and out (ADR-049, ADR-092). */
import { parseGpx, toGpx } from "../lib/gpx";
import { type Added, countText, type Found, type Library, newId, toAdd } from "../lib/library";
import type { Store, Undo } from "../lib/store";
import { h } from "./dom";

const MAX_BYTES = 50_000_000; // reading it takes many times that in memory

/** Reads a file and adds what is new in it; returns what to tell the user, and how to undo it. */
export async function importFile(f: File, add: (pick: Parameters<Store["add"]>[0]) => Promise<(Added & { undo: Undo }) | null>): Promise<{ said: string; undo?: Undo }> {
  if (f.size > MAX_BYTES) return { said: `${f.name} is too big: at most 50 MB.` };
  const now = new Date();
  let found: Found;
  try {
    found = parseGpx(await f.text(), now, newId);
  } catch (e) {
    console.warn(e);
    return { said: `Couldn't read ${f.name}: it isn't a GPX file.` };
  }
  const routes = found.routes ? ` ${found.routes === 1 ? "1 route was" : `${found.routes} routes were`} left out: FishTopo has no routes yet.` : "";
  const total = found.marks.length + found.tracks.length;
  if (!total) return { said: `${f.name} has no waypoints or tracks.${routes}` };
  const name = f.name.replace(/\.(gpx|xml)$/i, "").trim().slice(0, 80) || "Imported";
  const added = await add((have) => toAdd(have, found, name, now, newId));
  if (!added) return { said: "Nothing was imported." };
  const n = added.marks.length + added.tracks.length;
  const { updated, undo } = added;
  const changed = updated.marks.length + updated.tracks.length;
  const same = total - n - changed ? `, ${total - n - changed} already here` : "";
  if (!n && changed) return { said: `Updated ${countText(updated.marks.length, updated.tracks.length)}${same}.${routes}`, undo };
  if (!n && updated.folders.length) return { said: `Updated ${updated.folders.length === 1 ? "1 folder" : `${updated.folders.length} folders`}${same}.${routes}`, undo };
  if (!n) return { said: `Nothing new: ${total} already here.${routes}` };
  const into = !found.own && n > 1 ? ` into “${name}”` : "";
  return { said: `Imported ${countText(added.marks.length, added.tracks.length)}${into}${changed ? `, ${changed} updated` : ""}${same}.${routes}`, undo };
}

/** `name`: the file's, without its ending. */
export async function exportFile(store: Store, lib: Library, name: string) {
  let text: string;
  try {
    text = toGpx(lib, await store.points(lib.tracks.map((t) => t.id)));
  } catch (e) {
    console.error(e);
    alert("Couldn't read what is stored. Reload the page and try again.");
    return;
  }
  const safe = name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, "-").trim() || "fishtopo";
  const file = new File([text], `${safe}.gpx`, { type: "application/gpx+xml" });
  // Phones: the share sheet (Files, AirDrop, mail), where the browser takes GPX files. Else a download.
  if (matchMedia("(pointer: coarse)").matches && navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file] });
      return;
    } catch (e) {
      if (e instanceof DOMException && e.name === "AbortError") return; // closed by the user
      console.warn(e);
    }
  }
  const url = URL.createObjectURL(file);
  const a = h("a", { href: url, download: file.name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
