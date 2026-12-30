/// <reference lib="webworker" />
/** Off the main thread (dragging stalled while tiles came in): cuts land tiles to our coastline and draws
 * the drying strip. The page fetches the tile bytes; this answers with finished images.
 *
 * Messages in: `{type: "coast", url}` once; `{type: "clip", id, z, x, y}` (then, if the tile has land,
 * we ask for its bytes with `{id, want: true}` and get `{id, bytes}` back); `{type: "dry", id, z, x, y, dem, photo}`;
 * `{type: "ground", id, lon, lat}`. Out: `{id, bmp}`, `{id, land}` or `{id, error}`. */
import { blank, decodeElevations, dryingAlpha } from "../lib/drying";
import { readPixels } from "../lib/pixels";
import { isLand, type Ring, tilePaths, type WorldRing, worldRings } from "../lib/landclip";

declare const self: DedicatedWorkerGlobalScope;

/** Depth tiles around a land tile: `parts` row-major, `k` across, and where the tile sits. */
export interface DemParts {
  parts: (ArrayBuffer | null)[];
  k: number;
  up: number;
  x: number;
  y: number;
  /** Squares of the land tile, row-major, that count as no data. */
  gaps?: boolean[];
}

/** The coastline, from the address the page sends once it has the file; tiles asked for before that wait. */
let coastAt!: (url: string) => void;
const rings = new Promise<string>((res) => (coastAt = res)).then(readCoast);
rings.catch(() => {}); // reported by the tiles that wait for it
const waiting = new Map<number, (b: ArrayBuffer | null) => void>();

async function readCoast(url: string): Promise<WorldRing[]> {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`coastline: HTTP ${r.status}`);
  const { geometry: g } = (await r.json()) as { geometry: { type: string; coordinates: Ring[] | Ring[][] } };
  return worldRings(g.type === "Polygon" ? [g.coordinates as Ring[]] : (g.coordinates as Ring[][]));
}

/** The image in `bytes`; a failure says what arrived (Safari's own message names neither). */
async function decode(bytes: ArrayBuffer, what: string): Promise<ImageBitmap> {
  try {
    return await createImageBitmap(new Blob([bytes]));
  } catch (e) {
    const start = [...new Uint8Array(bytes, 0, Math.min(8, bytes.byteLength))].map((b) => b.toString(16).padStart(2, "0")).join(" ");
    throw new Error(`${what}: ${String(e)} (${bytes.byteLength} bytes: ${start})`);
  }
}

const empty = () => {
  const c = new OffscreenCanvas(256, 256);
  c.getContext("2d"); // transferring needs a context
  return c.transferToImageBitmap();
};

async function clip(id: number, z: number, x: number, y: number): Promise<ImageBitmap> {
  const paths = tilePaths(await rings, z, x, y, 256);
  if (!paths.length) return empty();
  const bytes = await new Promise<ArrayBuffer | null>((res) => {
    waiting.set(id, res);
    self.postMessage({ id, want: true });
  });
  if (!bytes) return empty();
  const img = await decode(bytes, `tile ${z}/${x}/${y}`);
  const canvas = new OffscreenCanvas(256, 256);
  const ctx = canvas.getContext("2d")!;
  const path = new Path2D();
  for (const p of paths) {
    for (let i = 0; i < p.length; i += 2) i ? path.lineTo(p[i]!, p[i + 1]!) : path.moveTo(p[i]!, p[i + 1]!);
    path.closePath();
  }
  ctx.fill(path, "evenodd");
  // One tile pixel past the coast: cut exactly there, the soft last pixel lets the plain land fill
  // underneath show as a pale line.
  ctx.lineWidth = 2;
  ctx.lineJoin = "round";
  ctx.stroke(path);
  ctx.globalCompositeOperation = "source-in";
  ctx.drawImage(img, 0, 0, 256, 256);
  img.close();
  return canvas.transferToImageBitmap();
}

/** The depth tiles as one elevation grid, with where the land tile sits in it. */
async function elevations({ parts, k, up, x, y, gaps }: DemParts) {
  const bmps = await Promise.all(parts.map((t, i) => (t ? decode(t, `depth tile ${i}`) : null)));
  let n = 0;
  for (const b of bmps) if (b) n = b.width;
  if (!n) return null;
  const elev = new Float32Array((n * k) ** 2).fill(NaN);
  for (const [i, b] of bmps.entries()) {
    if (!b) continue;
    const part = decodeElevations(await readPixels(b));
    b.close();
    const at = Math.floor(i / k) * n * n * k + (i % k) * n; // its first pixel in the grid
    for (let y = 0; y < n; y++) elev.set(part.subarray(y * n, (y + 1) * n), at + y * n * k);
  }
  const step = (n * k) / up / 256; // the tile's pixel step in grid pixels
  const [x0, y0] = [(x % up) * 256 * step, (y % up) * 256 * step];
  if (gaps) blank(elev, n * k, x0, y0, 256 * step, gaps);
  return { elev, w: n * k, x0, y0, step };
}

/** The photo where the ground dries at low water (above MLLW), clear elsewhere. */
async function dry(dem: DemParts | null, photo: ArrayBuffer | null): Promise<ImageBitmap> {
  const canvas = new OffscreenCanvas(256, 256);
  const ctx = canvas.getContext("2d")!;
  const g = dem && photo ? await elevations(dem) : null;
  if (g && photo) {
    const a = dryingAlpha(g.elev, g.w, g.w, g.x0, g.y0, g.step, 256);
    if (a.some((v) => v)) {
      const rgba = new Uint8ClampedArray(256 * 256 * 4);
      for (let i = 0; i < a.length; i++) rgba[4 * i + 3] = a[i]!;
      ctx.putImageData(new ImageData(rgba, 256, 256), 0, 0);
      ctx.globalCompositeOperation = "source-in";
      const img = await decode(photo, "photo tile");
      ctx.drawImage(img, 0, 0, 256, 256);
      img.close();
    }
  }
  return canvas.transferToImageBitmap();
}

self.onmessage = async ({ data: m }) => {
  if (m.type === "coast") {
    coastAt(m.url);
    return;
  }
  if ("bytes" in m) {
    waiting.get(m.id)?.(m.bytes);
    waiting.delete(m.id);
    return;
  }
  try {
    if (m.type === "ground") return self.postMessage({ id: m.id, land: isLand(await rings, m.lon, m.lat) });
    const bmp = m.type === "clip" ? await clip(m.id, m.z, m.x, m.y) : await dry(m.dem, m.photo);
    self.postMessage({ id: m.id, bmp }, [bmp]);
  } catch (e) {
    self.postMessage({ id: m.id, error: String(e) });
  }
};
