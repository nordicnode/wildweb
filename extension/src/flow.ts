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
  return {
    ...me,
    profile: {
      ...me.profile,
      hatchedAt: me.profile.hatchedAt ?? creature.createdAt,
    },
    creatures: [creature, ...me.creatures.filter((existing) => existing.id !== creature.id)],
  };
}
