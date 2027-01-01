import { describe, expect, it } from "vitest";
import { advanceStreak, QUEST, type QuestStreak, streakView } from "../src/quests";

// Streak stamp card (ADR-0431, backlog B-27): the bonus counts completed
// streak days on a counter a missed day never resets, so every seven days
// played still pays. `current` and `best` are unchanged.

function playDays(days: readonly number[]): QuestStreak | null {
  let streak: QuestStreak | null = null;
  for (const day of days) {
    const next = advanceStreak(streak, day);
    streak = { current: next.current, best: next.best, lastDay: next.lastDay, stamps: next.stamps };
  }
  return streak;
}

function bonusesOver(days: readonly number[]): number {
  let streak: QuestStreak | null = null;
  let bonuses = 0;
  for (const day of days) {
    const next = advanceStreak(streak, day);
    if (next.bonus) {
      bonuses += 1;
    }
    streak = { current: next.current, best: next.best, lastDay: next.lastDay, stamps: next.stamps };
  }
  return bonuses;
}

describe("streak stamp card (ADR-0431)", () => {
  it("pays every 7 completed days, even when a day is missed between them", () => {
    // 24 of 28 days: a rest day every 7th day used to reset the count to zero.
    const days = Array.from({ length: 28 }, (_, d) => d).filter((d) => (d + 1) % 7 !== 0);
    expect(days).toHaveLength(24);
    expect(bonusesOver(days)).toBe(3);
  });

  it("a missed day never reduces the counter", () => {
    const play = playDays([0, 1, 2, 3]);
    expect(play?.stamps).toBe(4);
    // Day 4 is missed: the next streak day is day 5 and the counter goes on to 5.
    const after = advanceStreak(play, 5);
    expect(after.stamps).toBe(5);
    expect(after.current).toBe(1);
    expect(after.bonus).toBe(false);
    expect(after.best).toBe(4);
  });

  it("keeps every-day and one-miss players at the same bonuses", () => {
    expect(bonusesOver(Array.from({ length: 28 }, (_, d) => d))).toBe(4);
    const oneMiss = Array.from({ length: 28 }, (_, d) => d).filter((d) => d !== 13);
    expect(bonusesOver(oneMiss)).toBe(3);
  });

  it("the seventh completed day pays the real bonus and resets the counter", () => {
    let streak: QuestStreak | null = null;
    for (let day = 0; day < 7; day++) {
      const next = advanceStreak(streak, day);
      expect(next.bonus).toBe(day === QUEST.streakDays - 1);
      streak = {
        current: next.current,
        best: next.best,
        lastDay: next.lastDay,
        stamps: next.stamps,
      };
    }
    expect(streak?.stamps).toBe(7);
    expect(advanceStreak(streak, 9).bonus).toBe(false);
  });

  it("the same day twice never double counts", () => {
    const once = advanceStreak(null, 0);
    const twice = advanceStreak(
      { current: once.current, best: once.best, lastDay: once.lastDay, stamps: once.stamps },
      0,
    );
    expect(twice.stamps).toBe(1);
    expect(twice.bonus).toBe(false);
  });

  it("toBonus counts completed days, not the live run", () => {
    const fresh = streakView(null, 10);
    expect(fresh.toBonus).toBe(7);
    // Four stamps, then a missed day: three more completed days still pay.
    const four = playDays([0, 1, 2, 3]);
    expect(streakView(four, 8).toBonus).toBe(3);
    expect(streakView(four, 8).current).toBe(0);
    expect(streakView(four, 8).best).toBe(4);
  });
});
