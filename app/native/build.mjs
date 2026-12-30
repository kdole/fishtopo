/** What goes in the app: the web app's production build (`npm run build` in app/) and the GPS test page. */
import { cpSync, existsSync, rmSync } from "node:fs";

const here = (p) => new URL(p, import.meta.url);
if (!existsSync(here("../dist/index.html"))) throw new Error("run `npm run build` in app/ first");
rmSync(here("www"), { recursive: true, force: true });
cpSync(here("../dist"), here("www"), { recursive: true, filter: (f) => !f.endsWith("/_headers") });
for (const f of ["gps-test.html", "gps-test.js", "summary.js"]) cpSync(here(`gps-test/${f}`), here(`www/${f}`));
