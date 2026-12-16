import { describe, expect, it } from "vitest";
import { mapZoomForTiles, reliefTileSize } from "./zoom";

describe("zoom helpers", () => {
  it("loads relief one zoom earlier on dense screens", () => {
    expect(reliefTileSize(1)).toBe(256);
    expect(reliefTileSize(2)).toBe(128);
    expect(reliefTileSize(3)).toBe(128);
  });
  it("gives the map zoom where MapLibre switches to a tile zoom", () => {
    expect(mapZoomForTiles(17, 512)).toBe(16.5);
    expect(mapZoomForTiles(17, 256)).toBe(15.5);
    expect(mapZoomForTiles(17, 128)).toBe(14.5);
    // MapLibre's own choice (coveringZoomLevel): round(map zoom + log2(512 / tileSize))
    for (const size of [128, 256]) {
      const tileZ = (zoom: number) => Math.round(zoom + Math.log2(512 / size));
      expect(tileZ(mapZoomForTiles(17, size))).toBe(17);
      expect(tileZ(mapZoomForTiles(17, size) - 0.01)).toBe(16);
    }
  });
});
