import assert from "node:assert/strict";
import test from "node:test";
import { summary } from "./summary.js";

const line = (o) => JSON.stringify(o);
const fix = (t, locked) => line({ k: "fix", t, at: t + 100, accuracy: 4, locked });
const js = (t, at) => line({ k: "js", t, js: at, at });

test("positions that came while locked, and those the page heard of only later", () => {
  const s = summary(
    [
      line({ k: "event", at: 0, name: "start", battery: 0.9 }),
      fix(1000, false), js(1000, 1110),
      fix(2000, true), fix(9000, true), js(2000, 20000), // the page never answered the one at 9000
      line({ k: "event", at: 21000, name: "stop", battery: 0.8 }),
      '{"k":"fix","t":22', // cut off
    ].join("\n"),
  );
  assert.deepEqual(s.open, { fixes: 1, heard: 1, longestGap: 0, slowest: 10, accuracy: 4 });
  assert.deepEqual(s.locked, { fixes: 2, heard: 1, longestGap: 7000, slowest: 17900, accuracy: 4 });
  assert.equal(s.duration, 21000);
  assert.deepEqual(s.battery, [0.9, 0.8]);
});

test("an empty log", () => assert.equal(summary("").locked.fixes, 0));
