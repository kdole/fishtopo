import { afterEach, expect, test, vi } from "vitest";
import { coastBlob, coastUrl } from "./coast";

const FILE = '{"type":"Feature"}\n';
afterEach(() => vi.unstubAllGlobals());

function answers(...list: (() => Response)[]) {
  const get = vi.fn(async () => list.shift()!());
  vi.stubGlobal("fetch", get);
  return get;
}

test("asks again after a server error, a dropped connection and a cut-off file", async () => {
  const get = answers(
    () => new Response("", { status: 503 }),
    () => {
      throw new TypeError("Load failed");
    },
    () => new Response(FILE.slice(0, 9)),
    () => new Response(FILE),
  );
  expect(await (await coastBlob("https://x/land.geojson", [0])).text()).toBe(FILE);
  expect(get).toHaveBeenCalledTimes(4);
});

test("a missing file is asked for once, and its own address handed on", async () => {
  const get = answers(() => new Response("", { status: 404 }));
  expect(await coastUrl("https://x/land.geojson")).toBe("https://x/land.geojson");
  expect(get).toHaveBeenCalledTimes(1);
});
