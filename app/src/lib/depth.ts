/** Depth helpers shared by the map and its tests. Depths: metres, positive up relative to MLLW. */

export const FT_PER_M = 1 / 0.3048;

export interface Band {
  /** Upper (deeper) edge of the band, feet below MLLW. */
  toFt: number;
  rgb: [number, number, number];
}

/** Parse styles/ramps/depth-ft.txt (same file the pipeline renders with, ADR-012). */
export function parseRamp(text: string): Band[] {
  const bands: Band[] = [];
  for (const raw of text.split("\n")) {
    const line = raw.split("#")[0]?.trim();
    if (!line) continue;
    const [d, r, g, b] = line.split(/\s+/).map(Number);
    if ([d, r, g, b].some((v) => v === undefined || Number.isNaN(v))) throw new Error(`bad ramp line: ${raw}`);
    bands.push({ toFt: d!, rgb: [r!, g!, b!] });
  }
  return bands;
}

/** Terrarium-encoded pixel → elevation in metres. */
export function decodeTerrarium(r: number, g: number, b: number): number {
  return r * 256 + g + b / 256 - 32768;
}

/** "42 ft" below MLLW; "dries 1.2 ft" above. */
export function formatDepth(elevM: number): string {
  const ft = Math.round(-elevM * FT_PER_M * 10) / 10; // 0.1 ft, so 9.9999… shows as 10
  if (ft < 0) return `dries ${(-ft).toFixed(1)} ft`;
  return ft < 10 ? `${ft.toFixed(1)} ft` : `${Math.round(ft)} ft`;
}

/** MapLibre color-relief expression with the same stepped bands (elevation in metres, negative = depth).
 * color-relief only takes `interpolate`, so each band edge gets two stops 1 mm apart. */
export function colorReliefExpression(bands: Band[]): unknown[] {
  const rgb = (b: Band) => `rgb(${b.rgb.join(",")})`;
  const sorted = [...bands].sort((a, b) => b.toFt - a.toFt); // deepest first
  const expr: unknown[] = ["interpolate", ["linear"], ["elevation"], -12000, rgb(sorted[0]!)];
  for (let i = 1; i < sorted.length; i++) {
    // Band i covers depths down to sorted[i].toFt; deeper than that is the previous (deeper) band.
    const edge = -sorted[i]!.toFt / FT_PER_M;
    expr.push(edge - 0.001, rgb(sorted[i - 1]!), edge, rgb(sorted[i]!));
  }
  expr.push(9000, rgb(sorted[sorted.length - 1]!));
  return expr;
}
