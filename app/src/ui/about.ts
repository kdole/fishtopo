import { button, h } from "./dom";
import { openSheet } from "./sheet";

/** Where problems are reported (forwarded by Cloudflare Email Routing, ADR-072). */
const EMAIL = "hello@fishtopo.com";
/** Data sources, filled in as the map learns which it uses. */
const credits = ["Coastline, roads and place names: OpenStreetMap contributors (ODbL), OpenMapTiles, OpenFreeMap"];
export const addCredits = (...more: string[]) => void credits.push(...more);

/** More about reading the map, for layers not every build has. */
const reading: string[] = [];
export const addReading = (text: string) => void reading.push(text);

const NOTICE_KEY = "fishtopo.notice";

const section = (heading: string, ...items: (string | Node)[][]) =>
  h("section", {}, h("h3", {}, heading), ...items.map((i) => h("p", {}, ...i)));

/** @param sources scrolled to the data sources */
export function openAbout(sources = false) {
  const sourcesHeading = h("h3", {}, "Data sources");
  openSheet(
    "About FishTopo",
    h(
      "div",
      { className: "about" },
      h("p", {}, h("strong", { className: "nfn" }, "Not for navigation."), " A free map for fishing, planning, and gazing at the briny deep. Use official charts to navigate."),
      section(
        "Reading the map",
        ["Tap the water for depth and position. Tap a hazard, buoy or protected area for details."],
        [
          "Depths are in feet at mean lower low water, the average of each day's lower low tide, as on US charts. The water is usually deeper than shown, but it can be shallower on a minus tide. Red areas dry at low tide.",
        ],
        ...reading.map((text) => [text]),
      ),
      section(
        "Where to be careful",
        ["Diagonal lines mark shallow water (to 100 ft) known only from old surveys or chart soundings: where it looks smooth, the real bottom may not be. Deeper, tap to see if a depth is low confidence. Water without lines can be wrong too."],
        ["Some marks aren't real: parallel bars, straight edges where surveys meet, small lumps along beaches. Sandbars and channels move, and not every rock is shown."],
        ["Fishing rules change. Check the official rules before you fish; each protected area links to them."],
      ),
      section(
        "Privacy",
        ["No accounts, ads or tracking. Your marks and tracks stay on this device, and so does your location unless you share it. Clearing your browser's data deletes your marks and tracks, so export them to keep a copy."],
        ["Live location sharing runs only while you're in a group you started or joined. Everyone with the group's link sees your name, position and speed. They are encrypted between your devices, so we can't read them. Our server keeps your last position, encrypted, until you stop or the group ends."],
        ["As with any website, the companies that deliver the map (Cloudflare, and OpenFreeMap for the base map) can see your IP address and which map areas you load. The windy.com link sends Windy the spot you picked, only if you follow it. If you email us, we see your address and what you write."],
      ),
      section("Report a problem", [
        "Something wrong or missing? Email ",
        h("a", { href: `mailto:${EMAIL}?subject=FishTopo` }, EMAIL),
        ". For a problem on the map, include the position: tap the spot to see it.",
      ]),
      sourcesHeading,
      h("ul", {}, ...credits.map((c) => h("li", {}, c))),
    ),
  );
  if (sources) sourcesHeading.scrollIntoView();
}

/** "Not for navigation", once per device: it stays until answered.
 * @param more offer About; not over a form that waits below, which About would replace */
export function showNotice(more = true) {
  try {
    if (localStorage.getItem(NOTICE_KEY)) return;
  } catch {
    // storage blocked: show it each time
  }
  const dialog = h("dialog", { id: "notice" });
  dialog.setAttribute("aria-labelledby", "notice-title");
  dialog.append(
    h("h2", { id: "notice-title" }, "Not for navigation"),
    h("p", {}, "FishTopo is for fishing, planning, and gazing at the briny deep. Depths can be wrong or out of date, and not every hazard is shown. Use official charts to navigate."),
    h(
      "div",
      { className: "row" },
      button("OK", () => dialog.close(), "primary"),
      ...(more ? [button("More about the map", () => (dialog.close(), openAbout()))] : []),
    ),
  );
  dialog.addEventListener("close", () => {
    try {
      localStorage.setItem(NOTICE_KEY, "1");
    } catch {
      // storage blocked
    }
    dialog.remove();
  });
  document.body.append(dialog);
  dialog.showModal();
}
