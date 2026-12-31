/** Links to a view of the map (ADR-078, ADR-108): `#map=<zoom>/<lat>/<lon>&pin=<lat>,<lon>&land=photo&water=temp&breaks=1&off=mpa,navaids`.
 * All after the `#`, which browsers don't send to any server: shared spots stay between the people sharing. */

export type Point = { lat: number; lon: number };

export interface View {
  center: Point;
  zoom: number;
  pin?: Point; // the tapped spot
  land?: string; // land map option (landmap.ts checks it)
  off: string[]; // layers of the panel that are switched off
  water?: Water;
  breaks?: boolean; // temperature breaks
}

/** What colours the water. */
export type Water = "depth" | "temp";

/** The water's part of an address; also without a position, for a link that only opens on the temperature. */
export function parseWater(hash: string): Pick<View, "water" | "breaks"> {
  const q = new URLSearchParams(hash.replace(/^#/, ""));
  const [water, breaks] = [q.get("water"), q.get("breaks")];
  return { water: water === "depth" || water === "temp" ? water : undefined, breaks: breaks === "1" ? true : breaks === "0" ? false : undefined };
}

const PIN_ZOOM = 15; // a link with only a pin

/** A number in plain decimals within ±max, or null: links get cut and mistyped. */
function num(s: string | undefined, max: number): number | null {
  if (!s || !/^-?\d+(\.\d+)?$/.test(s)) return null;
  const n = Number(s);
  return Math.abs(n) <= max ? n : null;
}

function point(lat: string | undefined, lon: string | undefined): Point | null {
  const [a, b] = [num(lat, 85), num(lon, 180)];
  return a === null || b === null ? null : { lat: a, lon: b };
}

/** The view in an address's `#…` part; null if it holds none that makes sense. */
export function parseView(hash: string): View | null {
  const q = new URLSearchParams(hash.replace(/^#/, ""));
  const [z, ...at] = (q.get("map") ?? "").split("/");
  const pin = point(...((q.get("pin") ?? "").split(",") as [string, string?])) ?? undefined;
  const center = point(at[0], at[1]) ?? pin;
  if (!center) return null;
  const zoom = Math.max(num(z, 24) ?? PIN_ZOOM, 0);
  return { center, zoom, pin, land: q.get("land") ?? undefined, off: (q.get("off") ?? "").split(",").filter(Boolean), ...parseWater(hash) };
}

/** `base`: the site's address. 5 decimals are ~1 m. */
export function viewLink(base: string, v: View): string {
  const f = (n: number) => String(+n.toFixed(5));
  const parts = [`map=${+v.zoom.toFixed(2)}/${f(v.center.lat)}/${f(v.center.lon)}`];
  if (v.pin) parts.push(`pin=${f(v.pin.lat)},${f(v.pin.lon)}`);
  if (v.land) parts.push(`land=${v.land}`);
  if (v.water) parts.push(`water=${v.water}`);
  if (v.breaks !== undefined) parts.push(`breaks=${+v.breaks}`);
  if (v.off.length) parts.push(`off=${v.off.join(",")}`);
  return `${base}#${parts.join("&")}`;
}
