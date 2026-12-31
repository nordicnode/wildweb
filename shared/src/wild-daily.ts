import { createRng } from "./rng";

// Soft daily cap on the deep wilds (ADR-0043). Browsing lots of new long-tail
// sites in one day keeps paying off, just less and less, so that inventing or
// mass-opening sites is not worth it while normal browsing never notices.
//
// - On the device: the first `fullOddsSites` NEW wild sites a player really visits
//   in a UTC day get full spawn odds; after that each new site's spawn shows with
//   `wildOddsFactor(ordinal)` (never zero). Curated sites and revisits do not count
//   and keep full odds. The device keeps a count, not a list of domains.
// - On the server: every verified wild-site action (scout, guard, catch, challenge,
//   cleanse) is counted per player per UTC day (a number, no site). Past
//   `fullOddsActions` the rewards the server decides (scout egg chance, catch
//   success) are scaled by `wildOddsFactor(count)` too. The map always reveals.

export const WILD_DAILY = {
  /** New wild sites per UTC day with full spawn odds (on the device). */
  fullOddsSites: 60,
  /** Verified wild actions per UTC day with full rewards (on the server). */
  fullOddsActions: 60,
  /** The taper never goes below this factor. */
  minFactor: 0.2,
  /** Seconds a page must be in the foreground, fully loaded, to count as a real visit. */
  dwellSeconds: 20,
} as const;

/**
 * Odds factor for the n-th new site (or verified action) of the day, 1-based:
 * 1 up to the cap, then cap/n (so the 120th is half odds), floored at minFactor.
 */
export function wildOddsFactor(ordinal: number, cap: number = WILD_DAILY.fullOddsSites): number {
  if (!Number.isFinite(ordinal) || ordinal <= cap) {
    return 1;
  }
  return Math.max(WILD_DAILY.minFactor, cap / ordinal);
}

/** The UTC day of a timestamp as YYYY-MM-DD. */
export function utcDay(nowMs: number): string {
  return new Date(nowMs).toISOString().slice(0, 10);
}

/**
 * Whether a spawn the device rolled is shown under the taper: a second roll seeded
 * by the player, site key and hour, so the answer is stable within the hour.
 * Factor 1 always shows. The server never applies this (it can only shrink what an
 * honest client shows), so every spawn the device shows is one the server accepts.
 */
export function taperKeepsSpawn(
  playerId: string,
  siteKey: string,
  slot: number,
  factor: number,
): boolean {
  if (factor >= 1) {
    return true;
  }
  return createRng(`taper:v1:${playerId}:${siteKey}:${slot}`).nextFloat() < factor;
}
