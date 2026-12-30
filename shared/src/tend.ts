import { KO_RECOVERY_MS } from "./constants";

// Tending a knocked-out creature (ADR-0036, amendment to the KO rule of ADR-0031).
// A KO still lasts KO_RECOVERY_MS (8h) and the creature always recovers on its
// own. While it rests, its owner may tend it once per hour; each tend takes
// `cutMs` off the remaining KO, at most `maxPerKo` tends per KO, so 8h becomes
// at least 6h. Tending costs no energy. The server is authoritative (migration
// 0010, tend_creature); these helpers only predict what it will allow so the
// side panel can show the right button and countdown. Changing a number here is
// a rule change: update supabase/migrations/0010 defaults and the Worker too.

export const TEND = {
  /** Time taken off the KO per tend. */
  cutMs: 30 * 60 * 1000,
  /** Tends allowed per KO (4 x 30 min = 2h off at most). */
  maxPerKo: 4,
  /** Minimum time between two tends of the same creature. */
  intervalMs: 60 * 60 * 1000,
} as const;

/** The shortest a KO can become with every tend used. */
export const MIN_TENDED_KO_MS = KO_RECOVERY_MS - TEND.cutMs * TEND.maxPerKo;

export interface TendableCreature {
  status: string;
  koUntil: string | null;
  /** Tends used on the current KO (reset by the server on a new KO). */
  koTends?: number | null;
  lastTendedAt?: string | null;
}

export type TendState =
  | { canTend: true; tendsLeft: number; reason?: undefined }
  | { canTend: false; reason: "not_ko"; tendsLeft: 0 }
  | { canTend: false; reason: "tend_cap"; tendsLeft: 0 }
  | { canTend: false; reason: "tend_cooldown"; tendsLeft: number; nextTendAt: number };

/** Whether the creature can be tended at `now`, mirroring tend_creature in SQL. */
export function tendStateAt(creature: TendableCreature, now: number): TendState {
  const until = creature.koUntil === null ? Number.NaN : Date.parse(creature.koUntil);
  if (creature.status !== "ko" || !Number.isFinite(until) || until <= now) {
    return { canTend: false, reason: "not_ko", tendsLeft: 0 };
  }
  const used = Math.max(0, Math.floor(creature.koTends ?? 0));
  const tendsLeft = Math.max(0, TEND.maxPerKo - used);
  if (tendsLeft === 0) {
    return { canTend: false, reason: "tend_cap", tendsLeft: 0 };
  }
  const last = creature.lastTendedAt ? Date.parse(creature.lastTendedAt) : Number.NaN;
  if (Number.isFinite(last) && now - last < TEND.intervalMs) {
    return {
      canTend: false,
      reason: "tend_cooldown",
      tendsLeft,
      nextTendAt: last + TEND.intervalMs,
    };
  }
  return { canTend: true, tendsLeft };
}

/** The KO end after one tend at `now` (never earlier than `now`). */
export function tendedKoUntil(koUntil: number, now: number): number {
  return Math.max(now, koUntil - TEND.cutMs);
}
