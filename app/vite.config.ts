import { createHash } from "node:crypto";
import { createReadStream, readFileSync, statSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig, loadEnv, type Plugin } from "vite";
import { REGION } from "./src/lib/datasource.ts";

const repo = fileURLToPath(new URL("..", import.meta.url));
const outDir = resolve(repo, "pipeline/data/out");

/** Dev only: serve pipeline/data/out at /data/ with HTTP Range support (PMTiles needs it). */
function localData(): Plugin {
  return {
    name: "fishtopo-local-data",
    configureServer(server) {
      server.middlewares.use("/data", (req, res, next) => {
        const rel = decodeURIComponent((req.url ?? "/").split("?")[0] ?? "/");
        const file = resolve(outDir, "." + rel);
        if (!file.startsWith(outDir + "/")) return next();
        let size: number;
        try {
          size = statSync(file).size;
        } catch {
          return next();
        }
        res.setHeader("Accept-Ranges", "bytes");
        res.setHeader("Access-Control-Allow-Origin", "*");
        res.setHeader("Cache-Control", "no-store");
        if (file.endsWith(".json") || file.endsWith(".geojson")) res.setHeader("Content-Type", "application/json");
        const m = /bytes=(\d+)-(\d*)/.exec(req.headers.range ?? "");
        if (m) {
          const start = Number(m[1]);
          const end = m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
          res.statusCode = 206;
          res.setHeader("Content-Range", `bytes ${start}-${end}/${size}`);
          res.setHeader("Content-Length", String(end - start + 1));
          createReadStream(file, { start, end }).pipe(res);
        } else {
          res.setHeader("Content-Length", String(size));
          createReadStream(file).pipe(res);
        }
      });
    },
  };
}

/** Runs in the page itself, in case its code or stylesheet can't be loaded (ADR-104): during a deploy the page and
 * its files can be of two versions, and nothing in the missing file could say so. Reloads up to three times, then
 * leaves it to the user. Without sessionStorage nothing counts the tries, so none is made. */
function missingFiles() {
  const KEY = "fishtopo.reloads";
  let failed = false;
  addEventListener(
    "error",
    (ev) => {
      const el = ev.target as Partial<HTMLScriptElement & HTMLLinkElement> | null;
      if (failed || !(el?.src || el?.href || "").startsWith(`${location.origin}/assets/`)) return;
      failed = true;
      let tries = 3;
      try {
        tries = Number(sessionStorage.getItem(KEY));
        sessionStorage.setItem(KEY, String(tries + 1));
      } catch {
        tries = 3;
      }
      const again = tries < 3;
      const show = () => {
        const p = document.createElement("p");
        p.id = "missing-files";
        p.setAttribute("role", "alert");
        p.style.cssText = "position:fixed;inset:35% 24px auto;z-index:10;margin:0;text-align:center;font:17px system-ui;color:#222";
        p.textContent = again ? "Loading FishTopo again…" : "Couldn't load FishTopo. Check your connection. ";
        if (!again) {
          const b = document.createElement("button");
          b.textContent = "Try again";
          b.style.cssText = "font:inherit;display:block;margin:16px auto;min-height:48px;padding:0 20px";
          b.onclick = () => location.reload();
          p.append(b);
        }
        document.body.append(p);
      };
      if (document.body) show();
      else addEventListener("DOMContentLoaded", show);
      if (again) setTimeout(() => location.reload(), 2000 * (tries + 1));
    },
    true,
  );
  addEventListener("load", () => {
    try {
      if (!failed) sessionStorage.removeItem(KEY);
    } catch {
      // blocked
    }
  });
}

/** Production page: ask for the manifest with the page, not once the code runs (ADR-065).
 * The manifest is fetched by an inline script, with a query that differs on every load: Safari kept a
 * preloaded manifest in memory across reloads and new tabs, past its max-age, until it was quit.
 * The content policy in `_headers` lets that one inline script run, by its hash (ADR-071). */
function earlyHints(): Plugin {
  const data = loadEnv("production", import.meta.dirname).VITE_DATA_URL;
  const manifest = JSON.stringify(`${data}${REGION}/manifest.json`);
  const early = `(${missingFiles.toString()})();window.__fishtopoManifest=fetch(${manifest}+"?t="+Date.now()).catch(function(){return null})`;
  let headers = "";
  return {
    name: "fishtopo-early-hints",
    apply: "build",
    configResolved(c) {
      headers = resolve(c.root, c.build.outDir, "_headers");
    },
    closeBundle() {
      const hash = createHash("sha256").update(early).digest("base64");
      writeFileSync(headers, readFileSync(headers, "utf8").replace("'EARLY_SCRIPT_HASH'", `'sha256-${hash}'`));
    },
    transformIndexHtml() {
      return [{ tag: "script", children: early, injectTo: "head-prepend" as const }];
    },
  };
}

export default defineConfig({
  plugins: [localData(), earlyHints()],
  server: {
    fs: { allow: [repo] },
    proxy: { "/live/": { target: "ws://localhost:8787", ws: true } }, // `npm run live` (ADR-082)
  },
});
