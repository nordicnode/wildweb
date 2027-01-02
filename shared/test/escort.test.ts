import { describe, expect, it } from "vitest";
import {
  aggregateEscortStrength,
  ESCORT,
  escortCapForLevel,
  escortSafetyBonus,
  escortUnits,
  isEscortLegId,
} from "../src/escort";

describe("escort rules (trade S4, ADR-0582)", () => {
  it("posts for 4 hours on one of 39 legs", () => {
    expect(ESCORT.postMs).toBe(4 * 60 * 60 * 1000);
    expect(isEscortLegId(0)).toBe(true);
    expect(isEscortLegId(38)).toBe(true);
    expect(isEscortLegId(39)).toBe(false);
    expect(isEscortLegId(-1)).toBe(false);
    expect(isEscortLegId(1.5)).toBe(false);
    expect(isEscortLegId("3")).toBe(false);
  });

  it("strength units are 1 + tier(level), 1-4", () => {
    expect(escortUnits(1)).toBe(1);
    expect(escortUnits(9)).toBe(1);
    expect(escortUnits(10)).toBe(2);
    expect(escortUnits(20)).toBe(3);
    expect(escortUnits(35)).toBe(4);
    expect(escortUnits(50)).toBe(4);
  });

  it("one escort per player, two from level 10", () => {
    expect(escortCapForLevel(1)).toBe(1);
    expect(escortCapForLevel(9)).toBe(1);
    expect(escortCapForLevel(10)).toBe(2);
  });

  it("aggregates per leg with the warden x1.25, safety bonus capped at 96", () => {
    const totals = aggregateEscortStrength([
      { legId: 3, units: 2, warden: false },
      { legId: 3, units: 4, warden: true },
      { legId: 7, units: 1, warden: false },
      { legId: 99, units: 4, warden: false },
    ]);
    expect(totals.get(3)).toBe(7);
    expect(totals.get(7)).toBe(1);
    expect(totals.has(99)).toBe(false);
    expect(escortSafetyBonus(0)).toBe(0);
    expect(escortSafetyBonus(7)).toBe(56);
    expect(escortSafetyBonus(100)).toBe(96);
  });
});

import { escortKoRoll, marauderBand, ROAD_CLEAR, roadChronicleLine } from "../src/escort";

describe("clear the road rules (trade S5, ADR-0582)", () => {
  it("the band is identical within the hour and differs the next", () => {
    const a = marauderBand({ hour: 1000, legId: 3 });
    const b = marauderBand({ hour: 1000, legId: 3 });
    const next = marauderBand({ hour: 1001, legId: 3 });
    expect(a).toEqual(b);
    expect(a).toHaveLength(ROAD_CLEAR.bandSize);
    expect(a.every((m) => m.blighted && m.level >= 18 && m.level <= 22)).toBe(true);
    expect(next).not.toEqual(a);
    expect(marauderBand({ hour: 1000, legId: 39 })).toEqual([]);
    expect(ROAD_CLEAR).toMatchObject({ energyCost: 2, dailyCap: 3, blightshards: 1 });
  });

  it("beset KO risk is 15%/hour, never when cleared or not beset", () => {
    let kos = 0;
    for (let i = 0; i < 2000; i++) {
      if (
        escortKoRoll({
          hour: 1000,
          legId: 3,
          creatureId: `creature-${i}`,
          beset: true,
          clearedThisHour: false,
        })
      ) {
        kos++;
      }
    }
    expect(kos).toBeGreaterThan(200);
    expect(kos).toBeLessThan(400);
    const base = { hour: 1000, legId: 3, creatureId: "creature-1" };
    expect(escortKoRoll({ ...base, beset: false, clearedThisHour: false })).toBe(false);
    expect(escortKoRoll({ ...base, beset: true, clearedThisHour: true })).toBe(false);
    // Same inputs replay the same roll.
    expect(escortKoRoll({ ...base, beset: true, clearedThisHour: false })).toBe(
      escortKoRoll({ ...base, beset: true, clearedThisHour: false }),
    );
  });

  it("chronicle lines are plain words", () => {
    expect(roadChronicleLine("beset", "the Pearl Way")).toContain("Marauders");
    expect(roadChronicleLine("cleared", "the Pearl Way")).toContain("clear again");
  });
});
