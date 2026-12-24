/** Exact pixels of a depth tile. Some browsers (Brave; Safari and Firefox in some private modes) change
 * canvas pixels slightly when they are read, against tracking. One step of red is 256 m of depth, so there
 * the pixels are read without a canvas, as MapLibre does for its own terrain tiles (ADR-081). */

let noisy: boolean | undefined;

/** Whether this browser changes canvas pixels: colours drawn don't come back the same. */
function canvasNoisy(): boolean {
  if (noisy === undefined) {
    const n = 8;
    const ctx = new OffscreenCanvas(n, n).getContext("2d", { willReadFrequently: true })!;
    for (let i = 0; i < n * n; i++) {
      ctx.fillStyle = `rgb(${3 * i},${3 * i + 1},${3 * i + 2})`;
      ctx.fillRect(i % n, Math.floor(i / n), 1, 1);
    }
    const d = ctx.getImageData(0, 0, n, n).data;
    noisy = Array.from({ length: n * n }, (_, i) => i).some((i) => [0, 1, 2].some((c) => d[4 * i + c] !== 3 * i + c));
  }
  return noisy;
}

/** RGBA of the whole image. Throws where it can't be read exactly: no depth is better than a wrong one. */
export async function readPixels(img: ImageBitmap): Promise<Uint8ClampedArray> {
  const { width, height } = img;
  if (!canvasNoisy()) {
    const ctx = new OffscreenCanvas(width, height).getContext("2d", { willReadFrequently: true })!;
    ctx.drawImage(img, 0, 0);
    return ctx.getImageData(0, 0, width, height).data;
  }
  if (typeof VideoFrame === "undefined") throw new Error("this browser changes the pixels of depth tiles");
  const frame = new VideoFrame(img, { timestamp: 0 });
  try {
    const format = String(frame.format);
    if (!/^(RGB|BGR)[AX]$/.test(format)) throw new Error(`depth tile pixels come as ${format}`);
    const out = new Uint8ClampedArray(width * height * 4);
    await frame.copyTo(out, { rect: { x: 0, y: 0, width, height }, layout: [{ offset: 0, stride: 4 * width }] });
    for (let i = 0; i < out.length; i += 4) {
      if (format.startsWith("B")) [out[i], out[i + 2]] = [out[i + 2]!, out[i]!];
      if (format.endsWith("X")) out[i + 3] = 255; // no alpha: whatever was there
    }
    return out;
  } finally {
    frame.close();
  }
}
