import { describe, expect, it } from "vitest";
import { denUpgradeRows } from "../src/den-upgrades";

describe("den upgrade rows (ADR-0577)", () => {
  it("lists levels 1-3 with strength and plain-words costs", () => {
    const rows = denUpgradeRows({});
    expect(rows.map((row) => [row.level, row.strength])).toEqual([
      [1, 4],
      [2, 7],
      [3, 10],
    ]);
    expect(rows[0]?.name).toBe("Ward Stone");
    expect(rows[0]?.costText).toContain("Slate");
    expect(rows.every((row) => !row.canCraft)).toBe(true);
    expect(rows[0]?.missingText).toContain("more");
  });

  it("marks a level craftable when the bag can pay", () => {
    const rows = denUpgradeRows({ slate: 8, brass: 3, crystal: 2, amber: 1 });
    expect(rows.map((row) => row.canCraft)).toEqual([true, true, true]);
    expect(rows[2]?.missingText).toBeNull();
  });
});
