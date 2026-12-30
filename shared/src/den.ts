import { DEN_DECAY_MS } from "./constants";

// Scout egg roll (M2-2). Chance and the per-player daily cap are v0.1
// defaults; the cap is enforced in SQL and in the in-memory test repository.
export const SCOUT_EGG = {
  chance: 0.25,
  dailyCapPerPlayer: 1,
} as const;

export type GuardPost = {
  guardStat: number;
  postedAt: number;
};

/** One guard's contribution at `now`: full guard stat at posting, fading
 * linearly to zero over DEN_DECAY_MS (72h). */
export function guardContributionAt(guardStat: number, postedAt: number, now: number): number {
  if (!Number.isFinite(guardStat) || guardStat <= 0) {
    return 0;
  }
  const elapsed = now - postedAt;
  if (elapsed <= 0) {
    return guardStat;
  }
  const remaining = 1 - elapsed / DEN_DECAY_MS;
  return remaining <= 0 ? 0 : guardStat * remaining;
}

/** Effective den strength at `now`: the sum of each active guard's faded
 * contribution. Expired posts contribute zero and no longer count. */
export function denStrengthAt(posts: readonly GuardPost[], now: number): number {
  let total = 0;
  for (const post of posts) {
    total += guardContributionAt(post.guardStat, post.postedAt, now);
  }
  return total;
}

export function isGuardExpired(postedAt: number, now: number): boolean {
  return now - postedAt >= DEN_DECAY_MS;
}
