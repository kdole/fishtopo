/** Depths read straight from the DEM tiles (ADR-026): for a tapped spot, and under the boat as it moves. */
import type { PMTiles } from "pmtiles";
import { decodeTerrarium } from "./depth";
import { inRing, type LonLat } from "./geo";
import { readPixels } from "./pixels";

/** The tiles hold land as at most +2 m (docs/architecture/pipeline.md): from here up it is land, not a drying flat. */
export const LAND_M = 1.95;

/** Metres, positive up relative to MLLW; null where there is no data. Fails if the tile can't be loaded. */
export type Depths = (at: { lng: number; lat: number }) => Promise<number | null>;

interface Tile {
  width: number;
  height: number;
  pixels: Uint8ClampedArray;
}

const KEPT = 4; // tiles, about 1 MB each: a boat stays on one for minutes

export function depthReader(dem: Pick<PMTiles, "getZxy">, { zoom, coarse_zoom }: { zoom: number; coarse_zoom?: number }, polygon?: LonLat[] | null, decode = decodeTile): Depths {
  const kept = new Map<string, Promise<Tile | null>>();
  const tile = (z: number, x: number, y: number) => {
    const key = `${z}/${x}/${y}`;
    const t = kept.get(key) ?? dem.getZxy(z, x, y).then((r) => (r ? decode(r.data) : null));
    kept.delete(key);
    kept.set(key, t); // the last used is the last to go
    if (kept.size > KEPT) kept.delete(kept.keys().next().value!);
    t.catch(() => kept.get(key) === t && kept.delete(key)); // the next one tries again
    return t;
  };
  return async ({ lng, lat }) => {
    // Tiles along the region's edge reach past it, with 0 m there.
    if (polygon && !inRing([lng, lat], polygon)) return null;
    for (const z of coarse_zoom === undefined ? [zoom] : [zoom, coarse_zoom]) {
      const n = 2 ** z;
      const x = ((lng + 180) / 360) * n;
      const y = ((1 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / Math.PI) / 2) * n;
      const [tx, ty] = [Math.floor(x), Math.floor(y)];
      const t = await tile(z, tx, ty);
      if (!t) continue;
      const px = Math.min(t.width - 1, Math.floor((x - tx) * t.width));
      const py = Math.min(t.height - 1, Math.floor((y - ty) * t.height));
      const [r, g, b] = t.pixels.subarray(4 * (py * t.width + px));
      return decodeTerrarium(r!, g!, b!);
    }
    return null;
  };
}

async function decodeTile(data: ArrayBuffer): Promise<Tile> {
  const bmp = await createImageBitmap(new Blob([data]));
  return { width: bmp.width, height: bmp.height, pixels: await readPixels(bmp) };
}
