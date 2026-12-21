import { formatLatLon } from "../lib/coords";
import { addDays, formatTime, mapDate, sunTimes, windyUrl } from "../lib/sun";
import { button, h, svg } from "./dom";
import { openSheet } from "./sheet";

/** Sun times for a spot, any date, and the way to windy.com. */
export function openSun(lat: number, lon: number) {
  let date = mapDate(new Date());
  const times = h("dl", { className: "sun-times" });
  const input = h("input", { type: "date", ariaLabel: "Date" });
  const show = () => {
    input.value = date;
    const s = sunTimes(date, lat, lon);
    const rows = [
      ["First light", s.firstLight],
      ["Sunrise", s.sunrise],
      ["Sunset", s.sunset],
      ["Last light", s.lastLight],
    ] as const;
    times.replaceChildren(...rows.flatMap(([k, t]) => [h("dt", {}, k), h("dd", {}, formatTime(t))]));
  };
  const step = (n: number) => () => {
    date = addDays(date, n);
    show();
  };
  input.addEventListener("change", () => {
    if (input.value) date = input.value; // cleared: keep the last date
    show();
  });
  const arrow = (label: string, path: string, n: number) => {
    const b = button("", step(n), "icon");
    b.innerHTML = svg(`<path d="${path}"/>`);
    b.ariaLabel = label;
    return b;
  };
  const back = arrow("Previous day", "M12.5 4.5L7 10l5.5 5.5", -1);
  const next = arrow("Next day", "M7.5 4.5L13 10l-5.5 5.5", 1);
  show();
  openSheet(
    "Sun and weather",
    h("div", { className: "hint" }, formatLatLon(lat, lon)),
    h("div", { className: "row" }, back, input, next),
    times,
    h("a", { href: windyUrl(lat, lon), target: "_blank", rel: "noopener noreferrer" }, "Wind, swell and weather on windy.com"),
  );
}
