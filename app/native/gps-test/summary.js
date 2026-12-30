/** What the log of a test says (one JSON object a line, written by GpsTestPlugin.swift). */
export function summary(log) {
  const lines = [];
  for (const l of log.split("\n")) {
    try {
      if (l) lines.push(JSON.parse(l));
    } catch {
      // the last line, cut off when the app was ended
    }
  }
  const fixes = lines.filter((l) => l.k === "fix");
  const events = lines.filter((l) => l.k === "event");
  const gaps = new Map(fixes.map((f, i) => [f, i ? f.t - fixes[i - 1].t : 0]));
  const answers = new Map(lines.filter((l) => l.k === "js").map((l) => [l.t, l]));
  const part = (of) => {
    let longestGap = 0;
    let slowest = 0;
    let heard = 0;
    for (const f of of) {
      longestGap = Math.max(longestGap, gaps.get(f));
      const a = answers.get(f.t);
      if (!a) continue;
      heard++;
      slowest = Math.max(slowest, a.js - f.at);
    }
    const accuracy = of.map((f) => f.accuracy).sort((a, b) => a - b);
    return { fixes: of.length, heard, longestGap, slowest, accuracy: accuracy[accuracy.length >> 1] ?? null };
  };
  const battery = events.filter((e) => e.battery >= 0).map((e) => e.battery);
  return {
    duration: lines.length ? (lines.at(-1).at ?? 0) - lines[0].at : 0,
    open: part(fixes.filter((f) => !f.locked)),
    locked: part(fixes.filter((f) => f.locked)),
    battery: battery.length ? [battery[0], battery.at(-1)] : null,
    events: events.filter((e) => e.name !== "battery"),
  };
}
