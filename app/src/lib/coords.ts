/** Coordinates for display (ADR-047): degrees and decimal minutes, as on charts and marine GPS units.
 * One place to change when a format option comes. */

/** "37° 29.628′ N" / "122° 29.088′ W": minutes to 3 decimals (~2 m). */
export function formatDdm(value: number, axis: "lat" | "lon"): string {
  const hemi = axis === "lat" ? (value < 0 ? "S" : "N") : value < 0 ? "W" : "E";
  // round on whole thousandths of a minute first, so 59.9996′ carries into the degrees
  const total = Math.round(Math.abs(value) * 60_000);
  const deg = Math.floor(total / 60_000);
  const min = (total - deg * 60_000) / 1000;
  return `${deg}° ${min.toFixed(3).padStart(6, "0")}′ ${hemi}`;
}

/** "37° 29.628′ N, 122° 29.088′ W" */
export function formatLatLon(lat: number, lon: number): string {
  return `${formatDdm(lat, "lat")}, ${formatDdm(lon, "lon")}`;
}
