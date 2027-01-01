// Backlog B-01 (ADR-0300): the one Next step a player always has.
//
// Design doc: docs/design/onboarding-v2.md §7. A pure function over live
// account facts picks the single first match in this order — blocking, the
// active trail step, urgent, here, ambient — and returns it as plain words
// with one button. No DOM, no fetching, no storage: the panel and the Hub
// header both render whatever this returns, so the two can never disagree.
//
// Nothing here holds browsing data: counts, booleans, a tribe name, a biome
// name and one clock value (ADR-0043).

import { FIRST_TRAIL_STEPS, type FirstTrailStep, firstTrailStepBit } from "./onboarding";

/** Where the action happens; the UI maps this to a tab or surface. */
export type NextStepTarget =
  "sign_in" | "tribe" | "team" | "here" | "quests" | "map" | "trader" | "log";

/** Which band of §7 the step came from. */
export type NextStepBand = "blocking" | "trail" | "urgent" | "here" | "ambient";

export type NextStepKind =
  | "sign_in"
  | "pick_tribe"
  | "hatch"
  | "trail_catch"
  | "trail_dex"
  | "trail_scout"
  | "trail_guard"
  | "trail_map"
  | "den_taken"
  | "tend"
  | "egg_ready"
  | "claim_quest"
  | "wild_here"
  | "unscouted_den"
  | "blight_here"
  | "visit_trader"
  | "read_log"
  | "resting"
  | "visit_biome"
  | "scout_site";

export interface NextStep {
  kind: NextStepKind;
  band: NextStepBand;
  /** One plain sentence for the bar. */
  line: string;
  /** Short button label. */
  action: string;
  target: NextStepTarget;
}

/** The live account facts the model reads. Everything is optional-shaped data a caller already has. */
export interface NextStepState {
  signedIn: boolean;
  /** The picked tribe's plain name, or null before the pick. */
  tribe: string | null;
  /** The starter egg: hatched or not, and the creature's name once it is. */
  starter: { hatched: boolean; name: string | null };
  /** The tutorial record (profiles.trail_*, migration 0061). */
  trail: { steps: number; skippedAt: string | null; showEverything: boolean };
  /** Dens around the player right now. */
  dens: {
    /** Dens the player holds. */
    held: number;
    /** True when a den the player guarded has been taken by another tribe. */
    guardedTaken: boolean;
    /** True when the current site's den has not been scouted yet. */
    unscoutedHere: boolean;
    /** False when an enemy holds the current site's den, so guarding is not offered. */
    canGuardHere: boolean;
  };
  /** The team's care state. */
  team: {
    /** Creatures that can be tended right now. */
    canTend: number;
    /** Eggs ready to hatch now. */
    eggsReady: number;
    /** When the resting team is back (epoch ms), or null when nobody is resting. */
    restingUntil: number | null;
  };
  /** Claimable quests right now. */
  quests: { claimable: number };
  /** What is on the current site. */
  here: { wildCreature: boolean; blight: boolean; biome: string | null };
  /** What the account has done so far (the first-session ledger). */
  progress: {
    densTaken: number;
    questsClaimed: number;
    traderVisited: boolean;
    logRead: boolean;
  };
  /** Now, epoch ms; only used for the resting line. */
  now: number;
}

/** "in 2h 10m", "in 45m", "in under a minute". */
export function timeUntilLine(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) {
    return "any minute now";
  }
  const minutes = Math.round(ms / 60000);
  if (minutes < 1) {
    return "in under a minute";
  }
  if (minutes < 60) {
    return `in ${minutes}m`;
  }
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest === 0 ? `in ${hours}h` : `in ${hours}h ${rest}m`;
}

const STEP_LINES: Record<
  FirstTrailStep,
  { kind: NextStepKind; line: string; action: string; target: NextStepTarget }
> = {
  catch: {
    kind: "trail_catch",
    line: "A wild creature is rustling here.",
    action: "Catch",
    target: "here",
  },
  dex: {
    kind: "trail_dex",
    line: "Your new creatures are in the Dex.",
    action: "Open Dex",
    target: "team",
  },
  scout: {
    kind: "trail_scout",
    line: "Every site has a den. Let's see who holds this one.",
    action: "Scout",
    target: "here",
  },
  guard: {
    kind: "trail_guard",
    line: "This den is free. Guard it to claim it.",
    action: "Guard",
    target: "here",
  },
  map: { kind: "trail_map", line: "Your den is on the map.", action: "Open map", target: "map" },
};

/**
 * The First Trail's current step: the first one not done, skipping guarding
 * when an enemy holds the den here (the guide says so and moves on, §6.2).
 */
export function activeTrailStep(
  trail: { steps: number },
  canGuardHere: boolean,
): FirstTrailStep | null {
  for (const step of FIRST_TRAIL_STEPS) {
    if ((trail.steps & firstTrailStepBit(step)) !== 0) {
      continue;
    }
    if (step === "guard" && !canGuardHere) {
      continue;
    }
    return step;
  }
  return null;
}

/** True once the account has done each of the five first-session things. */
export function firstSessionComplete(state: NextStepState): boolean {
  return (
    state.starter.hatched &&
    state.progress.densTaken > 0 &&
    state.progress.questsClaimed > 0 &&
    state.progress.traderVisited &&
    state.progress.logRead
  );
}

/**
 * The single next action. Never empty: the last band always returns a
 * suggestion, so the bar is never blank (§7).
 */
export function nextStep(state: NextStepState): NextStep {
  if (!state.signedIn) {
    return {
      kind: "sign_in",
      band: "blocking",
      line: "Sign in to start your first trail.",
      action: "Sign in",
      target: "sign_in",
    };
  }
  if (state.tribe === null) {
    return {
      kind: "pick_tribe",
      band: "blocking",
      line: "Pick your tribe to begin.",
      action: "Pick a tribe",
      target: "tribe",
    };
  }
  if (!state.starter.hatched) {
    return {
      kind: "hatch",
      band: "blocking",
      line: "Tap the egg to hatch your starter.",
      action: "Hatch",
      target: "team",
    };
  }

  const tutorialRunning = state.trail.skippedAt === null && !state.trail.showEverything;
  if (tutorialRunning) {
    const step = activeTrailStep(state.trail, state.dens.canGuardHere);
    if (step !== null) {
      return { band: "trail", ...STEP_LINES[step] };
    }
  }

  if (state.dens.guardedTaken) {
    return {
      kind: "den_taken",
      band: "urgent",
      line: "Another tribe took the den you guarded.",
      action: "Scout it",
      target: "here",
    };
  }
  if (state.team.eggsReady > 0) {
    return {
      kind: "egg_ready",
      band: "urgent",
      line:
        state.team.eggsReady === 1
          ? "An egg is ready to hatch."
          : `${state.team.eggsReady} eggs are ready to hatch.`,
      action: "Hatch",
      target: "team",
    };
  }
  if (state.quests.claimable > 0) {
    return {
      kind: "claim_quest",
      band: "urgent",
      line:
        state.quests.claimable === 1
          ? "A quest is ready to claim."
          : `${state.quests.claimable} quests are ready to claim.`,
      action: "Claim",
      target: "quests",
    };
  }
  if (state.team.canTend > 0) {
    return {
      kind: "tend",
      band: "urgent",
      line:
        state.team.canTend === 1
          ? "A creature can be tended now."
          : `${state.team.canTend} creatures can be tended now.`,
      action: "Tend",
      target: "team",
    };
  }

  if (state.here.wildCreature) {
    return {
      kind: "wild_here",
      band: "here",
      line: "A wild creature is here.",
      action: "Catch",
      target: "here",
    };
  }
  if (state.here.blight) {
    return {
      kind: "blight_here",
      band: "here",
      line: "Blight is spreading on this site.",
      action: "Cleanse",
      target: "here",
    };
  }
  if (state.dens.unscoutedHere) {
    return {
      kind: "unscouted_den",
      band: "here",
      line: "This site has a den nobody has looked at yet.",
      action: "Scout",
      target: "here",
    };
  }

  if (state.progress.densTaken === 0) {
    return {
      kind: "scout_site",
      band: "ambient",
      line: "Scout your first site to find a den.",
      action: "Scout",
      target: "here",
    };
  }
  if (!state.progress.traderVisited) {
    return {
      kind: "visit_trader",
      band: "ambient",
      line: "The Trader sells tonics, lures and titles.",
      action: "Visit the Trader",
      target: "trader",
    };
  }
  if (!state.progress.logRead) {
    return {
      kind: "read_log",
      band: "ambient",
      line: "The Log says what happened while you were away.",
      action: "Open the Log",
      target: "log",
    };
  }
  if (state.team.restingUntil !== null && state.team.restingUntil > state.now) {
    return {
      kind: "resting",
      band: "ambient",
      line: `Your team is resting: back ${timeUntilLine(state.team.restingUntil - state.now)}.`,
      action: "Open map",
      target: "map",
    };
  }
  if (state.here.biome !== null) {
    return {
      kind: "visit_biome",
      band: "ambient",
      line: `Visit a ${state.here.biome} site to find more creatures.`,
      action: "Open map",
      target: "map",
    };
  }
  return {
    kind: "scout_site",
    band: "ambient",
    line: "Scout your first site to find a den.",
    action: "Scout",
    target: "here",
  };
}
