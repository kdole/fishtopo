/**
 * MapLibre map zooms count 512 px tiles, and it picks raster tiles by CSS pixels, ignoring the screen's
 * pixel density. These helpers translate between map zoom and our tiles' zoom (ADR-033).
 */

/** Raster source `tileSize` for our 256 px tiles: 128 on 2×+ screens, so tiles load one zoom earlier. */
export function reliefTileSize(devicePixelRatio: number): number {
  return devicePixelRatio >= 2 ? 128 : 256;
}

/** Map zoom from which MapLibre draws a raster source's tiles of zoom `z` (it rounds to the nearest). */
export function mapZoomForTiles(z: number, tileSize: number): number {
  return Math.max(0, z - Math.log2(512 / tileSize) - 0.5);
}
