import { describe, expect, it } from "vitest";
import { BATTLE_BAND_LIMITS, runBattleBands } from "../src/sim/battle-bands";

// Seeded win-rate bands (ADR-0230). The deep balance harness stays in
// battle-v2-balance.test.ts (1,000 battles a tier); this quick band check
// also pins the two economy-driven battle advantages: home advantage from
// tribe control (ADR-0160) and training bought with Shells (ADR-0151).

describe("battle bands (ADR-0230)", () => {
  const bands = runBattleBands({
    seed: "sim:bands-test:v1",
    battlesPerTier: 240,
    pairedBattles: 200,
  });

  it("is deterministic for a seed", () => {
    const a = runBattleBands({ seed: "sim:det", battlesPerTier: 8, pairedBattles: 8 });
    const b = runBattleBands({ seed: "sim:det", battlesPerTier: 8, pairedBattles: 8 });
    expect(b).toEqual(a);
  });

  it("keeps every den tier's attacker win rate inside its band", () => {
    expect(bands.tiers).toHaveLength(3);
    for (const tier of bands.tiers) {
      expect(tier.battles).toBeGreaterThan(0);
      expect(tier.rate, `${tier.id} attacker win rate`).toBeGreaterThanOrEqual(
        BATTLE_BAND_LIMITS.attackerRate.min,
      );
      expect(tier.rate, `${tier.id} attacker win rate`).toBeLessThanOrEqual(
        BATTLE_BAND_LIMITS.attackerRate.max,
      );
    }
  });

  it("lets no species or type dominate", () => {
    // Guard against a vacuous pass: the tournament must actually have rows.
    expect(bands.species.length).toBeGreaterThanOrEqual(20);
    expect(bands.types.length).toBeGreaterThanOrEqual(4);
    for (const row of bands.species) {
      if (row.battles < BATTLE_BAND_LIMITS.speciesRate.minAppearances) continue;
      expect(row.rate, `species ${row.id}`).toBeGreaterThanOrEqual(
        BATTLE_BAND_LIMITS.speciesRate.min,
      );
      expect(row.rate, `species ${row.id}`).toBeLessThanOrEqual(BATTLE_BAND_LIMITS.speciesRate.max);
    }
    for (const row of bands.types) {
      if (row.battles < BATTLE_BAND_LIMITS.typeRate.minAppearances) continue;
      expect(row.rate, `type ${row.id}`).toBeGreaterThanOrEqual(BATTLE_BAND_LIMITS.typeRate.min);
      expect(row.rate, `type ${row.id}`).toBeLessThanOrEqual(BATTLE_BAND_LIMITS.typeRate.max);
    }
  });

  it("keeps a newcomer's win rate near even", () => {
    expect(bands.newcomerRate).toBeGreaterThanOrEqual(BATTLE_BAND_LIMITS.newcomerRate.min);
    expect(bands.newcomerRate).toBeLessThanOrEqual(BATTLE_BAND_LIMITS.newcomerRate.max);
  });

  it("gives home advantage a small edge to the defender, never a wall", () => {
    expect(bands.home.battles).toBeGreaterThan(0);
    expect(bands.home.delta, "home delta").toBeGreaterThanOrEqual(BATTLE_BAND_LIMITS.homeDelta.min);
    expect(bands.home.delta, "home delta").toBeLessThanOrEqual(BATTLE_BAND_LIMITS.homeDelta.max);
  });

  it("keeps traits from moving a band by more than five points", () => {
    expect(bands.traitDrift.flips, "traits change some fights").toBeGreaterThan(0);
    expect(bands.traitDrift.maxTierDeltaPp).toBeLessThanOrEqual(BATTLE_BAND_LIMITS.drift.tierPp);
    expect(bands.traitDrift.maxSpeciesDeltaPp).toBeLessThanOrEqual(BATTLE_BAND_LIMITS.drift.rowPp);
    expect(bands.traitDrift.maxTypeDeltaPp).toBeLessThanOrEqual(BATTLE_BAND_LIMITS.drift.rowPp);
  });

  it("shows the bond order slot changes nothing while players use suggested orders", () => {
    // Every preset in data/orders.json is two rules, so a third slot (bond 60+) is
    // only reachable with saved custom orders; the bands must not move either way.
    expect(bands.bondDrift.flips).toBe(0);
    expect(bands.bondDrift.maxTierDeltaPp).toBeLessThanOrEqual(BATTLE_BAND_LIMITS.drift.tierPp);
  });

  it("keeps bought training an edge, not pay-to-win", () => {
    expect(bands.paid.battles).toBeGreaterThan(0);
    expect(bands.paid.delta, "paid delta").toBeGreaterThanOrEqual(BATTLE_BAND_LIMITS.paidDelta.min);
    expect(bands.paid.delta, "paid delta").toBeLessThanOrEqual(BATTLE_BAND_LIMITS.paidDelta.max);
  });
});
