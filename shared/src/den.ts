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

/** Guards fade this many times faster in a Blighted den (ADR-0110). */
export const BLIGHT_GUARD_DECAY_MULT = 1.5;

/** Extra fade, as milliseconds of posted-time to take off every guard post of a
 * Blighted den, for `elapsedMs` of real time: (1.5 - 1) x elapsed. */
export function blightGuardShiftMs(elapsedMs: number): number {
  if (!Number.isFinite(elapsedMs) || elapsedMs <= 0) {
    return 0;
  }
  return Math.round(elapsedMs * (BLIGHT_GUARD_DECAY_MULT - 1));
}

export function isGuardExpired(postedAt: number, now: number): boolean {
  return now - postedAt >= DEN_DECAY_MS;
}

/** A den's strength tier for the map snapshot (ADR-0104): 0 weak, 3 strong. */
export type DenTier = 0 | 1 | 2 | 3;

/**
 * Effective-strength lower bounds for tiers 1, 2 and 3 (ADR-0104). One fresh
 * guard (guard stat 4-6) reads as tier 1, two as tier 2, three as tier 3.
 * Migration 0020's den_snapshot repeats these numbers in SQL; a PGlite parity
 * test pins the two together.
 */
export const DEN_TIER_THRESHOLDS = [4, 9, 15] as const;

/** Explicit cap for GET /dens/snapshot (ADR-0121): top dens by strength, never silent. */
export const DEN_SNAPSHOT_LIMIT = 1000;

export function denTierAt(strength: number): DenTier {
  if (!Number.isFinite(strength) || strength < DEN_TIER_THRESHOLDS[0]) {
    return 0;
  }
  if (strength < DEN_TIER_THRESHOLDS[1]) {
    return 1;
  }
  if (strength < DEN_TIER_THRESHOLDS[2]) {
    return 2;
  }
  return 3;
}

export function isDenTier(value: unknown): value is DenTier {
  return value === 0 || value === 1 || value === 2 || value === 3;
}
