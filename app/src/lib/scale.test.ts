import { expect, test } from "vitest";
import { scaleBar } from "./scale";

test("nautical miles down to 0.25 nm, yards below", () => {
  expect(scaleBar(1852 * 7, 100).text).toBe("5 nm");
  expect(scaleBar(1852 * 0.35, 100).text).toBe("0.3 nm");
  expect(scaleBar(1852 * 0.25, 100).text).toBe("0.2 nm");
  expect(scaleBar(1852 * 0.2499, 100).text).toBe("500 yd");
  expect(scaleBar(0.9144 * 45, 100).text).toBe("30 yd");
});

test("the bar's width matches its label", () => {
  expect(scaleBar(1852 * 4, 100).px).toBeCloseTo(75); // 3 of 4 nm
  expect(scaleBar(0.9144 * 400, 100).px).toBeCloseTo(75); // 300 of 400 yd
});
