import { expect, it } from "vitest";
import { over } from "./over";

const safari = (v: number, device = "iPhone; CPU iPhone OS 18_7 like Mac OS X") => `Mozilla/5.0 (${device}) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/${v}.0 Mobile/15E148 Safari/604.1`;
const phone = { ua: safari(27), installed: false, screen: { width: 402, height: 874 }, visible: { width: 402, height: 714 } };

it("reaches behind the bars of Safari on an iPhone held upright", () => {
  const o = over(phone); // the clock's 62 px and the address bar's 98
  expect(o.top).toBeGreaterThanOrEqual(62);
  expect(o.bottom).toBeGreaterThanOrEqual(98);
  expect(over({ ...phone, screen: { width: 375, height: 667 }, visible: { width: 375, height: 548 } })).toEqual({ top: 20, bottom: 99 });
});

it("leaves everything else as it is", () => {
  const none = { top: 0, bottom: 0 };
  expect(over({ ...phone, installed: true })).toEqual(none);
  expect(over({ ...phone, visible: { width: 874, height: 330 } })).toEqual(none);
  expect(over({ ...phone, visible: phone.screen })).toEqual(none);
  expect(over({ ...phone, ua: safari(18) })).toEqual(none);
  expect(over({ ...phone, ua: safari(27, "iPad; CPU OS 18_7 like Mac OS X") })).toEqual(none);
  expect(over({ ...phone, ua: phone.ua.replace("Version/27.0", "CriOS/150.0.0.0") })).toEqual(none);
  expect(over({ ...phone, ua: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.0 Safari/605.1.15" })).toEqual(none);
});
