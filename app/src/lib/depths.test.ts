import { expect, it, vi } from "vitest";
import { depthReader } from "./depths";

// 2 × 2 px: −10 m left, +2 m right
const pixel = (m: number) => [Math.floor((m + 32768) / 256), (m + 32768) % 256, 0, 255];
const decode = async () => ({ width: 2, height: 2, pixels: new Uint8ClampedArray([-10, 2, -10, 2].flatMap(pixel)) });
const there = { data: new ArrayBuffer(0) };

it("reads the pixel under a point, and asks for its tile once", async () => {
  const getZxy = vi.fn(async () => there);
  const depths = depthReader({ getZxy }, { zoom: 1 }, null, decode);
  expect(await depths({ lng: -170, lat: 40 })).toBe(-10);
  expect(await depths({ lng: -10, lat: 40 })).toBe(2);
  expect(getZxy).toHaveBeenCalledTimes(1);
});

it("falls back to the coarse zoom, and knows no depth outside the region", async () => {
  const getZxy = vi.fn(async (z: number) => (z === 1 ? there : undefined));
  const depths = depthReader({ getZxy }, { zoom: 3, coarse_zoom: 1 }, [[-180, 0], [-180, 60], [0, 60], [0, 0]], decode);
  expect(await depths({ lng: -170, lat: 40 })).toBe(-10);
  expect(await depths({ lng: 10, lat: 40 })).toBeNull();
});

it("tries again after a failed download", async () => {
  const getZxy = vi.fn(async () => there).mockRejectedValueOnce(new Error("offline"));
  const depths = depthReader({ getZxy }, { zoom: 1 }, null, decode);
  await expect(depths({ lng: -170, lat: 40 })).rejects.toThrow("offline");
  expect(await depths({ lng: -170, lat: 40 })).toBe(-10);
});
