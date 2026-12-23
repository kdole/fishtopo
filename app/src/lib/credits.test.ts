import { expect, test } from "vitest";
import { splitCredits } from "./credits";

test("one credit per subject, abbreviations and addresses kept whole", () => {
  expect(
    splitCredits(
      "MPAs: California Department of Fish and Wildlife (CC BY 4.0). Hazards and aids: NOAA ENC data (charts.noaa.gov), not an official ENC. SF Bay: U.S. Geological Survey (Fregoso, Jaffe and Foxgrover 2021). Bathymetry: NOAA BlueTopo. Not for navigation.",
    ),
  ).toEqual([
    "MPAs: California Department of Fish and Wildlife (CC BY 4.0)",
    "Hazards and aids: NOAA ENC data (charts.noaa.gov), not an official ENC",
    "SF Bay: U.S. Geological Survey (Fregoso, Jaffe and Foxgrover 2021)",
    "Bathymetry: NOAA BlueTopo",
  ]);
  expect(splitCredits("Not for navigation.")).toEqual([]);
});
