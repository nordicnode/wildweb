import { FIRST_DEN_BONUS, firstDenBonusLine } from "@wildweb/shared";
import { describe, expect, it } from "vitest";

describe("first-den bonus (ADR-0315)", () => {
  it("says the first den paid in plain words with the biome material", () => {
    const line = firstDenBonusLine(
      { shells: FIRST_DEN_BONUS.shells, material: "vine", materialCount: FIRST_DEN_BONUS.material },
      "jungle",
    );
    expect(line).toBe(
      "First den claimed in the Jungle! You earned 40 Shells and 3 Jungle Vine for holding it.",
    );
    expect(line).not.toMatch(/https?:\/\/|wilds:/);
  });

  it("handles a bonus with no material, and keeps the numbers small", () => {
    expect(firstDenBonusLine({ shells: 40, material: null, materialCount: 0 }, "swamp")).toContain(
      "40 Shells",
    );
    expect(FIRST_DEN_BONUS.shells).toBeLessThanOrEqual(50);
    expect(FIRST_DEN_BONUS.material).toBeLessThanOrEqual(5);
  });
});
