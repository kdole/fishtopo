// Serves the production build with the response headers of dist/_headers, as Cloudflare does (ADR-071):
//   npm run build && node scripts/serve-dist.mjs [port]     (5173 or 5174: the ports R2's CORS policy allows)
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { extname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const dist = fileURLToPath(new URL("../dist", import.meta.url));
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".json": "application/json", ".png": "image/png", ".jpg": "image/jpeg", ".svg": "image/svg+xml", ".ico": "image/x-icon" };

function headerRules() {
  const rules = [];
  for (const line of readFileSync(`${dist}/_headers`, "utf8").split("\n")) {
    if (!line.trim() || line.startsWith("#")) continue;
    if (!/^\s/.test(line)) rules.push({ path: line.trim(), headers: [] });
    else rules.at(-1).headers.push(line.trim().split(/:\s*(.*)/s).slice(0, 2));
  }
  return rules;
}

export function serve(port = 5174) {
  const rules = headerRules();
  const server = createServer((req, res) => {
    const path = decodeURIComponent(new URL(req.url, "http://localhost").pathname);
    const file = resolve(dist, "." + (path === "/" ? "/index.html" : path));
    for (const r of rules)
      if (r.path === path || (r.path.endsWith("*") && path.startsWith(r.path.slice(0, -1)))) for (const [k, v] of r.headers) res.setHeader(k, v);
    try {
      if (!file.startsWith(dist + "/")) throw new Error("outside dist");
      const body = readFileSync(file);
      res.setHeader("Content-Type", TYPES[extname(file)] ?? "application/octet-stream");
      res.end(body);
    } catch {
      res.statusCode = 404;
      res.end();
    }
  });
  return new Promise((ok, fail) => server.once("error", fail).listen(port, "127.0.0.1", () => ok(server)));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const port = Number(process.argv[2] ?? 5174);
  await serve(port);
  console.log(`http://localhost:${port}/`);
}
