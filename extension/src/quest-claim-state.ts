// Applies a quest claim's answer to the panel's copy of the player (ADR-0251),
// so Shells, the claimed creature's XP and the unspent training points show
// up at once instead of waiting for the next refresh.
import type { MeResponse, QuestClaimResult } from "./api";

export function applyQuestClaim(me: MeResponse, result: QuestClaimResult): MeResponse {
  const profile = me.profile ? { ...me.profile, shells: result.shells } : me.profile;
  const progress = result.progress;
  const creatures = progress
    ? me.creatures.map((c) =>
        c.id === progress.creatureId
          ? { ...c, xp: progress.xp, tpUnspent: progress.tpUnspent }
          : c,
      )
    : me.creatures;
  return { ...me, profile, creatures };
}
