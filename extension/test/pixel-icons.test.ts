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

describe("egg icons (ADR-0055)", () => {
  it("draws well-formed, outlined egg grids of the same size", async () => {
    const { EGG_ICON, EGG_CRACKED_ICON } = await import("../src/pixel-icons");
    for (const icon of [EGG_ICON, EGG_CRACKED_ICON]) {
      expect(iconProblems(icon)).toEqual([]);
      for (const row of icon.rows) {
        const trimmed = row.replace(/\./g, "");
        expect(trimmed.startsWith("k")).toBe(true);
        expect(trimmed.endsWith("k")).toBe(true);
      }
    }
    expect(EGG_CRACKED_ICON.width).toBe(EGG_ICON.width);
    expect(EGG_CRACKED_ICON.height).toBe(EGG_ICON.height);
    expect(EGG_CRACKED_ICON.rows.join("")).toContain("y");
  });
});

describe("breeding preview (ADR-0056)", () => {
  it("the mystery egg palette is the pink-spotted bred egg", async () => {
    const { eggPalette } = await import("../src/eggs");
    expect(eggPalette("breed-mystery", true).m).toBe("#f08fa8");
  });
});

describe("blight icons (ADR-0057)", () => {
  it("draws well-formed outlined grids", async () => {
    const { BLIGHT_ICON, CLEANSED_ICON } = await import("../src/pixel-icons");
    for (const icon of [BLIGHT_ICON, CLEANSED_ICON]) {
      expect(iconProblems(icon)).toEqual([]);
      expect(icon.rows.join("")).toContain("k");
    }
    expect(BLIGHT_ICON.rows.join("")).toContain("u");
    expect(CLEANSED_ICON.rows.join("")).toContain("l");
  });

  it("clamps care pips to the care days", async () => {
    const { carePips } = await import("../src/pixel-icons");
    expect(carePips(3, 7)).toBe(3);
    expect(carePips(9, 7)).toBe(7);
    expect(carePips(-1, 7)).toBe(0);
    expect(carePips(2.9, 7)).toBe(2);
    expect(carePips(2, 0)).toBe(0);
  });
});
