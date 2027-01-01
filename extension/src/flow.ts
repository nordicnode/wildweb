import type { Creature, MeResponse } from "./api";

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

/** Guard buttons shown on the site card. */
export const MAX_GUARD_CHOICES = 5;

/**
 * Which creatures get a Guard button: once catching grows the roster, listing all
 * of them would bury the card. Posted creatures come first (so a post can be
 * refreshed), then healthy ones by Guard stat; KO creatures last. Order is stable.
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
