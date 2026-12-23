/** The manifest's attribution, one string of "Subject: source." sentences, as separate credits.
 * "Not for navigation" is left out: the app says it itself. */
export function splitCredits(attribution: string): string[] {
  return attribution
    .replace(/\s*Not for navigation\.?\s*$/i, "")
    .split(/\.\s+(?=[A-Z][^.:]*: )/)
    .map((s) => s.trim().replace(/\.$/, ""))
    .filter(Boolean);
}
