/** Where the map data comes from (ADR-071). Production always reads the published region from our own data
 * host: an address that could point the app elsewhere would let anyone show false depths on fishtopo.com. */

export const REGION = "norcal";

export interface DataSource {
  region: string;
  /** Base URL of all regions; null: the build's own. */
  data: string | null;
}

/** `?region=<name>` and `?data=<url>`, for development only: call it behind `import.meta.env.DEV`, so
 * production builds don't contain it (scripts/check-build.mjs checks). */
export function devSource(search: string): DataSource {
  const q = new URLSearchParams(search);
  const region = q.get("region") ?? REGION;
  // A name, never a URL or path: `new URL("//other.example/", base)` would leave the base's host.
  if (!/^[a-z0-9][a-z0-9-]*$/.test(region)) throw new Error("?region= takes a region's name, such as pedro-point");
  return { region, data: q.get("data") };
}

/** The region's folder, ending in "/". `page`: what a relative base is relative to. */
export function regionBase({ region, data }: DataSource, builtIn: string, page: string): string {
  const base = data ?? builtIn;
  return new URL(`${region}/`, new URL(base.endsWith("/") ? base : base + "/", page)).href;
}
