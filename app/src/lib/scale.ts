/** Scale bar: nautical miles, or yards once the bar would span less than 0.25 nm. */
const M_PER_NM = 1852;
const M_PER_YD = 0.9144;
const YARDS_BELOW_NM = 0.25;

/** Largest 1, 2, 3 or 5 × 10ⁿ that is ≤ d. */
function roundDown(d: number): number {
  const pow = 10 ** Math.floor(Math.log10(d));
  const lead = [5, 3, 2, 1].find((k) => k * pow <= d) ?? 1;
  return pow < 1 ? lead / Math.round(1 / pow) : lead * pow; // 3 / 10, not 3 × 0.1 = 0.30000000000000004
}

/** The bar for a map where `maxPx` pixels span `maxM` metres: its label and width in pixels. */
export function scaleBar(maxM: number, maxPx: number): { text: string; px: number } {
  const yards = maxM < YARDS_BELOW_NM * M_PER_NM;
  const unitM = yards ? M_PER_YD : M_PER_NM;
  const d = roundDown(maxM / unitM);
  return { text: `${d} ${yards ? "yd" : "nm"}`, px: (maxPx * d * unitM) / maxM };
}
