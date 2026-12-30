/** Live location sharing (ADR-082): links, encryption and what is sent. The link's secret is after the `#`,
 * which browsers don't send, and the group's name on the server is derived from it one way: the server
 * passes on positions it can't read. */
import { formatDistance, leg } from "./geo";

export interface LiveLink {
  secret: string; // 128 bits, base64url
  until: number; // ms; the group ends then
}

export interface Position {
  id: string; // member
  name: string;
  lat: number;
  lon: number;
  t: number; // ms, the sender's clock
  speed: number | null; // m/s
  course: number | null; // over ground, degrees true
  accuracy: number | null; // m; null from an app that doesn't say
}

export interface Keys {
  group: string;
  key: CryptoKey;
}

export const MAX_NAME = 24;
export const MS_PER_KN = 1852 / 3600;
export const MIN_COURSE_MS = MS_PER_KN; // 1 kn: below it a GPS course is mostly noise

const b64 = (b: Uint8Array) => btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const unb64 = (s: string) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
const hex = (b: Uint8Array) => [...b].map((v) => v.toString(16).padStart(2, "0")).join("");
const random = (n: number) => crypto.getRandomValues(new Uint8Array(n));

/** Proves to the server who you are; the others only learn the name made from it (ADR-083). */
export interface Member {
  id: string;
  token: string;
}

export async function newMember(): Promise<Member> {
  const token = hex(random(16));
  // As in worker/limits.ts, which is deployed without the app's code.
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  return { token, id: hex(new Uint8Array(hash).subarray(0, 8)) };
}

/** Ends on a whole minute, which keeps the link short. */
export function newLink(hours: number, now: number): LiveLink {
  return { secret: b64(random(16)), until: Math.ceil((now + hours * 3_600_000) / 60_000) * 60_000 };
}

export const linkUrl = (base: string, l: LiveLink) => `${base}#live=${l.secret}.${(l.until / 60_000).toString(36)}`;

/** The group in an address's `#…` part; null if there's none, or it was cut short. */
export function parseLink(hash: string): LiveLink | null {
  const m = /^#live=([\w-]{22})\.([0-9a-z]{5,6})$/.exec(hash);
  return m && { secret: m[1]!, until: parseInt(m[2]!, 36) * 60_000 };
}

/** The end goes in too: a link with its end changed leads to another, empty group. */
export async function deriveKeys({ secret, until }: LiveLink): Promise<Keys> {
  const base = await crypto.subtle.importKey("raw", unb64(secret), "HKDF", false, ["deriveBits", "deriveKey"]);
  const hkdf = (info: string) => ({ name: "HKDF", hash: "SHA-256", salt: new Uint8Array(), info: new TextEncoder().encode(`fishtopo live ${info} ${until}`) });
  return {
    group: hex(new Uint8Array(await crypto.subtle.deriveBits(hkdf("group"), base, 128))),
    key: await crypto.subtle.deriveKey(hkdf("key"), base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]),
  };
}

export async function seal(key: CryptoKey, p: Position): Promise<string> {
  const iv = random(12);
  const data = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, new TextEncoder().encode(JSON.stringify(p))));
  const all = new Uint8Array(iv.length + data.length);
  all.set(iv);
  all.set(data, iv.length);
  return b64(all);
}

/** What `member` sent; null if it wasn't sealed with this key or makes no sense. */
export async function unseal(key: CryptoKey, text: string, member: string): Promise<Position | null> {
  try {
    const all = unb64(text);
    const data = await crypto.subtle.decrypt({ name: "AES-GCM", iv: all.subarray(0, 12) }, key, all.subarray(12));
    const p = readPosition(JSON.parse(new TextDecoder().decode(data)));
    return p?.id === member ? p : null;
  } catch {
    return null;
  }
}

export function readPosition(v: unknown): Position | null {
  if (typeof v !== "object" || v === null) return null;
  const { id, name, lat, lon, t, speed, course, accuracy } = v as Record<string, unknown>;
  const num = (n: unknown, min: number, max: number): n is number => typeof n === "number" && n >= min && n <= max;
  if (typeof id !== "string" || typeof name !== "string" || !cleanName(name)) return null;
  if (!num(lat, -85, 85) || !num(lon, -180, 180) || !num(t, 0, 8.64e15)) return null;
  return { id, name: cleanName(name), lat, lon, t, speed: num(speed, 0, 200) ? speed : null, course: num(course, 0, 360) ? course : null, accuracy: num(accuracy, 0, 1e8) ? accuracy : null };
}

/** Without control and text-direction characters, at most MAX_NAME characters. */
export const cleanName = (s: string) => [...s.replace(/[\p{Cc}\p{Cf}\s]+/gu, " ").trim()].slice(0, MAX_NAME).join("").trim();

/** "KD" for Krishna Dole, "Kr" for Krishna */
export function initials(name: string): string {
  const words = name.split(" ").map((w) => [...w]);
  return words.length > 1 ? (words[0]![0]! + words.at(-1)![0]!).toUpperCase() : words[0]![0]!.toUpperCase() + (words[0]![1] ?? "");
}

const COLORS = ["#c2185b", "#7b1fa2", "#3949ab", "#00695c", "#2e7d32", "#bf360c", "#5d4037", "#37474f", "#01579b", "#8e5a00"];
export const memberColor = (id: string) => COLORS[parseInt(id.slice(0, 6), 16) % COLORS.length] ?? COLORS[0]!;

export interface Fix {
  lat: number;
  lon: number;
  t: number;
  accuracy: number; // m
}

/** Speed and course from two fixes, for devices that don't give them; null if the move is within the GPS's error. */
export function motion(a: Fix, b: Fix): { speed: number; course: number } | null {
  const s = (b.t - a.t) / 1000;
  const { m, course } = leg([a.lon, a.lat], [b.lon, b.lat]);
  return s < 3 || m < Math.max(a.accuracy, b.accuracy) ? null : { speed: m / s, course };
}

/** Speed and course at a fix: the device's own where it gives them (phones may give a speed without a course),
 * else worked out from the earlier fixes, oldest first: speed over all of them, course over the last stretch
 * long enough to tell, so that it follows a turn. */
export function speedAndCourse(own: { speed: number | null; heading: number | null }, earlier: Fix[], f: Fix): { speed: number | null; course: number | null } {
  const speed = own.speed !== null && own.speed >= 0 ? own.speed : (earlier[0] && motion(earlier[0], f)?.speed) ?? null;
  if (own.heading !== null && own.heading >= 0) return { speed, course: own.heading }; // NaN when standing still
  for (const e of [...earlier].reverse()) {
    const m = motion(e, f);
    if (m) return { speed, course: m.course };
  }
  return { speed, course: null };
}

/** The course, if fast enough for it to mean something. */
export const steadyCourse = (p: { speed: number | null; course: number | null }) => (p.speed !== null && p.speed >= MIN_COURSE_MS ? p.course : null);

export const formatSpeed = (ms: number) => `${(ms / MS_PER_KN).toFixed(1)} kn`;

const ROUGH_M = 100; // GPS is good to 5–30 m; phones without "precise location" and laptops only to kilometres

/** "± 2.70 nm" for a position too rough to be taken for the spot it's drawn at, else "". */
export const roughness = (p: { accuracy: number | null }) => (p.accuracy !== null && p.accuracy > ROUGH_M ? `± ${formatDistance(p.accuracy)}` : "");

export const FRESH_MS = 60_000;

export function formatAge(ms: number): string {
  if (ms < FRESH_MS) return "now";
  const min = Math.floor(ms / 60_000);
  return min < 60 ? `${min} min ago` : `${Math.floor(min / 60)} h ago`;
}
