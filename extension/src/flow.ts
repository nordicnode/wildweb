import type { MeResponse } from "./api";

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
