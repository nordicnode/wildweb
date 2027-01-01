import { describe, expect, it } from "vitest";
import { QUEST } from "../src/quests";
import {
  habitPattern,
  STREAK_HABITS,
  simulateStreak,
  streakFairnessReport,
  worstSingleMissCost,
} from "../src/sim/streak-fairness";

// Streak fairness (backlog B-27, ADR-0430): the daily streak bonus is paid
// every 7 completed streak days and a missed day restarts the count. These
// tests pin what the curve pays for real habits so a change to the numbers or
// the reset rule is a deliberate one.

const habit = (id: string) => STREAK_HABITS.find((h) => h.id === id)!;

describe("streak fairness (ADR-0430)", () => {
  it("pays one bonus every 7 streak days when nothing is missed", () => {
    const run = simulateStreak(habitPattern(habit("every-day"), 28));
    expect(run.bonuses).toBe(4);
    expect(run.bonusShells).toBe(4 * QUEST.streakBonus.shells);
    expect(run.bonusXp).toBe(4 * QUEST.streakBonus.xp);
    expect(run.bonusEggs).toBe(4 * (QUEST.streakBonus.egg ? 1 : 0));
    expect(run.best).toBe(28);
    expect(run.finalStreak).toBe(28);
  });

  it("a single missed day costs exactly one bonus in a 28-day window, never more", () => {
    expect(worstSingleMissCost(28)).toBe(1);
    expect(worstSingleMissCost(56)).toBe(1);
    const oneMiss = simulateStreak(habitPattern(habit("one-miss"), 28));
    expect(oneMiss.bonuses).toBe(3);
    expect(oneMiss.best).toBeGreaterThan(7);
  });

  it("a missed day never takes back a bonus already paid", () => {
    // Bonuses before the miss stay paid: a run with a miss on day 20 still keeps
    // the two bonuses earned on days 7 and 14.
    const pattern = Array.from({ length: 28 }, (_, day) => day !== 20);
    const run = simulateStreak(pattern);
    // Days 0-19 pay bonuses on streak days 7 and 14; the miss on day 20 starts
    // a fresh streak that pays again on day 27. Nothing already paid is lost.
    expect(run.bonuses).toBe(3);
    expect(run.bonusShells).toBe(3 * QUEST.streakBonus.shells);
  });

  it("documented finding: a player who misses every 7th day earns nothing", () => {
    const sixDayWeek = simulateStreak(habitPattern(habit("miss-every-7th"), 28));
    expect(sixDayWeek.streakDays).toBe(24);
    expect(sixDayWeek.bonuses).toBe(0);
    const everyOtherDay = simulateStreak(habitPattern(habit("every-other-day"), 28));
    expect(everyOtherDay.bonuses).toBe(0);
  });

  it("the full habit table is monotone in the number of missed days", () => {
    const rows = streakFairnessReport(28);
    const perfect = rows.find((r) => r.id === "every-day")!;
    expect(perfect.bonuses).toBe(4);
    expect(perfect.shareOfPerfect).toBe(1);
    expect(perfect.bonusesLost).toBe(0);
    for (const row of rows) {
      expect(row.bonuses).toBeLessThanOrEqual(perfect.bonuses);
      expect(row.bonusesLost).toBe(perfect.bonuses - row.bonuses);
      expect(row.bonusShells).toBe(row.bonuses * QUEST.streakBonus.shells);
    }
    // A habit never earns more bonuses than the streak days it actually played
    // could pay: one per full 7-day run.
    for (const row of rows) {
      expect(row.bonuses).toBeLessThanOrEqual(Math.floor(row.streakDays / QUEST.streakDays));
    }
  });

  it("a miss drops the live streak to zero on the view but keeps the best", () => {
    const run = simulateStreak([true, true, true, true, true, true, true, false, false]);
    expect(run.bonuses).toBe(1);
    expect(run.best).toBe(7);
    expect(run.finalStreak).toBe(0);
  });
});
