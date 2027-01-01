import { advanceStreak, QUEST, type QuestStreak } from "../quests";
import { createRng, type Rng } from "../rng";

// Streak fairness model (Backlog B-27, ADR-0430 and ADR-0431). The daily
// streak pays its bonus every 7th completed day with all three dailies claimed
// (`advanceStreak`, `QUEST.streakDays`, `QUEST.streakBonus`). Over eight weeks
// of common play patterns it measures what a missed day costs under the old
// reset rule and under the live stamp card, where a missed day never resets
// the count. Deterministic per seed; nothing in the game imports it.

export type StreakPatternId =
  | "perfect"
  | "miss-weekly"
  | "miss-every-4th"
  | "miss-three-straight"
  | "alternate"
  | "random-half"
  | "random-80";

/** "stamp-card" is the live rule (ADR-0431); "legacy" resets on a missed day. */
export type StreakRule = "stamp-card" | "legacy";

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
  rule?: StreakRule;
}

export interface StreakSummary {
  pattern: StreakPatternId;
  rule: StreakRule;
  days: number;
  /** Days with all three dailies claimed. */
  completeDays: number;
  /** Streak bonuses earned. */
  bonuses: number;
  bonusShells: number;
  bonusXp: number;
  longestStreak: number;
  /** Most streak-days of progress one miss wiped out (0..6; 0 for the stamp card). */
  worstLossOnMiss: number;
  /** Misses that broke a live streak. */
  resets: number;
  /** Completed days on the card so far. */
  stamps: number;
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

function carry(next: QuestStreak & { bonus: boolean }): QuestStreak {
  return {
    current: next.current,
    best: next.best,
    lastDay: next.lastDay,
    ...(next.stamps === undefined ? {} : { stamps: next.stamps }),
  };
}

/** Runs one streak pattern. Same seed + options, same summary. */
export function simulateStreak(options: StreakSimOptions = {}): StreakSummary {
  const seed = options.seed ?? "sim:streak:v1";
  const days = Math.max(1, Math.floor(options.days ?? 56));
  const pattern = options.pattern ?? "perfect";
  const rule = options.rule ?? "stamp-card";
  const rng = createRng(seed);
  const plan = patternDays(pattern, days, rng);

  let streak: QuestStreak | null = null;
  let bonuses = 0;
  let resets = 0;
  let worstLoss = 0;
  let completeDays = 0;
  let longest = 0;
  let firstBonusDay: number | null = null;

  for (let day = 0; day < days; day++) {
    const done = plan[day] === true;
    if (done) {
      if (rule === "legacy" && streak && streak.lastDay !== null && streak.lastDay !== day - 1) {
        streak = null;
      }
      const next = advanceStreak(streak, day);
      if (next.bonus) {
        bonuses += 1;
        if (firstBonusDay === null) {
          firstBonusDay = day;
        }
      }
      streak = carry(next);
      longest = Math.max(longest, streak.current);
      completeDays += 1;
    } else if (rule === "legacy" && streak && streak.lastDay === day - 1) {
      // The legacy rule: a missed day wiped the run and its progress toward a bonus.
      resets += 1;
      worstLoss = Math.max(worstLoss, Math.min(QUEST.streakDays - 1, streak.current));
      streak = { current: 0, best: streak.best, lastDay: streak.lastDay };
    }
  }

  return {
    pattern,
    rule,
    days,
    completeDays,
    bonuses,
    bonusShells: bonuses * QUEST.streakBonus.shells,
    bonusXp: bonuses * QUEST.streakBonus.xp,
    longestStreak: Math.max(longest, streak?.best ?? 0),
    worstLossOnMiss: worstLoss,
    resets,
    stamps: streak?.stamps ?? 0,
    firstBonusDay,
    shellsPerCompleteDay:
      completeDays > 0 ? (bonuses * QUEST.streakBonus.shells) / completeDays : 0,
  };
}

export interface StreakComparisonRow {
  pattern: StreakPatternId;
  /** The rule before ADR-0431: a missed day reset the run. */
  legacy: { bonuses: number; bonusShells: number; resets: number; worstLoss: number };
  /** The live stamp card: a missed day never resets the count. */
  stampCard: { bonuses: number; bonusShells: number; resets: number; worstLoss: number };
  /** Absolute bonus Shells difference (stamp card minus legacy). */
  gainShells: number;
}

/** Compares the old reset rule with the live stamp card for every pattern. */
export function compareStreakPatterns(
  options: { seed?: string; days?: number } = {},
): StreakComparisonRow[] {
  const seed = options.seed ?? "sim:streak:v1";
  const days = options.days ?? 56;
  return STREAK_PATTERNS.map((pattern) => {
    const old = simulateStreak({ seed, days, pattern, rule: "legacy" });
    const now = simulateStreak({ seed, days, pattern, rule: "stamp-card" });
    return {
      pattern,
      legacy: {
        bonuses: old.bonuses,
        bonusShells: old.bonusShells,
        resets: old.resets,
        worstLoss: old.worstLossOnMiss,
      },
      stampCard: {
        bonuses: now.bonuses,
        bonusShells: now.bonusShells,
        resets: now.resets,
        worstLoss: now.worstLossOnMiss,
      },
      gainShells: now.bonusShells - old.bonusShells,
    };
  });
}
