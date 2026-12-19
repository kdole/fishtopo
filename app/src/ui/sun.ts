import { formatLatLon } from "../lib/coords";
import { addDays, formatTime, mapDate, sunTimes, windyUrl } from "../lib/sun";
import { button, h } from "./dom";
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
  const back = button("‹", step(-1));
  back.ariaLabel = "Previous day";
  const next = button("›", step(1));
  next.ariaLabel = "Next day";
  show();
  openSheet(
    "Sun and weather",
    h("div", { className: "hint" }, formatLatLon(lat, lon)),
    h("div", { className: "row" }, back, input, next),
    times,
    h("a", { href: windyUrl(lat, lon), target: "_blank", rel: "noopener noreferrer" }, "Wind, swell and weather on windy.com"),
  );
}
