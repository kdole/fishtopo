import { expect, it } from "vitest";
import { addressKey, fullAllowance, memberId, spend } from "../../worker/limits";
import { newMember } from "./live";

it("the app and the relay make the same name from a token", async () => {
  const { token, id } = await newMember();
  expect(token).toMatch(/^[0-9a-f]{32}$/);
  expect(id).toMatch(/^[0-9a-f]{16}$/);
  expect(await memberId(token)).toBe(id);
  expect(token).not.toContain(id);
});

it("counts IPv6 addresses by their /64", () => {
  expect(addressKey("203.0.113.7")).toBe("203.0.113.7");
  expect(addressKey("2001:db8:1:2:3:4:5:6")).toBe("2001:db8:1:2::/64");
  expect(addressKey("2001:db8:1:2::9")).toBe("2001:db8:1:2::/64");
  expect(addressKey("2001:db8::9")).toBe("2001:db8:0:0::/64");
  expect(addressKey("2001:0db8::9")).toBe(addressKey("2001:db8:0:0:1::"));
});

it("lets the app's pace through, and no lasting flood", () => {
  let a = fullAllowance(0);
  for (let t = 0; t < 3_600_000; t += 4500) a = spend(a, t)!;
  expect(a).toBeTruthy();
  let sent = 0;
  let b: typeof a | null = fullAllowance(0);
  for (let t = 0; b; t += 34) if ((b = spend(b, t))) sent++; // the pace that got past the first limit
  expect(sent).toBeLessThan(12);
});
