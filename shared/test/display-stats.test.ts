import { describe, expect, it } from "vitest";
import { geneGrade } from "../src/creature-stats";
import { displayStatsFor, displayStatsLine } from "../src/display-stats";
import { STAT7_KEYS, STAT7_NAMES } from "../src/species-stats-rules";

// One displayed stat set for a creature (issue #210): the hatch card and the
// Hub must read the same seven battle-v2 numbers for the same creature.

const HATCHED = {
  speciesId: "glowmoth",
  genes: "8888888",
  temperament: "steady",
  xp: 2,
  tp: { vigor: 1, stamina: 0, bite: 2, guard: 0, spark: 0, ward: 0, wits: 0 },
  tpUnspent: 0,
};

describe("display stats (issue #210)", () => {
  it("lists the seven battle-v2 stats in bar order with their grades", () => {
    const display = displayStatsFor(HATCHED);
    expect(display).not.toBeNull();
    expect(display?.rows.map((r) => r.key)).toEqual([...STAT7_KEYS]);
    expect(display?.rows.map((r) => r.name)).toEqual(STAT7_KEYS.map((k) => STAT7_NAMES[k]));
    for (const row of display?.rows ?? []) {
      expect(row.value).toBeGreaterThan(0);
      expect(row.grade).toBe(geneGrade(8).letter);
      expect(row.gradeName).toBe(geneGrade(8).name);
    }
  });

  it("carries the bar fill, training points and temperament lean the card draws", () => {
    const display = displayStatsFor({ ...HATCHED, temperament: "fierce", tpUnspent: 2 });
    const byKey = Object.fromEntries((display?.rows ?? []).map((r) => [r.key, r]));
    for (const row of display?.rows ?? []) {
      expect(row.pct).toBeGreaterThanOrEqual(4);
      expect(row.pct).toBeLessThanOrEqual(100);
      expect(row.mood).toBe(row.key === "bite" ? 1 : row.key === "spark" ? -1 : 0);
    }
    expect(byKey.vigor?.tp).toBe(1);
    expect(byKey.bite?.tp).toBe(2);
    expect(display?.tpUnspent).toBe(2);
    expect(display?.temperament).toBe("Fierce");
    expect(display?.temperamentNote).toBe("+Bite −Spark");
    expect(display?.level).toBe(1);
  });

  it("reads a legacy four-stat creature too, without dropping to nothing", () => {
    const legacy = { speciesId: "bognewt", stats: { vigor: 4, bite: 5, guard: 6, wits: 6 } };
    const display = displayStatsFor(legacy as Parameters<typeof displayStatsFor>[0]);
    expect(display?.rows).toHaveLength(7);
    expect(display?.rows.every((r) => r.value > 0)).toBe(true);
  });

  it("prints a plain-words line in the same order", () => {
    const display = displayStatsFor(HATCHED);
    expect(display?.line).toBe(displayStatsLine(display?.rows ?? []));
    const names = (display?.rows ?? []).map((r) => `${r.name} ${r.value}`);
    expect(display?.line).toBe(names.join(" · "));
    expect(display?.line.split(" · ")).toHaveLength(7);
  });

  it("an unknown species has no display rows", () => {
    expect(displayStatsFor({ ...HATCHED, speciesId: "not-a-species" })).toBeNull();
  });
});
