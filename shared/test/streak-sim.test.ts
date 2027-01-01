import { describe, expect, it } from "vitest";
import { QUEST } from "../src/quests";
import { compareStreakPatterns, STREAK_PATTERNS, simulateStreak } from "../src/sim/streak";

// Streak fairness bands (Backlog B-27, ADR-0430). The live rule pays a bonus
// every 7 consecutive complete days; these tests pin what one missed day
// costs and what a one-day grace would change.

const DAYS = 56;

describe("streak fairness (ADR-0430)", () => {
  it("is deterministic per seed and reports every pattern", () => {
    const a = simulateStreak({ seed: "streak:det", days: DAYS, pattern: "random-80" });
    const b = simulateStreak({ seed: "streak:det", days: DAYS, pattern: "random-80" });
    expect(b).toEqual(a);
    const rows = compareStreakPatterns({ seed: "streak:test", days: DAYS });
    expect(rows.map((r) => r.pattern)).toEqual([...STREAK_PATTERNS]);
  });

  it("pays a perfect player one bonus per 7 days and never more", () => {
    const perfect = simulateStreak({ days: DAYS, pattern: "perfect" });
    expect(perfect.bonuses).toBe(Math.floor(DAYS / QUEST.streakDays));
    expect(perfect.bonusShells).toBe(perfect.bonuses * QUEST.streakBonus.shells);
    expect(perfect.longestStreak).toBe(DAYS);
    expect(perfect.resets).toBe(0);
    for (const pattern of STREAK_PATTERNS) {
      const sim = simulateStreak({ seed: "streak:test", days: DAYS, pattern });
      expect(sim.bonuses, pattern).toBeLessThanOrEqual(Math.floor(DAYS / QUEST.streakDays));
    }
  });

  it("caps the loss of one missed day at six streak-days", () => {
    for (const pattern of STREAK_PATTERNS) {
      const sim = simulateStreak({ seed: "streak:test", days: DAYS, pattern });
      expect(sim.worstLossOnMiss, pattern).toBeLessThanOrEqual(QUEST.streakDays - 1);
      expect(sim.worstLossOnMiss, pattern).toBeGreaterThanOrEqual(0);
    }
    const threeStraight = simulateStreak({ days: DAYS, pattern: "miss-three-straight" });
    expect(threeStraight.resets).toBe(2);
    // Two three-day gaps in eight weeks still leave four clean weeks of bonuses.
    expect(threeStraight.bonuses).toBeGreaterThanOrEqual(4);
  });

  it("documents the harsh case: one missed day a week earns no bonus at all", () => {
    const weekly = simulateStreak({ days: DAYS, pattern: "miss-weekly" });
    expect(weekly.bonuses).toBe(0);
    expect(weekly.resets).toBe(DAYS / 7);
    // One forgiven day per cycle recovers every bonus.
    const grace = simulateStreak({ days: DAYS, pattern: "miss-weekly", graceDays: 1 });
    expect(grace.bonuses).toBe(Math.floor(DAYS / QUEST.streakDays));
    expect(grace.graceUsed).toBe(DAYS / 7);
  });

  it("never lets the grace pay more than a perfect run", () => {
    const ceiling = Math.floor(DAYS / QUEST.streakDays);
    for (const row of compareStreakPatterns({ seed: "streak:test", days: DAYS })) {
      expect(row.oneGrace.bonuses, row.pattern).toBeLessThanOrEqual(ceiling);
      expect(row.oneGrace.bonuses, row.pattern).toBeGreaterThanOrEqual(row.noGrace.bonuses);
      expect(row.gainShells, row.pattern).toBeGreaterThanOrEqual(0);
      expect(row.oneGrace.worstLoss, row.pattern).toBeLessThanOrEqual(QUEST.streakDays - 1);
    }
  });

  it("shows a partial player is punished less by a grace than by a full reset", () => {
    const half = compareStreakPatterns({ seed: "streak:test", days: DAYS }).find(
      (r) => r.pattern === "random-half",
    );
    expect(half).toBeDefined();
    expect(half?.oneGrace.bonuses as number).toBeGreaterThanOrEqual(
      half?.noGrace.bonuses as number,
    );
    expect(half?.oneGrace.bonusShells as number).toBeGreaterThanOrEqual(0);
  });
});
