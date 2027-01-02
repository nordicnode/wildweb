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

// Den upgrades (ADR-0577, task #13): crafted fixtures have levels. One
// fixture stands on a den at a time, its strength fades over 72 hours like a
// guard post, and the hard cap below bounds what any den can add to daily
// yield (through the strength tier) and to weekly biome control.
export type DenUpgradeLevel = 1 | 2 | 3;

export interface DenUpgrade {
  level: DenUpgradeLevel;
  /** Extra guard strength at full fade. */
  strength: number;
  /** Hours the strength takes to fade to nothing. */
  hours: number;
}

export const DEN_UPGRADES: readonly DenUpgrade[] = [
  { level: 1, strength: 4, hours: 72 },
  { level: 2, strength: 7, hours: 72 },
  { level: 3, strength: 10, hours: 72 },
];

/** Most strength one den fixture can ever add (ADR-0577). */
export const DEN_UPGRADE_MAX_STRENGTH = 10;

export function denUpgradeAt(level: number): DenUpgrade | undefined {
  return DEN_UPGRADES.find((upgrade) => upgrade.level === level);
}

export function isDenUpgradeLevel(value: unknown): value is DenUpgradeLevel {
  return value === 1 || value === 2 || value === 3;
}

/** A fixture's strength at `now`: capped, fading linearly over its life. */
export function fixtureStrengthAt(level: number, placedAt: number, now: number): number {
  if (!Number.isFinite(level) || level < 1) {
    return 0;
  }
  const upgrade = denUpgradeAt(Math.min(3, Math.floor(level)));
  if (!upgrade) {
    return 0;
  }
  const strength = Math.min(DEN_UPGRADE_MAX_STRENGTH, upgrade.strength);
  const elapsed = now - placedAt;
  if (elapsed <= 0) {
    return strength;
  }
  const remaining = 1 - elapsed / (upgrade.hours * 3_600_000);
  return remaining <= 0 ? 0 : strength * remaining;
}

/**
 * Whether a fixture of `level` may be placed over `standing`: upgrading or
 * refreshing the same level is fine, downgrading a standing fixture is not
 * (a tribemate cannot grief a Grand Ward away with a cheap Ward Stone).
 */
export function canPlaceDenUpgrade(
  standing: { level: number; expiresAt: number } | null,
  level: number,
  now: number,
): boolean {
  if (!isDenUpgradeLevel(level)) {
    return false;
  }
  if (!standing || standing.expiresAt <= now) {
    return true;
  }
  return level >= standing.level;
}
