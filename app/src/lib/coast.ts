/** The coastline file, downloaded once for its two readers (ADR-087). */
import { retrying } from "./retry";

/** The whole file, asked for until it's here (ADR-081): without it no land tile shows. */
export function coastBlob(url: string, waits?: number[]): Promise<Blob> {
  return retrying(
    async () => {
      const r = await fetch(url);
      if (!r.ok) throw Object.assign(new Error(`coastline: HTTP ${r.status}`), { status: r.status });
      const blob = await r.blob();
      // Its readers would find a cut-off file again and again, so look here.
      if (!(await blob.slice(-8).text()).trimEnd().endsWith("}")) throw new SyntaxError("coastline: cut off");
      return blob;
    },
    { waits, forever: true },
  );
}

/** An address the map's worker and the land worker can both read it from without a second download: Safari
 * doesn't join two requests for one file. The file's own address if it can't be had, so they report why. */
export function coastUrl(url: string): Promise<string> {
  return coastBlob(url).then(
    (b) => URL.createObjectURL(b),
    () => url,
  );
}
