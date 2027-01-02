import {
  BLIGHT_SHARDS,
  HOUR_MS,
  titanPhase,
  WORLD_BIOMES,
  WORLD_BOSS,
  WORLD_BOSS_NAMES,
  worldBossDamage,
  worldBossDefenderId,
  worldBossDefenders,
  worldBossFor,
  worldBossHpMax,
  worldBossLine,
  worldBossRewardFor,
  worldBossRewardLine,
  worldBossRewards,
  worldBossStatus,
  worldBossStrikeLine,
  worldBossWeekAt,
  worldBossWindow,
} from "@wildweb/shared";
import { describe, expect, it } from "vitest";

// World boss v1 (ADR-0573): the weekly boss is a pure function of the week,
// its hunt window is the last three days of the Blight week, its squad and
// damage follow the Titan phases (titans.md act 2), and its rewards are
// personal loot tiers paid in existing economies only.

const WEEK = 2974;

describe("the weekly world boss", () => {
  it("is the same boss for the same week and differs across weeks", () => {
    const a = worldBossFor(WEEK);
    expect(worldBossFor(WEEK)).toEqual(a);
    expect(a.week).toBe(WEEK);
    expect(WORLD_BIOMES).toContain(a.biome);
    expect(a.name).toBe(WORLD_BOSS_NAMES[a.biome]);
    expect(a.maxHp).toBe(0); // unsized until turnout is known
    const biomes = new Set<string>();
    const species = new Set<string>();
    for (let week = WEEK; week < WEEK + 60; week++) {
      biomes.add(worldBossFor(week).biome);
      species.add(worldBossFor(week).speciesId);
    }
    // The rotation covers every biome and more than one boss species.
    expect(biomes.size).toBe(WORLD_BIOMES.length);
    expect(species.size).toBeGreaterThan(1);
  });

  it("rounds a bad week down to a safe one", () => {
    expect(worldBossFor(-3)).toEqual(worldBossFor(0));
    expect(worldBossFor(Number.NaN)).toEqual(worldBossFor(0));
  });
});

describe("the spawn window from the world clock", () => {
  it("is the last three days of the Blight week", () => {
    const boss = worldBossFor(WEEK);
    expect(boss.opensAtHour).toBe(WEEK * 168 + WORLD_BOSS.openHour);
    expect(boss.closesAtHour - boss.opensAtHour).toBe(WORLD_BOSS.windowHours);
    expect(boss.opensAt).toBe(boss.opensAtHour * HOUR_MS);
    expect(boss.closesAt).toBe(boss.closesAtHour * HOUR_MS);
    expect(worldBossWindow(WEEK)).toEqual({
      opensAtHour: boss.opensAtHour,
      closesAtHour: boss.closesAtHour,
    });
    expect(worldBossWeekAt(boss.opensAt)).toBe(WEEK);
    expect(worldBossWeekAt(boss.closesAt - 1)).toBe(WEEK);
    expect(worldBossWeekAt((WEEK + 1) * 168 * HOUR_MS)).toBe(WEEK + 1);
  });

  it("is upcoming before it opens, open inside and closed after", () => {
    const boss = worldBossFor(WEEK);
    expect(worldBossStatus(boss, boss.opensAt - 1)).toBe("upcoming");
    expect(worldBossStatus(boss, boss.opensAt)).toBe("open");
    expect(worldBossStatus(boss, boss.closesAt - 1)).toBe("open");
    expect(worldBossStatus(boss, boss.closesAt)).toBe("closed");
    expect(worldBossStatus(boss, boss.opensAt + 1, boss.opensAt + 1)).toBe("defeated");
  });
});

describe("the boss's plain-words lines", () => {
  it("says what the boss is doing and how much HP is left", () => {
    const boss = worldBossFor(WEEK, 1_500);
    const upcoming = worldBossLine(boss, boss.opensAt - 3 * HOUR_MS);
    expect(upcoming).toContain(boss.name);
    expect(upcoming).toContain("3 h");
    const open = worldBossLine(boss, boss.opensAt + HOUR_MS, 700);
    expect(open).toContain("700 of 1500 HP");
    expect(worldBossLine(boss, boss.closesAt + HOUR_MS, 700)).toContain("sank back");
    expect(worldBossLine(boss, boss.opensAt + HOUR_MS, 0, boss.opensAt + HOUR_MS)).toContain(
      "brought down",
    );
    expect(worldBossStrikeLine(12, false, boss)).toBe(`You dealt 12 damage to ${boss.name}.`);
    expect(worldBossStrikeLine(12, true, boss)).toBe(`${boss.name} falls. Every striker is paid.`);
  });
});

describe("the boss's defender squad and damage", () => {
  it("is stable for a week and phase and grows with the phase", () => {
    const base = { week: WEEK, biome: "caverns" as const };
    expect(worldBossDefenders({ ...base, phase: "bulwark" })).toEqual(
      worldBossDefenders({ ...base, phase: "bulwark" }),
    );
    const waking = worldBossDefenders({ ...base, phase: "awakening" });
    const frenzy = worldBossDefenders({ ...base, phase: "frenzy" });
    expect(waking).toHaveLength(WORLD_BOSS.defenderCount.awakening);
    expect(frenzy).toHaveLength(WORLD_BOSS.defenderCount.frenzy);
    expect(worldBossDefenderId(WEEK, 0)).toBe(`boss:${WEEK}:0`);
    expect(frenzy.map((d) => d.id)).toEqual([`boss:${WEEK}:0`, `boss:${WEEK}:1`, `boss:${WEEK}:2`]);
    const avg = (list: typeof waking) =>
      list.reduce((sum, d) => sum + d.level, 0) / Math.max(1, list.length);
    expect(avg(frenzy)).toBeGreaterThan(avg(waking));
    for (const defender of frenzy) {
      expect(defender.level).toBeGreaterThanOrEqual(28);
      expect(defender.level).toBeLessThanOrEqual(50);
    }
  });

  it("chips on a loss, lands full in Awakening and a quarter through the Bulwark shield", () => {
    const defenderIds = [`boss:${WEEK}:0`, `boss:${WEEK}:1`];
    const lost = worldBossDamage({
      winner: "defender",
      knockedOut: [],
      defenderIds,
      phase: "awakening",
    });
    const won = worldBossDamage({
      winner: "attacker",
      knockedOut: defenderIds,
      defenderIds,
      phase: "awakening",
    });
    expect(lost).toBe(WORLD_BOSS.baseDamage);
    expect(won).toBe(WORLD_BOSS.baseDamage + WORLD_BOSS.perDefender * 2 + WORLD_BOSS.winBonus);
    // Bulwark (60-25% HP): the shield keeps a quarter until Ward fills it.
    const shielded = worldBossDamage({
      winner: "attacker",
      knockedOut: defenderIds,
      defenderIds,
      phase: "bulwark",
    });
    expect(shielded).toBe(Math.max(1, Math.round(won * 0.25)));
    expect(shielded).toBeLessThan(won);
    // Frenzy lands full again; a defeated boss takes nothing.
    expect(
      worldBossDamage({
        winner: "attacker",
        knockedOut: defenderIds,
        defenderIds,
        phase: "frenzy",
      }),
    ).toBe(won);
    expect(
      worldBossDamage({
        winner: "attacker",
        knockedOut: defenderIds,
        defenderIds,
        phase: "defeated",
      }),
    ).toBe(0);
    // The Titan phase thresholds (titans.md 3.4), not the Heart's thirds.
    expect(titanPhase(1_500, 1_500)).toBe("awakening");
    expect(titanPhase(900, 1_500)).toBe("bulwark");
    expect(titanPhase(375, 1_500)).toBe("frenzy");
    expect(titanPhase(0, 1_500)).toBe("defeated");
    expect(WORLD_BOSS.energyCost).toBe(3);
    expect(WORLD_BOSS.dailyCap).toBe(6);
  });
});

describe("personal loot tiers in existing economies", () => {
  it("pays by your own actions, capped at the T3 chest, with no top bonus", () => {
    // ADR-0704: shards are a cleanse trickle (1 per cleanse, purifier sink 1),
    // so the chest pays 6/12/20 and moves value into Shells + a T3 egg.
    // ADR-0705: the T3 chest also pays one technique scroll.
    expect(worldBossRewards(0)).toEqual({ blightshards: 0, shells: 0, egg: false, scroll: null });
    expect(worldBossRewards(1)).toEqual({ blightshards: 6, shells: 40, egg: false, scroll: null });
    expect(worldBossRewards(2)).toEqual({ blightshards: 12, shells: 65, egg: false, scroll: null });
    expect(worldBossRewards(3)).toEqual({ blightshards: 20, shells: 90, egg: true, scroll: "any" });
    expect(worldBossRewards(3).blightshards).toBeLessThanOrEqual(20 * BLIGHT_SHARDS.perCleanse);
    // Actions, not damage: 1/4/10 actions are T1/T2/T3 for an old account,
    // and however many more actions, the chest never grows past T3.
    expect(worldBossRewardFor({ actions: 1, accountAgeDays: 30 }).tier).toBe(1);
    expect(worldBossRewardFor({ actions: 4, accountAgeDays: 30 }).tier).toBe(2);
    expect(worldBossRewardFor({ actions: 10, accountAgeDays: 30 })).toEqual({
      tier: 3,
      blightshards: 20,
      shells: 90,
      egg: true,
      scroll: "any",
    });
    expect(worldBossRewardFor({ actions: 99, accountAgeDays: 30 })).toEqual({
      tier: 3,
      blightshards: 20,
      shells: 90,
      egg: true,
      scroll: "any",
    });
    // Accounts under 3 days old earn T1 only (titans.md 3.5).
    expect(worldBossRewardFor({ actions: 10, accountAgeDays: 1 })).toEqual({
      tier: 1,
      blightshards: 6,
      shells: 40,
      egg: false,
      scroll: null,
    });
    expect(worldBossRewardFor({ actions: 0, accountAgeDays: 30 }).tier).toBe(0);
    expect(worldBossRewardLine(worldBossRewards(3))).toBe(
      "You earned 20 Blightshards, 90 Shells, an egg and a technique scroll.",
    );
    expect(worldBossRewardLine(worldBossRewards(1))).toBe(
      "You earned 6 Blightshards and 40 Shells.",
    );
    expect(
      worldBossRewardLine({
        blightshards: 20,
        shells: 90,
        egg: true,
        scroll: null,
        scrollShells: 20,
      }),
    ).toBe("You earned 20 Blightshards, 90 Shells, an egg and 20 Shells instead of a scroll.");
    // No new currency: every reward lands in a wallet the game already has.
    expect(Object.keys(worldBossRewards(1)).sort()).toEqual([
      "blightshards",
      "egg",
      "scroll",
      "shells",
    ]);
  });
});

describe("turnout-scaled HP (titanHpMax, ADR-0572)", () => {
  it("sizes small and large turnouts, clamped to a sane range", () => {
    // 10 active: 10 x 4 x 13 x 0.65 = 338, floored at the 500 minimum.
    expect(worldBossHpMax({ activePlayers7d: 10 })).toBe(WORLD_BOSS.minHp);
    expect(worldBossHpMax({ activePlayers7d: 100 })).toBe(3_380);
    // Hark's large case: 5,000 active no longer falls in minutes.
    expect(worldBossHpMax({ activePlayers7d: 5_000 })).toBe(169_000);
    expect(worldBossHpMax({ activePlayers7d: 1_000_000 })).toBe(WORLD_BOSS.hpCap);
    expect(WORLD_BOSS.minHp).toBe(500);
    expect(WORLD_BOSS.hpCap).toBe(2_000_000);
  });

  it("applies the +/-15% previous-outcome and Calm adjustments", () => {
    const base = { activePlayers7d: 100, medianBoutDamage: 13 };
    expect(worldBossHpMax(base)).toBe(3_380);
    expect(worldBossHpMax({ ...base, previousOutcome: "early-kill" })).toBe(3_887);
    expect(worldBossHpMax({ ...base, previousOutcome: "survived" })).toBe(2_873);
    expect(worldBossHpMax({ ...base, previousOutcome: "kill" })).toBe(3_380);
    expect(worldBossHpMax({ ...base, calm: true })).toBe(2_873);
  });

  it("uses last week's median bout damage when there is one", () => {
    expect(worldBossHpMax({ activePlayers7d: 100, medianBoutDamage: 20 })).toBe(5_200);
    // No median yet (first hunt): the shared estimate, not a fixed pool.
    expect(worldBossHpMax({ activePlayers7d: 100, medianBoutDamage: null })).toBe(3_380);
    expect(WORLD_BOSS.medianBoutDamage).toBe(WORLD_BOSS.baseDamage + WORLD_BOSS.perDefender);
  });

  it("returns 0 when turnout is unknown, so the boss does not spawn", () => {
    expect(worldBossHpMax({ activePlayers7d: 0 })).toBe(0);
    expect(worldBossHpMax({ activePlayers7d: Number.NaN })).toBe(0);
  });
});
