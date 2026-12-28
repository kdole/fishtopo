/** GPX files in and out (ADR-049, ADR-092). */
import { parseGpx, toGpx } from "../lib/gpx";
import { type Added, countText, type Found, type Library, newId, toAdd } from "../lib/library";
import type { Store } from "../lib/store";
import { h } from "./dom";

const MAX_BYTES = 50_000_000; // reading it takes many times that in memory

/** Reads a file and adds what is new in it; returns what to tell the user. */
export async function importFile(f: File, add: (pick: (have: Library) => Added) => Promise<Added | null>): Promise<string> {
  if (f.size > MAX_BYTES) return `${f.name} is too big: at most 50 MB.`;
  const now = new Date();
  let found: Found;
  try {
    found = parseGpx(await f.text(), now, newId);
  } catch (e) {
    console.warn(e);
    return `Couldn't read ${f.name}: it isn't a GPX file.`;
  }
  const routes = found.routes ? ` ${found.routes === 1 ? "1 route was" : `${found.routes} routes were`} left out: FishTopo has no routes yet.` : "";
  const total = found.marks.length + found.tracks.length;
  if (!total) return `${f.name} has no waypoints or tracks.${routes}`;
  const name = f.name.replace(/\.(gpx|xml)$/i, "").trim().slice(0, 80) || "Imported";
  const added = await add((have) => toAdd(have, found, name, now, newId));
  if (!added) return "Nothing was imported.";
  const n = added.marks.length + added.tracks.length;
  if (!n) return `Nothing new: ${total} already here.${routes}`;
  const into = !found.own && n > 1 ? ` into “${name}”` : "";
  const skipped = total - n ? `, ${total - n} already here` : "";
  return `Imported ${countText(added.marks.length, added.tracks.length)}${into}${skipped}.${routes}`;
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
