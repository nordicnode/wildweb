import {
  HOUR_MS,
  heartPhase,
  WORLD_BIOMES,
  WORLD_BOSS,
  WORLD_BOSS_NAMES,
  worldBossDamage,
  worldBossDefenderId,
  worldBossDefenders,
  worldBossFor,
  worldBossLine,
  worldBossRewardLine,
  worldBossRewards,
  worldBossStatus,
  worldBossStrikeLine,
  worldBossWeekAt,
  worldBossWindow,
} from "@wildweb/shared";
import { describe, expect, it } from "vitest";

// World bosses (ADR-0283): the weekly boss is a pure function of the week, its
// window is the last day of the Blight week, its squad and damage follow the
// Heart's phases, and its rewards are paid in existing economies only.

const WEEK = 2974;

describe("the weekly world boss", () => {
  it("is the same boss for the same week and differs across weeks", () => {
    const a = worldBossFor(WEEK);
    expect(worldBossFor(WEEK)).toEqual(a);
    expect(a.week).toBe(WEEK);
    expect(WORLD_BIOMES).toContain(a.biome);
    expect(a.name).toBe(WORLD_BOSS_NAMES[a.biome]);
    expect(a.maxHp).toBe(WORLD_BOSS.maxHp);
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
  it("is the last day of the Blight week", () => {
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
    const boss = worldBossFor(WEEK);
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
    expect(worldBossDefenders({ ...base, phase: 2 })).toEqual(
      worldBossDefenders({ ...base, phase: 2 }),
    );
    const waking = worldBossDefenders({ ...base, phase: 1 });
    const last = worldBossDefenders({ ...base, phase: 3 });
    expect(waking).toHaveLength(WORLD_BOSS.defenderCount[1]);
    expect(last).toHaveLength(WORLD_BOSS.defenderCount[3]);
    expect(worldBossDefenderId(WEEK, 0)).toBe(`boss:${WEEK}:0`);
    expect(last.map((d) => d.id)).toEqual([`boss:${WEEK}:0`, `boss:${WEEK}:1`, `boss:${WEEK}:2`]);
    const avg = (list: typeof waking) =>
      list.reduce((sum, d) => sum + d.level, 0) / Math.max(1, list.length);
    expect(avg(last)).toBeGreaterThan(avg(waking));
    for (const defender of last) {
      expect(defender.level).toBeGreaterThanOrEqual(28);
      expect(defender.level).toBeLessThanOrEqual(50);
    }
  });

  it("pays a lost battle a base chip and scales the last stand by 1.5", () => {
    const defenderIds = [`boss:${WEEK}:0`, `boss:${WEEK}:1`];
    const lost = worldBossDamage({
      winner: "defender",
      knockedOut: [],
      defenderIds,
      phase: 1,
    });
    const won = worldBossDamage({
      winner: "attacker",
      knockedOut: defenderIds,
      defenderIds,
      phase: 1,
    });
    expect(lost).toBe(WORLD_BOSS.baseDamage);
    expect(won).toBe(WORLD_BOSS.baseDamage + WORLD_BOSS.perDefender * 2 + WORLD_BOSS.winBonus);
    const lastStand = worldBossDamage({
      winner: "attacker",
      knockedOut: defenderIds,
      defenderIds,
      phase: 3,
    });
    expect(lastStand).toBe(Math.floor(won * 1.5));
    expect(lastStand).toBeGreaterThan(won);
    // The same phase thresholds as a Blight Heart.
    expect(heartPhase(WORLD_BOSS.maxHp, WORLD_BOSS.maxHp)).toBe(1);
    expect(heartPhase(Math.floor(WORLD_BOSS.maxHp / 3) + 1, WORLD_BOSS.maxHp)).toBe(2);
    expect(heartPhase(0, WORLD_BOSS.maxHp)).toBe(3);
  });
});

describe("participation rewards in existing economies", () => {
  it("pays Blightshards and Shells, with a bonus for the top striker", () => {
    expect(worldBossRewards()).toEqual({
      blightshards: WORLD_BOSS.rewards.blightshards,
      shells: WORLD_BOSS.rewards.shells,
    });
    expect(worldBossRewards(true)).toEqual({
      blightshards: WORLD_BOSS.rewards.blightshards + WORLD_BOSS.rewards.topShards,
      shells: WORLD_BOSS.rewards.shells,
    });
    expect(worldBossRewardLine(worldBossRewards(true))).toBe(
      `You earned ${WORLD_BOSS.rewards.blightshards + WORLD_BOSS.rewards.topShards} Blightshards and ${WORLD_BOSS.rewards.shells} Shells.`,
    );
    // No new currency: every reward lands in a wallet the game already has.
    expect(Object.keys(worldBossRewards()).sort()).toEqual(["blightshards", "shells"]);
  });
});
