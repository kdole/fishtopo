/** Getting the manifest over a phone connection (ADR-079). */

/** The server answered, but not with a manifest: asking again won't help. */
export class NoManifest extends Error {}

/** Rejects if `p` takes longer than `ms`. */
function within<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const late = new Promise<never>((_, rej) => {
    timer = setTimeout(() => rej(new Error(`no answer in ${ms / 1000} s`)), ms);
  });
  return Promise.race([p, late]).finally(() => clearTimeout(timer));
}

/** The JSON at `url`, asked for again after each of `waits` (ms) when the connection fails, stalls or drops
 * partway through the answer (Safari: "Load failed"), or the server has a passing error. `early`: a first
 * request already under way (null: it failed). Every request has its own query string, so no cache can
 * answer with an old build (ADR-065). */
export async function fetchManifest(
  url: string,
  early?: Promise<Response | null>,
  { waits = [500, 2000], timeout = 15_000, get = (u: string) => fetch(u) } = {},
): Promise<unknown> {
  const read = async (asked?: Promise<Response | null>) => {
    const res = (await asked) ?? (await get(`${url}?t=${Date.now()}`));
    if (res.status >= 500 || res.status === 429) throw new Error(`HTTP ${res.status}`);
    // A missing region gets the dev server's index.html (200, text/html), not a 404.
    if (!res.ok || !res.headers.get("content-type")?.includes("json")) throw new NoManifest(`HTTP ${res.status}`);
    return (await res.json()) as unknown; // the body can fail after good headers
  };
  for (let i = 0; ; i++) {
    try {
      return await within(read(i ? undefined : early), timeout);
    } catch (e) {
      if (e instanceof NoManifest || i >= waits.length) throw e;
      console.warn(`${url}: ${e instanceof Error ? e.message : String(e)}; asking again`);
      await new Promise((done) => setTimeout(done, waits[i]));
    }
  }
}
