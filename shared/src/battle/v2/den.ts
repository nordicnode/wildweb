import { DEN_DECAY_MS } from "../../constants";

// Den challenge lineup and fairness rules (ADR-0118, creature-depth 10.1 / 11.1 / 11.2).
// Pure helpers shared by the Worker and tests; migration 0027 repeats the warden
// ordering and level curve in SQL and a PGlite parity test pins the two together.

export const WARDEN = {
  /** At most three defenders fight per challenge (design 10.1, 14.2). */
  maxDefenders: 3,
  /** Two active slots per side, the rest is reserve. */
  activeSlots: 2,
  /** Den challenge soft sync: effective level = base + floor(level / divisor). */
  softSyncBase: 25,
  softSyncDivisor: 2,
  /** Accounts under this age fight den challenges at least at the newcomer floor. */
  newcomerAccountMs: 7 * 24 * 60 * 60 * 1000,
  newcomerMinLevel: 35,
} as const;

export interface WardenGuard {
  creatureId: string;
  level: number;
  /** ISO timestamp or epoch milliseconds the guard was posted. */
  postedAt: string | number;
}

function postedAtMs(value: string | number): number {
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : 0;
  }
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

/**
 * A guard's post freshness in basis points (10,000 at posting, 0 at 72 h),
 * using the same integer formula as migration 0027's warden_freshness_bp.
 */
export function wardenFreshnessBp(postedAt: string | number, nowMs: number): number {
  const elapsedMs = nowMs - postedAtMs(postedAt);
  const decayed = Math.floor((elapsedMs * 10_000) / DEN_DECAY_MS);
  return Math.max(0, Math.min(10_000, 10_000 - decayed));
}

/** Warden order score: post freshness x level (design 10.1, strongest first). */
export function wardenScore(guard: Pick<WardenGuard, "level" | "postedAt">, nowMs: number): number {
  return Math.max(0, Math.floor(guard.level)) * wardenFreshnessBp(guard.postedAt, nowMs);
}

/**
 * Active guards in warden order: post freshness x level, strongest first.
 * Ties go to the higher level, then the newer post, then creature id, so the
 * Worker and SQL always agree. Expired posts (72 h or older) are dropped.
 * Returns at most `max` (the top three defenders by default).
 */
export function wardenOrder<T extends WardenGuard>(
  guards: readonly T[],
  nowMs: number,
  max: number = WARDEN.maxDefenders,
): T[] {
  const active = guards.filter((guard) => {
    const posted = postedAtMs(guard.postedAt);
    return posted > nowMs - DEN_DECAY_MS;
  });
  const decorated = active.map((guard) => ({
    guard,
    score: wardenScore(guard, nowMs),
    posted: postedAtMs(guard.postedAt),
  }));
  decorated.sort(
    (a, b) =>
      b.score - a.score ||
      Math.max(0, Math.floor(b.guard.level)) - Math.max(0, Math.floor(a.guard.level)) ||
      b.posted - a.posted ||
      (a.guard.creatureId < b.guard.creatureId
        ? -1
        : a.guard.creatureId > b.guard.creatureId
          ? 1
          : 0),
  );
  return decorated.slice(0, Math.max(0, max)).map((entry) => entry.guard);
}

/** Den challenge soft sync level: 25 + floor(level / 2), clamped 1-50 (L10 -> 30, L50 -> 50). */
export function softSyncLevel(level: number): number {
  const l = Math.max(1, Math.min(50, Math.floor(Number.isFinite(level) ? level : 1)));
  return Math.min(50, WARDEN.softSyncBase + Math.floor(l / WARDEN.softSyncDivisor));
}

/**
 * Effective level for a den challenge: soft-synced, with the newcomer floor
 * (accounts under 7 days fight at least at level 35, design 11.2). The KO
 * softening in design 11.2 was not adopted: KO recovery stays 8 h.
 */
export function denChallengeLevel(level: number, accountAgeMs: number): number {
  const synced = softSyncLevel(level);
  if (Number.isFinite(accountAgeMs) && accountAgeMs < WARDEN.newcomerAccountMs) {
    return Math.max(synced, WARDEN.newcomerMinLevel);
  }
  return synced;
}

export interface Formation {
  active: string[];
  reserve: string[];
}

/**
 * Active pair + reserve for a squad: with no explicit pair the first two
 * creatures take the field; with a pair it must name exactly min(2, squad)
 * different creatures from the squad. Returns null for an invalid formation.
 */
export function resolveFormation(
  creatureIds: readonly string[],
  active?: readonly string[] | null,
): Formation | null {
  if (creatureIds.length < 1 || creatureIds.length > 3) {
    return null;
  }
  const fielded = Math.min(WARDEN.activeSlots, creatureIds.length);
  if (active === undefined || active === null) {
    return {
      active: creatureIds.slice(0, fielded),
      reserve: creatureIds.slice(fielded),
    };
  }
  if (active.length !== fielded || new Set(active).size !== active.length) {
    return null;
  }
  for (const id of active) {
    if (!creatureIds.includes(id)) {
      return null;
    }
  }
  return {
    active: [...active],
    reserve: creatureIds.filter((id) => !active.includes(id)),
  };
}
