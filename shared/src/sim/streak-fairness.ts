import { advanceStreak, QUEST, type QuestStreak } from "../quests";

// Streak fairness simulator (backlog B-27, ADR-0430). Drives the real streak
// rules (`advanceStreak` + `QUEST.streakDays` / `QUEST.streakBonus`) over a
// pattern of days where the player finished and claimed all three daily
// quests, and reports what the curve pays. Nothing here is called from shipped
// game code; tests and the ADR use it to see whether a missed day punishes a
// player out of proportion to the one day they missed.

export interface StreakRun {
  /** Days simulated. */
  days: number;
  /** Days on which a streak day was completed. */
  streakDays: number;
  /** Bonus days paid (every 7th streak day). */
  bonuses: number;
  bonusShells: number;
  bonusXp: number;
  bonusEggs: number;
  /** Longest streak reached. */
  best: number;
  /** Streak still live at the end of the run. */
  finalStreak: number;
}

/**
 * Runs one adherence pattern through the streak rules. `completed[i]` is true
 * when the player finished and claimed all three daily quests on day `i`.
 */
export function simulateStreak(completed: readonly boolean[]): StreakRun {
  let streak: QuestStreak | null = null;
  let bonuses = 0;
  for (let day = 0; day < completed.length; day++) {
    if (!completed[day]) {
      continue;
    }
    const next = advanceStreak(streak, day);
    if (next.bonus) {
      bonuses += 1;
    }
    streak = { current: next.current, best: next.best, lastDay: next.lastDay };
  }
  const live =
    streak && streak.lastDay !== null && streak.lastDay >= completed.length - 2
      ? streak.current
      : 0;
  const reward = QUEST.streakBonus;
  return {
    days: completed.length,
    streakDays: completed.filter(Boolean).length,
    bonuses,
    bonusShells: bonuses * reward.shells,
    bonusXp: bonuses * reward.xp,
    bonusEggs: bonuses * (reward.egg ? 1 : 0),
    best: streak?.best ?? 0,
    finalStreak: live,
  };
}

export type StreakHabitId =
  | "every-day"
  | "miss-every-7th"
  | "miss-every-10th"
  | "one-miss"
  | "two-misses"
  | "weekends-off"
  | "every-other-day";

export interface StreakHabit {
  id: StreakHabitId;
  label: string;
  /** Day indexes where the player does not finish the daily quests. */
  misses: (days: number) => number[];
}

export const STREAK_HABITS: readonly StreakHabit[] = [
  { id: "every-day", label: "Plays every day", misses: () => [] },
  { id: "one-miss", label: "Plays every day but one", misses: () => [13] },
  { id: "two-misses", label: "Plays every day but two", misses: () => [6, 20] },
  {
    id: "miss-every-7th",
    label: "Plays six days a week (misses every 7th day)",
    misses: (days) => range(days).filter((d) => (d + 1) % 7 === 0),
  },
  {
    id: "miss-every-10th",
    label: "Plays nine days in ten",
    misses: (days) => range(days).filter((d) => (d + 1) % 10 === 0),
  },
  {
    id: "weekends-off",
    label: "Skips two days a week",
    misses: (days) => range(days).filter((d) => d % 7 === 5 || d % 7 === 6),
  },
  {
    id: "every-other-day",
    label: "Plays every other day",
    misses: (days) => range(days).filter((d) => d % 2 === 1),
  },
];

function range(days: number): number[] {
  return Array.from({ length: days }, (_, i) => i);
}

/** The adherence pattern of a habit over `days` days. */
export function habitPattern(habit: StreakHabit, days: number): boolean[] {
  const misses = new Set(habit.misses(days));
  return range(days).map((day) => !misses.has(day));
}

export interface StreakHabitRow extends StreakRun {
  id: StreakHabitId;
  label: string;
  /** Bonuses paid as a share of what playing every day would pay. */
  shareOfPerfect: number;
  /** Bonus days lost compared with playing every day. */
  bonusesLost: number;
}

/** Every habit over `days` days, next to the every-day baseline. */
export function streakFairnessReport(days = 28): StreakHabitRow[] {
  const perfect = simulateStreak(habitPattern(STREAK_HABITS[0] as StreakHabit, days));
  return STREAK_HABITS.map((habit) => {
    const run = simulateStreak(habitPattern(habit, days));
    return {
      ...run,
      id: habit.id,
      label: habit.label,
      shareOfPerfect: perfect.bonuses === 0 ? 1 : run.bonuses / perfect.bonuses,
      bonusesLost: perfect.bonuses - run.bonuses,
    };
  });
}

/**
 * The most bonus days a single missed day can cost in a `days` window: the
 * every-day run with one rest day placed at each position, worst case kept.
 * A miss costs at most the one bonus the broken streak was building toward.
 */
export function worstSingleMissCost(days = 28): number {
  const perfect = simulateStreak(range(days).map(() => true)).bonuses;
  let worst = 0;
  for (let day = 0; day < days; day++) {
    const pattern = range(days).map((d) => d !== day);
    worst = Math.max(worst, perfect - simulateStreak(pattern).bonuses);
  }
  return worst;
}
