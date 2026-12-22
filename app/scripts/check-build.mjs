// Security checks of a finished production build (ADR-071), run by the deploy workflow:
//   npm run build && node scripts/check-build.mjs
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";

const dist = new URL("../dist/", import.meta.url);
const read = (f) => readFileSync(new URL(f, dist), "utf8");
const failed = [];
const check = (ok, what) => {
  console.log(`${ok ? "ok  " : "FAIL"} ${what}`);
  if (!ok) failed.push(what);
};

const js = readdirSync(new URL("assets/", dist)).filter((f) => /\.m?js$/.test(f)).map((f) => read(`assets/${f}`)).join("\n");
const reads = (param) => new RegExp(`\\.get\\(["'\`]${param}["'\`]\\)`).test(js);
check(reads("land"), "?land= is found (so the next two checks can see a parameter)");
for (const p of ["data", "region"]) check(!reads(p), `?${p}= isn't read`);

const csp = /Content-Security-Policy: (.*)/.exec(read("_headers"))?.[1] ?? "";
const inline = [...read("index.html").matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
check(inline.length === 1, "index.html has one inline script");
for (const s of inline) check(csp.includes(`'sha256-${createHash("sha256").update(s).digest("base64")}'`), "the policy allows it by its hash");
check(!/script-src[^;]*unsafe/.test(csp) && /script-src/.test(csp), "the policy allows no other inline scripts");
if (failed.length) process.exit(1);
