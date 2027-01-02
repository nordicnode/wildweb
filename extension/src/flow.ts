import type { Creature, GuardResult, MeResponse, ScoutResult } from "./api";

export type PanelStep = "signed-out" | "signup" | "tribe" | "hatch" | "home";

export function resolveStep(me: MeResponse | null): PanelStep {
  if (!me) {
    return "signed-out";
  }
  if (!me.profile) {
    return "signup";
  }
  if (!me.profile.tribeId) {
    return "tribe";
  }
  if (!me.profile.hatchedAt) {
    return "hatch";
  }
  return "home";
}

export function applyHatch(me: MeResponse | null, creature: Creature): MeResponse | null {
  if (!me?.profile) {
    return me;
  }
  const hatchedAt = me.profile.hatchedAt ?? creature.createdAt;
  // Hatching makes the guaranteed first wild creature ready (ADR-0127) until
  // the first wild catch happens; without this the next site shows no spawn
  // until a later /me (issue #229).
  const firstWildReady =
    me.firstWildReady ?? (hatchedAt !== null && (me.profile.firstCatchAt ?? null) === null);
  return {
    ...me,
    profile: {
      ...me.profile,
      hatchedAt,
    },
    creatures: [creature, ...me.creatures.filter((existing) => existing.id !== creature.id)],
    firstWildReady,
  };
}

/** Rows in the Guard picker (O7), capped like the challenge picker. */
export const MAX_GUARD_CHOICES = 12;

/**
 * Which creatures the Guard picker lists: once catching grows the roster,
 * listing all of them would bury the card. Posted creatures come first (so a
 * post can be refreshed), then healthy ones by Guard stat; resting ones last,
 * with their timer. Order is stable.
 */
export function guardChoices(creatures: readonly Creature[], max = MAX_GUARD_CHOICES): Creature[] {
  const rank = (c: Creature) => (c.status === "posted" ? 0 : c.status === "ko" ? 2 : 1);
  return creatures
    .map((creature, index) => ({ creature, index }))
    .sort(
      (a, b) =>
        rank(a.creature) - rank(b.creature) ||
        b.creature.stats.guard - a.creature.stats.guard ||
        a.index - b.index,
    )
    .slice(0, max)
    .map((entry) => entry.creature);
}

/**
 * The den view after guarding, built from the guard answer itself (ADR-0713).
 * The panel used to re-scout here, silently charging a second action's energy
 * (and rolling scout rewards) just to refresh the card. Older servers omit
 * `guards`; then merge the new post into the last scout of the same den.
 */
export function scoutAfterGuard(prev: ScoutResult | null, result: GuardResult): ScoutResult {
  const denKey = result.denKey ?? result.domain;
  const sameDen = prev && prev.domain === denKey ? prev : null;
  const rawGuards =
    result.guards ??
    (sameDen
      ? [...sameDen.guards.filter((g) => g.creatureId !== result.guard.creatureId), result.guard]
      : [result.guard]);
  // Den story (ADR-0710): keep "Guarded by ..." names and the story line
  // after guarding; older servers omit them, so fall back to the last scout
  // of the same den.
  const prevNames = new Map(
    (sameDen?.guards ?? []).map((g) => [g.creatureId, g.playerName ?? null]),
  );
  const guards = rawGuards.map((g) => {
    const prevName = prevNames.get(g.creatureId);
    return g.playerName == null && prevName ? { ...g, playerName: prevName } : g;
  });
  return {
    domain: denKey,
    denKey,
    biome: result.biome,
    ownerTribe: result.ownerTribe,
    strength: result.strength,
    flipCount: result.flipCount ?? sameDen?.flipCount ?? null,
    flippedAt: result.flippedAt ?? sameDen?.flippedAt ?? null,
    guards,
    // Guarding never finds an egg; only scouting rolls one.
    egg: null,
    energy: result.energy,
    energyUpdatedAt: result.energyUpdatedAt,
  };
}
