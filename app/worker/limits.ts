/** The relay's rules that need nothing of Cloudflare's, so that they can be tested (ADR-083). */

/** A member's public name, from the token only their device has: the others learn the name, and can't connect as them. */
export async function memberId(token: string): Promise<string> {
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token)));
  return [...hash.subarray(0, 8)].map((v) => v.toString(16).padStart(2, "0")).join("");
}

/** What connections are counted by: the address, or an IPv6 one's /64, which one customer has all of. */
export function addressKey(ip: string): string {
  if (!ip.includes(":") || ip.includes(".")) return ip;
  const [head = "", tail] = ip.split("::");
  const groups = (s: string) => (s ? s.split(":") : []);
  const [a, b] = [groups(head), groups(tail ?? "")];
  const all = tail === undefined ? a : [...a, ...Array<string>(Math.max(0, 8 - a.length - b.length)).fill("0"), ...b];
  return all.slice(0, 4).map((g) => parseInt(g, 16).toString(16)).join(":") + "::/64";
}

const BURST = 10; // messages held up by a bad connection arrive all at once
const REFILL_MS = 2000; // the app sends every 5 s

export interface Allowance {
  left: number;
  at: number; // ms
}

export const fullAllowance = (now: number): Allowance => ({ left: BURST, at: now });

/** The allowance after one more message; null if there was none left. */
export function spend({ left, at }: Allowance, now: number): Allowance | null {
  const have = Math.min(BURST, left + Math.max(0, now - at) / REFILL_MS);
  return have < 1 ? null : { left: have - 1, at: now };
}
