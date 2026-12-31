/** Grids of satellite values (ADR-108), from TunaTemp: int16 little-endian, row 0 = north, columns even in
 * longitude, rows even in Web Mercator y, so a grid lies on the map as a plain image. */

export interface GridHeader {
  width: number;
  height: number;
  dtype: string;
  byte_order: string;
  bbox: [number, number, number, number]; // W, S, E, N
  nodata: number;
  scale: number;
  offset: number;
  transform: "log10" | null;
  layer: string;
  /** For a grid of codes: what each stands for. */
  codes?: Record<string, string>;
}

export interface ValueGrid {
  header: GridHeader;
  values: Float32Array; // NaN: no data
}

const mercY = (lat: number) => Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360));

export function decodeGrid(header: GridHeader, raw: ArrayBuffer): ValueGrid {
  if (header.dtype !== "int16" || header.byte_order !== "little") throw new Error(`grid encoding ${header.dtype}/${header.byte_order}`);
  const n = header.width * header.height;
  if (raw.byteLength !== n * 2) throw new Error(`grid ${header.layer}: ${raw.byteLength} bytes, expected ${n * 2}`);
  const view = new DataView(raw);
  const values = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const r = view.getInt16(2 * i, true);
    const v = r * header.scale + header.offset;
    values[i] = r === header.nodata ? NaN : header.transform === "log10" ? 10 ** v : v;
  }
  return { header, values };
}

/** The value of the cell a position lies in; NaN without data or outside the grid. */
export function valueAt({ header: h, values }: ValueGrid, lon: number, lat: number): number {
  const [w, s, e, n] = h.bbox;
  if (!(lon >= w && lon < e && lat > s && lat <= n)) return NaN;
  const col = Math.min(h.width - 1, Math.floor(((lon - w) / (e - w)) * h.width));
  const row = Math.min(h.height - 1, Math.floor(((mercY(n) - mercY(lat)) / (mercY(n) - mercY(s))) * h.height));
  return values[row * h.width + col]!;
}
