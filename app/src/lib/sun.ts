/** Sun times from NOAA's solar equations, on the device (ADR-049). Good to about a minute at our latitudes. */

export interface SunTimes {
  firstLight: Date | null; // civil twilight: sun 6° below the horizon
  sunrise: Date | null;
  sunset: Date | null;
  lastLight: Date | null;
}

const TIME_ZONE = "America/Los_Angeles"; // the map's, whatever the phone is set to
const DAY_MS = 86_400_000;
const rad = (d: number) => (d * Math.PI) / 180;
const deg = (r: number) => (r * 180) / Math.PI;

/** Sun's declination (degrees) and the equation of time (minutes) at a moment. */
function sunAt(ms: number): { decl: number; eqTime: number } {
  const t = (ms / DAY_MS + 2440587.5 - 2451545) / 36525; // Julian centuries since J2000
  const l0 = rad(280.46646 + t * (36000.76983 + t * 0.0003032));
  const m = rad(357.52911 + t * (35999.05029 - 0.0001537 * t));
  const e = 0.016708634 - t * (0.000042037 + 0.0000001267 * t);
  const center =
    Math.sin(m) * (1.914602 - t * (0.004817 + 0.000014 * t)) +
    Math.sin(2 * m) * (0.019993 - 0.000101 * t) +
    Math.sin(3 * m) * 0.000289;
  const omega = rad(125.04 - 1934.136 * t);
  const lambda = l0 + rad(center - 0.00569 - 0.00478 * Math.sin(omega));
  const eps = rad(23.4392911 - 0.0130042 * t + 0.00256 * Math.cos(omega));
  const y = Math.tan(eps / 2) ** 2;
  const eq =
    y * Math.sin(2 * l0) -
    2 * e * Math.sin(m) +
    4 * e * y * Math.sin(m) * Math.cos(2 * l0) -
    0.5 * y * y * Math.sin(4 * l0) -
    1.25 * e * e * Math.sin(2 * m);
  return { decl: deg(Math.asin(Math.sin(eps) * Math.sin(lambda))), eqTime: 4 * deg(eq) };
}

/** When the sun's centre passes `altitude` degrees on the morning (-1) or evening (+1) side of noon. */
function crossing(day: number, lat: number, lon: number, altitude: number, side: -1 | 1): Date | null {
  let min = 720 - 4 * lon; // minutes after 0h UTC of the date; starts at mean solar noon
  for (let i = 0; i < 4; i++) {
    const { decl, eqTime } = sunAt(day + min * 60_000);
    const cosH =
      (Math.sin(rad(altitude)) - Math.sin(rad(lat)) * Math.sin(rad(decl))) /
      (Math.cos(rad(lat)) * Math.cos(rad(decl)));
    if (Math.abs(cosH) > 1) return null; // polar day or night
    min = 720 - 4 * lon - eqTime + side * 4 * deg(Math.acos(cosH));
  }
  return new Date(day + min * 60_000);
}

/** Sun times for a calendar date ("2026-12-19") at a place. */
export function sunTimes(date: string, lat: number, lon: number): SunTimes {
  const day = Date.parse(`${date}T00:00:00Z`);
  const horizon = -0.833; // refraction and the sun's radius
  return {
    firstLight: crossing(day, lat, lon, -6, -1),
    sunrise: crossing(day, lat, lon, horizon, -1),
    sunset: crossing(day, lat, lon, horizon, 1),
    lastLight: crossing(day, lat, lon, -6, 1),
  };
}

/** Today's date at the map, "2026-12-19". */
export function mapDate(now: Date): string {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", { timeZone: TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit" })
      .formatToParts(now)
      .map((x) => [x.type, x.value]),
  );
  return `${p.year}-${p.month}-${p.day}`;
}

export function addDays(date: string, n: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);
}

/** "7:20 AM PST" */
export function formatTime(t: Date | null): string {
  if (!t) return "none";
  return new Intl.DateTimeFormat("en-US", {
    timeZone: TIME_ZONE,
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
  }).format(new Date(Math.round(t.getTime() / 60_000) * 60_000)); // nearest minute, as almanacs print
}

/** "Dec 20" */
export const formatDay = (t: Date) => new Intl.DateTimeFormat("en-US", { timeZone: TIME_ZONE, month: "short", day: "numeric" }).format(t);

/** "Dec 20, 2026" */
const DATE = new Intl.DateTimeFormat("en-US", { timeZone: TIME_ZONE, dateStyle: "medium" }); // kept: every mark needs it
export const formatDate = (t: Date) => DATE.format(t);

/** "Dec 20, 2026, 7:20 AM" */
export const formatDateTime = (t: Date) =>
  new Intl.DateTimeFormat("en-US", { timeZone: TIME_ZONE, dateStyle: "medium", timeStyle: "short" }).format(t);

/** "7:00 AM PST to 9:10 AM PST", with the dates if they differ */
export function formatSpan(from: Date, to: Date): string {
  const as = mapDate(from) === mapDate(to) ? formatTime : formatDateTime;
  return `${as(from)} to ${as(to)}`;
}

/** windy.com at a spot: wind (its default layer) on the map, waves and swell in the forecast bar below. */
export function windyUrl(lat: number, lon: number): string {
  const p = [lat.toFixed(3), lon.toFixed(3)];
  return `https://www.windy.com/${p.join("/")}/waves?${p.join(",")},10`;
}
