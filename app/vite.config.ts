import { createReadStream, statSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig, loadEnv, type Plugin } from "vite";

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

/** Production page: ask for the manifest and the base map's style with the page, not once the code runs (ADR-065).
 * The manifest is fetched by an inline script, with a query that differs on every load: Safari kept a
 * preloaded manifest in memory across reloads and new tabs, past its max-age, until it was quit. */
function earlyHints(): Plugin {
  return {
    name: "fishtopo-early-hints",
    apply: "build",
    transformIndexHtml() {
      const data = loadEnv("production", import.meta.dirname).VITE_DATA_URL;
      const manifest = JSON.stringify(`${data}norcal/manifest.json`);
      const early =
        `if(!/[?&](region|data)=/.test(location.search))` +
        `window.__fishtopoManifest=fetch(${manifest}+"?t="+Date.now()).catch(function(){return null})`;
      return [
        { tag: "script", children: early, injectTo: "head-prepend" as const },
        { tag: "link", attrs: { rel: "preload", as: "fetch", crossorigin: true, href: "https://tiles.openfreemap.org/styles/positron" }, injectTo: "head-prepend" as const },
      ];
    },
  };
}

export default defineConfig({
  plugins: [localData(), earlyHints()],
  server: { fs: { allow: [repo] } },
});
