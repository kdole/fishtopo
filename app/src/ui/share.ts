import { button, h } from "./dom";
import { openSheet } from "./sheet";

/** The link to a view (ADR-078), to copy or to hand to the phone's share menu. */
export function openShare(link: string, hasPin: boolean) {
  const field = h("input", { type: "text", readOnly: true, value: link, ariaLabel: "Link", onfocus: () => field.select() });
  const copy = button("Copy link", async () => {
    try {
      await navigator.clipboard.writeText(link);
      copy.textContent = "Copied";
    } catch {
      field.focus(); // no clipboard here (plain http, or refused): selected, ready to copy by hand
    }
  }, "primary");
  const row = h("div", { className: "row" }, copy);
  if ("share" in navigator) {
    // Rejects when the menu is closed without choosing: nothing to do then.
    row.append(button("Share…", () => void navigator.share({ title: "FishTopo", url: link }).catch(() => {})));
  }
  openSheet(
    "Share this view",
    h("div", { className: "hint" }, `Opens the map here, with the same zoom and layers${hasPin ? ", and a pin on the spot you tapped" : ". Tap a spot first to add a pin"}.`),
    field,
    row,
  );
}
