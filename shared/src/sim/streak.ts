import { advanceStreak, QUEST, type QuestStreak } from "../quests";
import { createRng, type Rng } from "../rng";

// Streak fairness model (Backlog B-27, ADR-0430). The daily streak pays its
// bonus on every 7th consecutive day with all three dailies claimed
// (`advanceStreak`, `QUEST.streakDays`, `QUEST.streakBonus`). This simulates
// common play patterns over eight weeks and measures what one missed day
// costs, then the same patterns with a grace day (one missed day per cycle is
// forgiven). Deterministic per seed; nothing in the game imports it.

export type StreakPatternId =
  | "perfect"
  | "miss-weekly"
  | "miss-every-4th"
  | "miss-three-straight"
  | "alternate"
  | "random-half"
  | "random-80";

export const STREAK_PATTERNS: readonly StreakPatternId[] = [
  "perfect",
  "miss-weekly",
  "miss-every-4th",
  "miss-three-straight",
  "alternate",
  "random-half",
  "random-80",
];

export interface StreakSimOptions {
  seed?: string;
  days?: number;
  pattern?: StreakPatternId;
  /** Missed days forgiven per 7-day cycle (0 = the live rule, no grace). */
  graceDays?: number;
}

export interface StreakSummary {
  pattern: StreakPatternId;
  days: number;
  graceDays: number;
  activeDays: number;
  /** Week-by-week: days with all three dailies claimed. */
  completeDays: number;
  /** Streak bonuses earned (every 7th streak day). */
  bonuses: number;
  bonusShells: number;
  bonusXp: number;
  longestStreak: number;
  /** Most streak-days of progress one miss wiped out (0..6). */
  worstLossOnMiss: number;
  /** Misses that broke a live streak. */
  resets: number;
  /** Grace days actually used. */
  graceUsed: number;
  /** The day (0-based) of the first bonus, or null. */
  firstBonusDay: number | null;
  /** Bonus Shells per completed day. */
  shellsPerCompleteDay: number;
}

function patternDays(pattern: StreakPatternId, days: number, rng: Rng): boolean[] {
  const out: boolean[] = [];
  for (let day = 0; day < days; day++) {
    let done = true;
    switch (pattern) {
      case "perfect":
        done = true;
        break;
      case "miss-weekly":
        done = day % 7 !== 6;
        break;
      case "miss-every-4th":
        done = day % 4 !== 3;
        break;
      case "miss-three-straight":
        done = !((day >= 9 && day <= 11) || (day >= 29 && day <= 31));
        break;
      case "alternate":
        done = day % 2 === 0;
        break;
      case "random-half":
        done = rng.nextFloat() < 0.5;
        break;
      case "random-80":
        done = rng.nextFloat() < 0.8;
        break;
    }
    out.push(done);
  }
  return out;
}

/** Runs one streak pattern. Same seed + options, same summary. */
export function simulateStreak(options: StreakSimOptions = {}): StreakSummary {
  const seed = options.seed ?? "sim:streak:v1";
  const days = Math.max(1, Math.floor(options.days ?? 56));
  const pattern = options.pattern ?? "perfect";
  const graceDays = Math.max(0, Math.floor(options.graceDays ?? 0));
  const rng = createRng(seed);
  const plan = patternDays(pattern, days, rng);

  let streak: QuestStreak | null = null;
  let graceLeft = graceDays;
  let bonuses = 0;
  let resets = 0;
  let worstLoss = 0;
  let graceUsed = 0;
  let completeDays = 0;
  let longest = 0;
  let firstBonusDay: number | null = null;

  for (let day = 0; day < days; day++) {
    const done = plan[day] === true;
    if (done) {
      // A real completion after a gap of more than one day restarts the streak.
      if (streak && streak.lastDay !== null && streak.lastDay !== day - 1) {
        streak = null;
      }
      const next = advanceStreak(streak, day);
      if (next.bonus) {
        bonuses += 1;
        if (firstBonusDay === null) {
          firstBonusDay = day;
        }
        graceLeft = graceDays;
      }
      streak = { current: next.current, best: next.best, lastDay: next.lastDay };
      longest = Math.max(longest, streak.current);
      completeDays += 1;
    } else if (graceLeft > 0 && streak && streak.lastDay === day - 1) {
      // One forgiven miss keeps the streak alive and still counts toward a bonus.
      const next = advanceStreak(streak, day);
      graceLeft -= 1;
      graceUsed += 1;
      if (next.bonus) {
        bonuses += 1;
        if (firstBonusDay === null) {
          firstBonusDay = day;
        }
        graceLeft = graceDays;
      }
      streak = { current: next.current, best: next.best, lastDay: next.lastDay };
      longest = Math.max(longest, streak.current);
    } else if (streak && streak.lastDay === day - 1) {
      // A real miss: the live streak resets, its progress is lost.
      resets += 1;
      worstLoss = Math.max(worstLoss, Math.min(QUEST.streakDays - 1, streak.current));
      streak = { current: 0, best: streak.best, lastDay: streak.lastDay };
      graceLeft = graceDays;
    }
  }

  return {
    pattern,
    days,
    graceDays,
    activeDays: completeDays,
    completeDays,
    bonuses,
    bonusShells: bonuses * QUEST.streakBonus.shells,
    bonusXp: bonuses * QUEST.streakBonus.xp,
    longestStreak: Math.max(longest, streak?.best ?? 0),
    worstLossOnMiss: worstLoss,
    resets,
    graceUsed,
    firstBonusDay,
    shellsPerCompleteDay:
      completeDays > 0 ? (bonuses * QUEST.streakBonus.shells) / completeDays : 0,
  };
}

export interface StreakComparisonRow {
  pattern: StreakPatternId;
  /** Live rule: no grace. */
  noGrace: { bonuses: number; bonusShells: number; resets: number; worstLoss: number };
  /** One missed day per 7-day cycle forgiven. */
  oneGrace: { bonuses: number; bonusShells: number; resets: number; worstLoss: number };
  /** Absolute bonus Shells difference (grace minus live). */
  gainShells: number;
}

/** Compares the live streak rule with a one-day grace for every pattern. */
export function compareStreakPatterns(
  options: { seed?: string; days?: number } = {},
): StreakComparisonRow[] {
  const seed = options.seed ?? "sim:streak:v1";
  const days = options.days ?? 56;
  return STREAK_PATTERNS.map((pattern) => {
    const live = simulateStreak({ seed, days, pattern, graceDays: 0 });
    const grace = simulateStreak({ seed, days, pattern, graceDays: 1 });
    return {
      pattern,
      noGrace: {
        bonuses: live.bonuses,
        bonusShells: live.bonusShells,
        resets: live.resets,
        worstLoss: live.worstLossOnMiss,
      },
      oneGrace: {
        bonuses: grace.bonuses,
        bonusShells: grace.bonusShells,
        resets: grace.resets,
        worstLoss: grace.worstLossOnMiss,
      },
      gainShells: grace.bonusShells - live.bonusShells,
    };
  });
}
