import { describe, expect, it, vi } from "vitest";
import { fetchManifest, NoManifest } from "./manifest";

const good = () => new Response('{"region":"r"}', { headers: { "content-type": "application/json" } });
/** Good headers, then the connection drops. */
const cut = () =>
  new Response(new ReadableStream({ start: (c) => c.error(new TypeError("Load failed")) }), {
    headers: { "content-type": "application/json" },
  });
const waits = [0, 0];

describe("fetchManifest", () => {
  it("uses the request already under way", async () => {
    const get = vi.fn(async () => good());
    expect(await fetchManifest("m", Promise.resolve(good()), { waits, get })).toEqual({ region: "r" });
    expect(get).not.toHaveBeenCalled();
  });

  it("asks again when the answer is cut off, the request fails or the server is busy", async () => {
    const get = vi
      .fn<(u: string) => Promise<Response>>()
      .mockRejectedValueOnce(new TypeError("Load failed"))
      .mockResolvedValueOnce(good());
    expect(await fetchManifest("m", Promise.resolve(cut()), { waits, get })).toEqual({ region: "r" });
    expect(get).toHaveBeenCalledTimes(2);
    const busy = vi.fn(async () => good()).mockResolvedValueOnce(new Response("", { status: 503 }));
    expect(await fetchManifest("m", undefined, { waits, get: busy })).toEqual({ region: "r" });
  });

  it("asks again when the first request stalls", async () => {
    const get = vi.fn(async () => good());
    expect(await fetchManifest("m", new Promise(() => {}), { waits, timeout: 20, get })).toEqual({ region: "r" });
  });

  it("gives up after the last wait", async () => {
    const get = vi.fn(async () => cut());
    await expect(fetchManifest("m", undefined, { waits, get })).rejects.toThrow("Load failed");
    expect(get).toHaveBeenCalledTimes(3);
  });

  it("doesn't ask again for a region that isn't there", async () => {
    const get = vi.fn(async () => new Response("<html>", { headers: { "content-type": "text/html" } }));
    await expect(fetchManifest("m", undefined, { waits, get })).rejects.toBeInstanceOf(NoManifest);
    expect(get).toHaveBeenCalledTimes(1);
  });
});
