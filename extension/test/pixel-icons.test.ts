import { describe, expect, it } from "vitest";
import { barSegments, iconProblems, SHELL_ICON, TICK_ICON } from "../src/pixel-icons";

describe("pixel icons (ADR-0054)", () => {
  it("draws well-formed grids with an outline and some body", () => {
    for (const icon of [SHELL_ICON, TICK_ICON]) {
      expect(iconProblems(icon)).toEqual([]);
      const cells = icon.rows.join("");
      expect(cells).toContain("k");
    }
    expect(SHELL_ICON.rows.join("")).toContain("b");
  });

  it("the shell is left-right outlined on every row it touches", () => {
    for (const row of SHELL_ICON.rows) {
      const trimmed = row.replace(/\./g, "");
      expect(trimmed.startsWith("k")).toBe(true);
      expect(trimmed.endsWith("k")).toBe(true);
    }
  });

  it("lights segments in proportion, a started quest at least one, only done is full", () => {
    expect(barSegments(0, 5)).toBe(0);
    expect(barSegments(1, 100)).toBe(1);
    expect(barSegments(2, 5)).toBe(4);
    expect(barSegments(4, 5)).toBe(8);
    expect(barSegments(5, 5)).toBe(10);
    expect(barSegments(9, 5)).toBe(10);
    expect(barSegments(99, 100)).toBe(9);
    expect(barSegments(1, 0)).toBe(0);
  });
});
