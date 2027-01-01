import {
  type AwardTarget,
  type CampMember,
  campAwards,
  type ProgressAward,
  type ProgressUpdate,
  progressAward,
  type XpSource,
} from "@wildweb/shared";
import type { CreatureRecord, GameRepository, ProgressRepository } from "./repository";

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

// Whole-team progression (cohesion audit #3, ADR-0140): partner XP events also
// pay camp XP to the rest of the healthy team through the same award_progress
// path (never a second grant to the partner: the camp list is built from the
// roster minus the partner and the awards are clamped once, in shared).

/** award_progress accepts at most this many awards per call (migration 0014). */
export const MAX_AWARDS_PER_CALL = 12;

export interface SquadXpOptions {
  /** Explicit amount, or undefined for the source's default. */
  amount?: GrantAmount | undefined;
  /** A creature this action just caught: on the roster already, but not at camp for it. */
  excludeIds?: readonly string[] | undefined;
  nowMs: number;
}

/**
 * Grants a partner XP event to the whole team (ADR-0140): the partner keeps
 * 100% through the usual `{ partner: true }` award, then every other healthy
 * team member earns 40% camp XP and KO'd members earn nothing until they
 * recover. The partner's award is applied first, so the database itself names
 * the partner and nobody is ever paid twice. Answers the partner's progress
 * update (or null). Best effort: a failure is reported to `onError` and never
 * fails the action that earned the XP.
 */
export async function grantSquadXpSafely(
  repository: Pick<GameRepository, "awardProgress" | "listCreatures">,
  userId: string,
  source: XpSource,
  options: SquadXpOptions,
  onError: () => void,
): Promise<ProgressUpdate | null> {
  try {
    const partnerAward = progressAward(
      { partner: true },
      source,
      typeof options.amount === "number" ? { xp: options.amount } : options.amount,
    );
    if (partnerAward.xp === 0 && partnerAward.tp === 0) {
      return null;
    }
    const [partnerUpdate] = await repository.awardProgress(userId, [partnerAward]);
    if (partnerUpdate === undefined) {
      return null;
    }
    const roster: CreatureRecord[] = await repository.listCreatures(userId);
    const awards = campAwards({
      roster: roster as CampMember[],
      partnerId: partnerUpdate.creatureId,
      partnerXp: partnerAward.xp,
      excludeIds: options.excludeIds,
      nowMs: options.nowMs,
    });
    for (let i = 0; i < awards.length; i += MAX_AWARDS_PER_CALL) {
      await repository.awardProgress(userId, awards.slice(i, i + MAX_AWARDS_PER_CALL));
    }
    return partnerUpdate;
  } catch {
    onError();
    return null;
  }
}
