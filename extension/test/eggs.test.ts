import { describe, expect, it } from "vitest";
import type { Egg } from "../src/api";
import { canHatchEgg, eggHatchText, eggLine, eggRemainingMs, eggRows } from "../src/eggs";

const NOW = Date.parse("2027-01-03T12:00:00.000Z");
const HOUR = 3_600_000;

const egg = (overrides: Partial<Egg> = {}): Egg => ({
  id: "egg-1",
  speciesId: "bognewt",
  hatchAt: new Date(NOW + 5 * HOUR).toISOString(),
  bred: false,
  ...overrides,
});

describe("egg view helpers (ADR-0102)", () => {
  it("measures the time left and clamps a ready or unreadable egg to zero", () => {
    expect(eggRemainingMs(egg(), NOW)).toBe(5 * HOUR);
    expect(eggRemainingMs(egg({ hatchAt: new Date(NOW - HOUR).toISOString() }), NOW)).toBe(0);
    expect(eggRemainingMs(egg({ hatchAt: "not-a-date" }), NOW)).toBe(0);
  });

  it("only allows hatching when the egg is ready", () => {
    expect(canHatchEgg(egg(), NOW)).toBe(false);
    expect(canHatchEgg(egg({ hatchAt: new Date(NOW).toISOString() }), NOW)).toBe(true);
    expect(canHatchEgg(egg({ hatchAt: new Date(NOW - HOUR).toISOString() }), NOW)).toBe(true);
  });

  it("says how long until it hatches, in hours or minutes, or that it is ready", () => {
    expect(eggHatchText(egg(), NOW)).toBe("Hatches in 5 h");
    expect(eggHatchText(egg({ hatchAt: new Date(NOW + 4 * HOUR + 1).toISOString() }), NOW)).toBe(
      "Hatches in 5 h",
    );
    expect(eggHatchText(egg({ hatchAt: new Date(NOW + 40 * 60_000).toISOString() }), NOW)).toBe(
      "Hatches in 40 min",
    );
    expect(eggHatchText(egg({ hatchAt: new Date(NOW).toISOString() }), NOW)).toBe("Ready to hatch");
  });

  it("names the species and marks a bred egg", () => {
    expect(eggLine(egg(), NOW)).toBe("Bognewt egg · Hatches in 5 h");
    expect(eggLine(egg({ bred: true }), NOW)).toBe("Bred Bognewt egg · Hatches in 5 h");
  });

  it("builds rows with a Hatch button only once the egg is ready", () => {
    const rows = eggRows(
      [
        egg(),
        egg({ id: "egg-2", hatchAt: new Date(NOW - HOUR).toISOString(), speciesId: "glowmoth" }),
      ],
      NOW,
    );
    expect(rows).toEqual([
      {
        id: "egg-1",
        speciesId: "bognewt",
        bred: false,
        text: "Bognewt egg · Hatches in 5 h",
        canHatch: false,
      },
      {
        id: "egg-2",
        speciesId: "glowmoth",
        bred: false,
        text: "Glowmoth egg · Ready to hatch",
        canHatch: true,
      },
    ]);
  });
});

describe("eggPalette (ADR-0055)", () => {
  it("is deterministic per species and gives bred eggs pink spots", async () => {
    const { eggPalette } = await import("../src/eggs");
    expect(eggPalette("bognewt", false)).toEqual(eggPalette("bognewt", false));
    expect(eggPalette("bognewt", true).m).toBe("#f08fa8");
    expect(eggPalette("bognewt", false).m).not.toBe("#f08fa8");
  });
});
