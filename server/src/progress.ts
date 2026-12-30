import {
  type AwardTarget,
  type ProgressAward,
  type ProgressUpdate,
  progressAward,
  type XpSource,
} from "@wildweb/shared";
import type { ProgressRepository } from "./repository";

// Creature XP on the server (creature depth D2, ADR-0040). The shared
// `grantXp(creature, source, amount)` is the pure preview; this is the Worker
// path that actually changes stored XP/TP, through award_progress (migration
// 0014). Quests (L4) and any later reward source call this after the action
// that earned the XP has been validated and applied.

/** Which creature gets the XP: its id, `{ creatureId }`, or `{ partner: true }` (starter, else oldest). */
export type GrantTarget = string | AwardTarget;

/** XP alone (a number), or XP and TP. Omitted: the source's default (scout 10, battleWin 40 + 1 TP...). */
export type GrantAmount = number | { xp?: number; tp?: number };

function toTarget(creature: GrantTarget): AwardTarget {
  return typeof creature === "string" ? { creatureId: creature } : creature;
}

/** The award `grantXp` would send, clamped to 0-200 XP and 0-3 TP. */
export function buildGrant(
  creature: GrantTarget,
  source: XpSource,
  amount?: GrantAmount,
): ProgressAward {
  return progressAward(
    toTarget(creature),
    source,
    typeof amount === "number" ? { xp: amount } : amount,
  );
}

/**
 * Grants XP (and optionally TP) to one creature and answers its progress after
 * the award (XP, unspent TP, level), or null when the creature does not exist
 * or the award was empty. Server-authoritative: amounts are clamped here and
 * again in Postgres (0-200 XP, 0-3 TP per grant, XP capped at level 50, TP at
 * 120 in all). Throws when the database call fails; use `grantXpSafely` where
 * the XP is a bonus that must never fail the action that earned it.
 *
 *   await grantXp(repository, userId, { partner: true }, "quest", 60);
 *   await grantXp(repository, userId, creatureId, "quest", { xp: 120, tp: 1 });
 */
export async function grantXp(
  repository: Pick<ProgressRepository, "awardProgress">,
  userId: string,
  creature: GrantTarget,
  source: XpSource,
  amount?: GrantAmount,
): Promise<ProgressUpdate | null> {
  const award = buildGrant(creature, source, amount);
  if (award.xp === 0 && award.tp === 0) {
    return null;
  }
  const [update] = await repository.awardProgress(userId, [award]);
  return update ?? null;
}

/** Applies awards best effort: a failure is reported to `onError` and answers []. */
export async function awardSafely(
  repository: Pick<ProgressRepository, "awardProgress">,
  userId: string,
  awards: readonly ProgressAward[],
  onError: () => void,
): Promise<ProgressUpdate[]> {
  if (awards.length === 0) {
    return [];
  }
  try {
    return await repository.awardProgress(userId, awards);
  } catch {
    onError();
    return [];
  }
}

/** `grantXp` that never throws: answers null and calls `onError` when the award fails. */
export async function grantXpSafely(
  repository: Pick<ProgressRepository, "awardProgress">,
  userId: string,
  creature: GrantTarget,
  source: XpSource,
  amount: GrantAmount | undefined,
  onError: () => void,
): Promise<ProgressUpdate | null> {
  try {
    return await grantXp(repository, userId, creature, source, amount);
  } catch {
    onError();
    return null;
  }
}
