import { describe, expect, it } from "vitest";
import {
  BATTLE_CONTENT_VERSION,
  type BattleInputV2,
  type CombatantV2,
  catchChanceFactor,
  controllerOf,
  controlWeekStart,
  defaultLoadout,
  EMPTY_CONTROL_STATE,
  energyCapFor,
  hasHomeAdvantage,
  isUnderdog,
  parseBiomeControlState,
  simulateBattleV2,
  underdogRenown,
} from "../src/index";

// Weekly biome control (ADR-0160): shared helpers and the home advantage hook.

const STATE = parseBiomeControlState({
  weekStart: "2026-12-28",
  tallied: false,
  total: 100,
  biomes: [{ biome: "jungle", tribe: "mossborn", score: 30, shareBp: 6000 }],
  tribes: [
    { tribe: "mossborn", score: 60, shareBp: 6000, underdog: false },
    { tribe: "emberclaw", score: 20, shareBp: 2000, underdog: true },
  ],
});

describe("biome control helpers", () => {
  it("parses the Worker answer and drops unknown biomes and tribes", () => {
    expect(STATE).not.toBeNull();
    const parsed = parseBiomeControlState({
      weekStart: "2026-12-28",
      tallied: true,
      total: 10,
      biomes: [
        { biome: "jungle", tribe: "mossborn", score: 10, shareBp: 10000 },
        { biome: "atlantis", tribe: "mossborn", score: 1, shareBp: 100 },
        { biome: "swamp", tribe: "nope", score: 1, shareBp: 100 },
      ],
      tribes: [
        { tribe: "mossborn", score: 10, shareBp: 10000, underdog: false },
        { tribe: "nope", score: 1, shareBp: 100, underdog: false },
      ],
    });
    expect(parsed?.biomes).toHaveLength(1);
    expect(parsed?.tribes).toHaveLength(1);
    expect(parseBiomeControlState({ nope: true })).toBeNull();
  });

  it("gives the controlling tribe the catch bonus and home advantage in that biome", () => {
    expect(controllerOf(STATE, "jungle")).toBe("mossborn");
    expect(controllerOf(STATE, "swamp")).toBeNull();
    expect(catchChanceFactor(STATE, "mossborn", "jungle")).toBeCloseTo(1.1);
    expect(catchChanceFactor(STATE, "mossborn", "swamp")).toBe(1);
    expect(catchChanceFactor(STATE, "tidewalkers", "jungle")).toBe(1);
    expect(catchChanceFactor(STATE, null, "jungle")).toBe(1);
    expect(hasHomeAdvantage(STATE, "mossborn", "jungle")).toBe(true);
    expect(hasHomeAdvantage(STATE, "emberclaw", "jungle")).toBe(false);
  });

  it("marks the underdog from its share and raises its energy cap by 1", () => {
    expect(isUnderdog(STATE, "emberclaw")).toBe(true);
    expect(isUnderdog(STATE, "mossborn")).toBe(false);
    // A tribe with no listed strength holds nothing and is an underdog while dens exist.
    expect(isUnderdog(STATE, "tidewalkers")).toBe(true);
    expect(isUnderdog(EMPTY_CONTROL_STATE, "tidewalkers")).toBe(false);
    expect(isUnderdog(STATE, null)).toBe(false);
    expect(energyCapFor(STATE, "emberclaw")).toBe(13);
    expect(energyCapFor(STATE, "mossborn")).toBe(12);
    expect(underdogRenown(100, true)).toBe(125);
    expect(underdogRenown(100, false)).toBe(100);
  });

  it("starts the control week on Monday 00:00 UTC", () => {
    expect(controlWeekStart(Date.UTC(2027, 0, 1, 23))).toBe("2026-12-28");
    expect(controlWeekStart(Date.UTC(2027, 0, 4, 0))).toBe("2027-01-04");
  });
});

function combatant(id: string): CombatantV2 {
  return {
    id,
    speciesId: "bognewt",
    types: ["mire"],
    level: 10,
    stats: { vigor: 80, stamina: 30, bite: 140, guard: 20, spark: 40, ward: 20, wits: 20 },
    techniques: [...defaultLoadout("bognewt")],
  };
}

function battle(home: boolean): BattleInputV2 {
  return {
    version: 2,
    dataVersion: BATTLE_CONTENT_VERSION,
    mode: "den",
    seed: "seed-one",
    field: { biome: "swamp", weather: "clear", phase: "day" },
    sides: [
      { creatures: [combatant("a")], active: ["a"], defending: false, home },
      { creatures: [combatant("d")], active: ["d"], defending: true },
    ],
  };
}

describe("home advantage in the v2 engine", () => {
  it("adds about 10% damage for the side with home advantage", () => {
    const plain = simulateBattleV2(battle(false));
    const home = simulateBattleV2(battle(true));
    const firstHit = (events: typeof plain.events) =>
      events.find((event) => event[1] === "hit" && event[2] === 0) as
        | [number, "hit", number, number, number, number, number, number]
        | undefined;
    const plainHit = firstHit(plain.events);
    const homeHit = firstHit(home.events);
    expect(plainHit).toBeDefined();
    expect(homeHit).toBeDefined();
    if (!plainHit || !homeHit) {
      return;
    }
    expect(homeHit[5]).toBeGreaterThan(plainHit[5]);
    // Home advantage is +10% damage applied inside the modifier chain, where
    // each step floors against the running value; allow one point of rounding.
    expect(Math.abs(homeHit[5] - (plainHit[5] * 11_000) / 10_000)).toBeLessThanOrEqual(1);
    expect(homeHit[7] & 128).toBe(128);
    expect(plainHit[7] & 128).toBe(0);
  });
});
