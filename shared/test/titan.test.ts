import {
  applyTitanDamage,
  TITAN,
  titanActionAllowed,
  titanContribution,
  titanHpMax,
  titanLootTier,
  titanParticipationCounts,
  titanPhase,
  titanPhaseLine,
  titanReward,
} from "@wildweb/shared";
import { describe, expect, it } from "vitest";

// Titan hunt rules (docs/design/titans.md sections 3.3-3.5, ADR-0572): the
// pure shared model the server will own. One shared HP pool scaled to
// turnout, phases by HP, contribution modifiers, and personal loot tiers
// counted in actions, never damage. No site, domain or URL ever enters here:
// reach is a biome/far flag the client derives on-device.

describe("turnout-scaled HP pool", () => {
  it("is activePlayers7d x 4 attempts x median bout damage x 0.65", () => {
    expect(titanHpMax({ activePlayers7d: 100, medianBoutDamage: 50 })).toBe(13_000);
    expect(titanHpMax({ activePlayers7d: 10, medianBoutDamage: 40 })).toBe(1_040);
    // A newcomer-scale world still gets a pool one player can dent.
    expect(titanHpMax({ activePlayers7d: 1, medianBoutDamage: 10 })).toBe(26);
  });

  it("adjusts the next Titan by 15% after an early kill or a survival", () => {
    const base = { activePlayers7d: 100, medianBoutDamage: 50 };
    expect(titanHpMax({ ...base, previousOutcome: "early-kill" })).toBe(14_950);
    expect(titanHpMax({ ...base, previousOutcome: "survived" })).toBe(11_050);
    expect(titanHpMax({ ...base, previousOutcome: "kill" })).toBe(13_000);
  });

  it("a Calm Titan (Cleanse finished) starts 15% lighter", () => {
    expect(titanHpMax({ activePlayers7d: 100, medianBoutDamage: 50, calm: true })).toBe(11_050);
  });

  it("refuses to invent a pool from missing turnout data", () => {
    expect(titanHpMax({ activePlayers7d: 0, medianBoutDamage: 50 })).toBe(0);
    expect(titanHpMax({ activePlayers7d: 100, medianBoutDamage: 0 })).toBe(0);
    expect(titanHpMax({ activePlayers7d: Number.NaN, medianBoutDamage: 50 })).toBe(0);
  });
});

describe("phases by shared HP", () => {
  it("runs Awakening above 60%, Bulwark to 25%, Frenzy below, then defeated", () => {
    expect(titanPhase(1000, 1000)).toBe("awakening");
    expect(titanPhase(601, 1000)).toBe("awakening");
    expect(titanPhase(600, 1000)).toBe("bulwark");
    expect(titanPhase(251, 1000)).toBe("bulwark");
    expect(titanPhase(250, 1000)).toBe("frenzy");
    expect(titanPhase(1, 1000)).toBe("frenzy");
    expect(titanPhase(0, 1000)).toBe("defeated");
    expect(titanPhase(0, 0)).toBe("defeated");
  });

  it("has a plain-words line per phase", () => {
    for (const phase of ["awakening", "bulwark", "frenzy", "defeated"] as const) {
      expect(titanPhaseLine(phase).length).toBeGreaterThan(10);
    }
    expect(titanPhaseLine("bulwark")).toContain("Ward");
  });
});

describe("contribution modifiers", () => {
  it("pays full damage from the Titan's biome and 60% as a Far Echo", () => {
    expect(titanContribution({ rawDamage: 100, phase: "awakening", reach: "biome" })).toBe(100);
    expect(titanContribution({ rawDamage: 100, phase: "awakening", reach: "far" })).toBe(60);
  });

  it("the Bulwark shield cuts damage to a quarter until the Ward meter is full", () => {
    expect(titanContribution({ rawDamage: 100, phase: "bulwark", reach: "biome" })).toBe(25);
    expect(
      titanContribution({ rawDamage: 100, phase: "bulwark", reach: "biome", wardMeterFull: true }),
    ).toBe(100);
    // The shield is a Bulwark-only rule.
    expect(titanContribution({ rawDamage: 100, phase: "frenzy", reach: "biome" })).toBe(100);
  });

  it("squad bouts add 20% and Surge Hours add 25%, stacking with reach", () => {
    expect(
      titanContribution({ rawDamage: 100, phase: "awakening", reach: "biome", squad: true }),
    ).toBe(120);
    expect(
      titanContribution({ rawDamage: 100, phase: "awakening", reach: "biome", surge: true }),
    ).toBe(125);
    expect(
      titanContribution({
        rawDamage: 100,
        phase: "awakening",
        reach: "far",
        squad: true,
        surge: true,
      }),
    ).toBe(90);
  });

  it("a landed hit always chips at least 1, and a miss stays 0", () => {
    expect(titanContribution({ rawDamage: 1, phase: "bulwark", reach: "far" })).toBe(1);
    expect(titanContribution({ rawDamage: 0, phase: "awakening", reach: "biome" })).toBe(0);
    expect(titanContribution({ rawDamage: -5, phase: "awakening", reach: "biome" })).toBe(0);
    expect(titanContribution({ rawDamage: 100, phase: "defeated", reach: "biome" })).toBe(0);
  });
});

describe("applying damage to the shared pool", () => {
  it("clamps at zero and reports dealt, overkill and the phase change", () => {
    expect(applyTitanDamage({ hp: 700, maxHp: 1000, damage: 150 })).toEqual({
      hp: 550,
      dealt: 150,
      overkill: 0,
      defeated: false,
      phaseBefore: "awakening",
      phaseAfter: "bulwark",
    });
    expect(applyTitanDamage({ hp: 40, maxHp: 1000, damage: 100 })).toEqual({
      hp: 0,
      dealt: 40,
      overkill: 60,
      defeated: true,
      phaseBefore: "frenzy",
      phaseAfter: "defeated",
    });
    expect(applyTitanDamage({ hp: 0, maxHp: 1000, damage: 100 }).dealt).toBe(0);
  });
});

describe("daily cap and participation window", () => {
  it("allows 6 Titan actions a day for every account", () => {
    expect(TITAN.dailyActionCap).toBe(6);
    expect(titanActionAllowed({ actionsToday: 0 })).toBe(true);
    expect(titanActionAllowed({ actionsToday: 5 })).toBe(true);
    expect(titanActionAllowed({ actionsToday: 6 })).toBe(false);
  });

  it("actions in the 10 minutes after the kill still count", () => {
    const hunt = { startsAtMs: 1_000, endsAtMs: 100_000, defeatedAtMs: 50_000 };
    expect(titanParticipationCounts({ ...hunt, actedAtMs: 999 })).toBe(false);
    expect(titanParticipationCounts({ ...hunt, actedAtMs: 50_000 })).toBe(true);
    expect(titanParticipationCounts({ ...hunt, actedAtMs: 50_000 + TITAN.killGraceMs })).toBe(true);
    expect(titanParticipationCounts({ ...hunt, actedAtMs: 50_001 + TITAN.killGraceMs })).toBe(
      false,
    );
    // Without a kill, the hunt window itself is the limit.
    expect(
      titanParticipationCounts({ startsAtMs: 1_000, endsAtMs: 100_000, actedAtMs: 100_000 }),
    ).toBe(true);
    expect(
      titanParticipationCounts({ startsAtMs: 1_000, endsAtMs: 100_000, actedAtMs: 100_001 }),
    ).toBe(false);
  });
});

describe("personal loot tiers count actions, not damage", () => {
  it("is T1 at 1 action, T2 at 4 and T3 at 10", () => {
    expect(titanLootTier({ actions: 0, accountAgeDays: 30 })).toBe(0);
    expect(titanLootTier({ actions: 1, accountAgeDays: 30 })).toBe(1);
    expect(titanLootTier({ actions: 3, accountAgeDays: 30 })).toBe(1);
    expect(titanLootTier({ actions: 4, accountAgeDays: 30 })).toBe(2);
    expect(titanLootTier({ actions: 9, accountAgeDays: 30 })).toBe(2);
    expect(titanLootTier({ actions: 10, accountAgeDays: 30 })).toBe(3);
  });

  it("accounts under 3 days old earn T1 only", () => {
    expect(titanLootTier({ actions: 12, accountAgeDays: 2 })).toBe(1);
    expect(titanLootTier({ actions: 12, accountAgeDays: 3 })).toBe(3);
    expect(titanLootTier({ actions: 0, accountAgeDays: 1 })).toBe(0);
  });

  it("a kill pays the full chest, a survival half the T1 chest, nobody loses loot", () => {
    expect(titanReward({ actions: 1, accountAgeDays: 30, outcome: "kill" })).toEqual({
      tier: 1,
      chestFractionBp: 10_000,
      eggRoll: false,
      eggGuaranteed: false,
    });
    expect(titanReward({ actions: 5, accountAgeDays: 30, outcome: "kill" }).eggRoll).toBe(true);
    expect(titanReward({ actions: 5, accountAgeDays: 30, outcome: "survived" })).toEqual({
      tier: 2,
      chestFractionBp: 5_000,
      eggRoll: false,
      eggGuaranteed: false,
    });
    expect(titanReward({ actions: 0, accountAgeDays: 30, outcome: "kill" }).chestFractionBp).toBe(
      0,
    );
  });

  it("the Titan-touched egg is guaranteed at T3 after 3 events without one", () => {
    const t3 = { actions: 10, accountAgeDays: 30, outcome: "kill" as const };
    expect(titanReward({ ...t3, eventsSinceEgg: 2 }).eggGuaranteed).toBe(false);
    expect(titanReward({ ...t3, eventsSinceEgg: 3 }).eggGuaranteed).toBe(true);
    // Pity never lifts a lower tier into the egg pool.
    expect(
      titanReward({ actions: 5, accountAgeDays: 30, outcome: "kill", eventsSinceEgg: 9 })
        .eggGuaranteed,
    ).toBe(false);
  });
});
