import { describe, expect, it } from "vitest";
import { matchupLineWithAlso } from "../src/matchup-line";

describe("matchupLineWithAlso", () => {
  it("appends also-good types as ', or X'", () => {
    expect(matchupLineWithAlso("Their guard is Ember. Bring Tide.", ["Verdant", "Gale"])).toBe(
      "Their guard is Ember. Bring Tide, or Verdant or Gale.",
    );
  });

  it("leaves the line alone with no also-good types", () => {
    expect(matchupLineWithAlso("Their guard is Ember.", [])).toBe("Their guard is Ember.");
  });
});
