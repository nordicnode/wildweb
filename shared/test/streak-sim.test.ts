import { describe, expect, it } from "vitest";
import { QUEST } from "../src/quests";
import { compareStreakPatterns, STREAK_PATTERNS, simulateStreak } from "../src/sim/streak";

// Streak fairness bands (Backlog B-27, ADR-0430 and ADR-0431). The old rule
// reset the run on a missed day; the live stamp card counts completed days on
// a counter a missed day never resets. These tests pin both.

const DAYS = 56;

describe("streak fairness (ADR-0430 / ADR-0431)", () => {
  it("is deterministic per seed and reports every pattern", () => {
    const a = simulateStreak({ seed: "streak:det", days: DAYS, pattern: "random-80" });
    const b = simulateStreak({ seed: "streak:det", days: DAYS, pattern: "random-80" });
    expect(b).toEqual(a);
    const rows = compareStreakPatterns({ seed: "streak:test", days: DAYS });
    expect(rows.map((r) => r.pattern)).toEqual([...STREAK_PATTERNS]);
  });

  it("pays a perfect player one bonus per 7 days under both rules, never more", () => {
    for (const rule of ["legacy", "stamp-card"] as const) {
      const perfect = simulateStreak({ days: DAYS, pattern: "perfect", rule });
      expect(perfect.bonuses, rule).toBe(Math.floor(DAYS / QUEST.streakDays));
      expect(perfect.bonusShells, rule).toBe(perfect.bonuses * QUEST.streakBonus.shells);
      expect(perfect.longestStreak, rule).toBe(DAYS);
      expect(perfect.resets, rule).toBe(0);
    }
    for (const pattern of STREAK_PATTERNS) {
      const sim = simulateStreak({ seed: "streak:test", days: DAYS, pattern });
      expect(sim.bonuses, pattern).toBeLessThanOrEqual(Math.floor(DAYS / QUEST.streakDays));
    }
  });

  it("shows the old rule losing up to six streak-days to one miss, and the stamp card losing none", () => {
    for (const pattern of STREAK_PATTERNS) {
      const legacy = simulateStreak({ seed: "streak:test", days: DAYS, pattern, rule: "legacy" });
      expect(legacy.worstLossOnMiss, pattern).toBeLessThanOrEqual(QUEST.streakDays - 1);
      expect(legacy.worstLossOnMiss, pattern).toBeGreaterThanOrEqual(0);
      const card = simulateStreak({ seed: "streak:test", days: DAYS, pattern, rule: "stamp-card" });
      expect(card.worstLossOnMiss, pattern).toBe(0);
      expect(card.resets, pattern).toBe(0);
    }
  });

  it("shows the old rule paying nothing to a weekly misser and the stamp card paying out", () => {
    const legacy = simulateStreak({ days: DAYS, pattern: "miss-weekly", rule: "legacy" });
    expect(legacy.bonuses).toBe(0);
    expect(legacy.resets).toBe(DAYS / 7);
    const card = simulateStreak({ days: DAYS, pattern: "miss-weekly", rule: "stamp-card" });
    // 48 of 56 days played: every 7th completed day pays, however they fall.
    expect(card.completeDays).toBe(48);
    expect(card.bonuses).toBe(Math.floor(48 / QUEST.streakDays));
  });

  it("gives the ruled 28-day numbers: every day 4, six days a week 3, every fourth day missed 3", () => {
    expect(simulateStreak({ days: 28, pattern: "perfect" }).bonuses).toBe(4);
    const weekly = simulateStreak({ days: 28, pattern: "miss-weekly" });
    expect(weekly.completeDays).toBe(24);
    expect(weekly.bonuses).toBe(3);
    const everyFourth = simulateStreak({ days: 28, pattern: "miss-every-4th" });
    expect(everyFourth.completeDays).toBe(21);
    expect(everyFourth.bonuses).toBe(3);
  });

  it("never lets the stamp card pay more than a perfect run, and never less than the old rule", () => {
    const ceiling = Math.floor(DAYS / QUEST.streakDays);
    for (const row of compareStreakPatterns({ seed: "streak:test", days: DAYS })) {
      expect(row.stampCard.bonuses, row.pattern).toBeLessThanOrEqual(ceiling);
      expect(row.stampCard.bonuses, row.pattern).toBeGreaterThanOrEqual(row.legacy.bonuses);
      expect(row.gainShells, row.pattern).toBeGreaterThanOrEqual(0);
      expect(row.stampCard.worstLoss, row.pattern).toBe(0);
    }
  });
});
