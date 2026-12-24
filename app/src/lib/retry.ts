/** Asking again when a phone's connection drops (ADR-079, ADR-081). */

/** Whether asking again could help: a dropped connection, a cut-off answer or a passing server error, not a 404. */
export function passing(e: unknown): boolean {
  if (!(e instanceof Error) || e.name === "AbortError") return false;
  const status = (e as { status?: unknown }).status ?? /^Bad response code: (\d+)/.exec(e.message)?.[1]; // MapLibre's, PMTiles'
  if (status !== undefined) return !(Number(status) >= 400 && Number(status) < 500) || Number(status) === 429; // 0: no answer
  return e instanceof TypeError || e instanceof SyntaxError; // fetch's network errors; JSON cut off
}

/** `get`, again after each of `waits` (ms) while it fails in passing. `forever`: then on at the last of them. */
export async function retrying<T>(
  get: () => Promise<T>,
  { signal, waits = [500, 2000, 5000], forever = false }: { signal?: AbortSignal; waits?: number[]; forever?: boolean } = {},
): Promise<T> {
  for (let i = 0; ; i++) {
    try {
      return await get();
    } catch (e) {
      if (signal?.aborted || !passing(e) || (i >= waits.length && !forever)) throw e;
      await new Promise((done) => setTimeout(done, waits[Math.min(i, waits.length - 1)]));
      signal?.throwIfAborted();
    }
  }
}
