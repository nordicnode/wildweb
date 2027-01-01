import { describe, expect, it } from "vitest";
import { trophyLine } from "../src/hub/den-card";

describe("den trophy line (ADR-0155)", () => {
  it("names how many times a den has changed hands after a flip", () => {
    expect(trophyLine(1)).toBe("Trophy: this den has changed hands 1 time.");
    expect(trophyLine(3)).toBe("Trophy: this den has changed hands 3 times.");
  });

  it("shows nothing before the first flip or on an older server", () => {
    expect(trophyLine(0)).toBeNull();
    expect(trophyLine(null)).toBeNull();
    expect(trophyLine(undefined)).toBeNull();
    expect(trophyLine(Number.NaN)).toBeNull();
  });
});
