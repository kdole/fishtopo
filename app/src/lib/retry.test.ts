import { describe, expect, it } from "vitest";
import { passing, retrying } from "./retry";

const failing = (times: number, error: () => Error) => {
  let asked = 0;
  const get = async () => {
    if (asked++ < times) throw error();
    return asked;
  };
  return get;
};
const drop = () => new TypeError("Load failed");

describe("retrying", () => {
  it("asks again after dropped connections, then gives up", async () => {
    expect(await retrying(failing(2, drop), { waits: [0, 0] })).toBe(3);
    await expect(retrying(failing(3, drop), { waits: [0, 0] })).rejects.toThrow("Load failed");
    expect(await retrying(failing(9, drop), { waits: [0], forever: true })).toBe(10);
  });
  it("doesn't ask again for what isn't there or isn't wanted any more", async () => {
    await expect(retrying(failing(1, () => new Error("Bad response code: 404")), { waits: [0] })).rejects.toThrow("404");
    const abort = new AbortController();
    const p = retrying(failing(1, drop), { signal: abort.signal, waits: [5] });
    abort.abort();
    await expect(p).rejects.toThrow();
  });
  it("tells passing errors from lasting ones", () => {
    expect(passing(new Error("Bad response code: 503"))).toBe(true);
    expect(passing(Object.assign(new Error("x"), { status: 404 }))).toBe(false);
    expect(passing(Object.assign(new Error("Load failed"), { status: 0 }))).toBe(true);
    expect(passing(new DOMException("aborted", "AbortError"))).toBe(false);
  });
});
