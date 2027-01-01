import {
  ACTION_COSTS,
  BIOMES,
  type BiomeId,
  BLIGHT,
  ENCOUNTER,
  TRIBES,
  type TribeId,
} from "@wildweb/shared";
import {
  type CurrentTrailStep,
  currentTrailStep,
  type FeatureId,
  type TrailFacts,
  type TrailProgress,
  unlockedFeatures,
} from "./trail";

// The "Next step" bar (ADR-0124, design docs/design/onboarding-v2.md §7).
//
// `nextStep(state)` returns the single best thing to do now, as one short
// sentence and at most one button. It picks the first match in this order:
//   1. blocking: sign in -> pick a tribe -> hatch
//   2. the running trail's current step (trail.ts)
//   3. urgent: a den you guarded was taken, a creature can be tended, a quest
//      can be claimed, an egg is ready
//   4. here: a wild creature on this site, an unscouted den, the Blight
//   5. ambient: team resting, the nearest quest, a biome hint, a default
// It is never empty. Suggestions only name systems the player has unlocked.
// Pure: no DOM, no storage, no network. The panel draws the result (O9).

/** Player-facing words, one per idea (design doc §8.3). */
export const GLOSSARY = {
  wild: "wild creature",
  pulse: "this hour's wildlife",
  practice: "practice fight",
  map: "Map",
  denZoom: "Den",
  wilds: "the wilds",
  rest: "resting",
  tend: "Tend",
  energy: "energy",
} as const;

/** Words that must never reach the player (design doc §8.3 "Don't say"). */
export const BANNED_PLAYER_WORDS: readonly RegExp[] = [
  /\bspawns?\b/i,
  /world pulse/i,
  /\bslots?\b/i,
  /\bspar\b/i,
  /\bhub\b/i,
  /\bclose\b/i,
  /deep wilds/i,
  /untamed wilds/i,
  /\bKO\b/,
  /\bUTC\b/,
  /\bJSON\b/i,
  /\blocal\b/i,
  /\(\d+ energy\)/i,
  /\bheal\b/i,
];

export type NextStepTier = "blocking" | "trail" | "urgent" | "here" | "ambient";

/** What the button does. The panel maps each kind to a handler. */
export type NextStepActionKind =
  | "sign-in"
  | "pick-tribe"
  | "hatch"
  | "catch"
  | "open-dex"
  | "scout"
  | "guard"
  | "open-map"
  | "open-team"
  | "train"
  | "open-quests"
  | "claim-quest"
  | "practice"
  | "challenge"
  | "tend"
  | "open-eggs"
  | "hatch-egg"
  | "open-blight"
  | "cleanse"
  | "open-battle-prep"
  | "breed"
  | "open-clans";

export interface NextStepAction {
  kind: NextStepActionKind;
  /** A verb, at most two words besides an object ("Catch", "Scout this den"). */
  label: string;
  /** Energy pips the action costs; 0 when free. Drawn as pips, never as text. */
  energy: number;
  /** False when the player lacks the energy for it now. */
  affordable: boolean;
}

/** Semantic icon names for the bar; G1 draws them. */
export type NextStepIcon =
  | "hello"
  | "tribe"
  | "egg"
  | "footprints"
  | "wild"
  | "dex"
  | "den"
  | "map"
  | "team"
  | "quest"
  | "rivals"
  | "tend"
  | "blight"
  | "breed"
  | "clan"
  | "rest"
  | "compass";

export interface NextStep {
  /** Stable id, e.g. "blocking:sign-in", "trail:first-steps:catch", "urgent:tend". */
  id: string;
  tier: NextStepTier;
  icon: NextStepIcon;
  /** One sentence for the bar. */
  text: string;
  /** One more line for the guide bubble when the bar is expanded. */
  detail: string | null;
  action: NextStepAction | null;
  /** 0-1 for a progress meter (the real-visit footprint meter), else null. */
  progress: number | null;
  /** Trail position when tier is "trail". */
  trail: { id: string; step: string; index: number; count: number; replay: boolean } | null;
}

/** The current tab, all from on-device state. No domain or URL is needed here. */
export interface SiteFacts {
  /** "none" when the tab is not a website (new tab, store page, settings). */
  kind: "none" | "website";
  biome: BiomeId | null;
  /** The real-visit rule (ADR-0043) is met for this site. */
  visitCredited: boolean;
  /** 0-1 toward the real visit, for the footprint meter. */
  visitProgress: number;
  /** The wild creature here this hour, if any. */
  wild: { name: string } | null;
  /** This site's den; null when the site has none (sensitive or unsupported). */
  den: { scouted: boolean; holder: TribeId | null } | null;
  /** The Blight sits on this site this hour. */
  blight: boolean;
}

export interface UrgentFacts {
  /** A den the player guarded was taken since they last looked. */
  denLost: boolean;
  /** A resting creature that can be tended now. */
  tendable: { name: string } | null;
  /** A finished quest waiting to be claimed. */
  claimableQuest: { title: string } | null;
  /** An egg that can hatch now. */
  eggReady: boolean;
}

export interface AmbientFacts {
  /** The unfinished daily quest closest to done. */
  quest: { title: string; progress: number; goal: number } | null;
  /** Every creature is resting: ms until the first is back. */
  teamBackInMs: number | null;
  /** A biome to visit for a type the player lacks. */
  biomeHint: { biome: BiomeId; typeName: string } | null;
}

export interface NextStepState {
  signedIn: boolean;
  tribe: TribeId | null;
  /** The starter's name, used by the guide (it speaks as the starter). */
  starterName: string | null;
  energy: number;
  /** A creature with an unspent training point, for the Team trail. */
  trainable: { name: string } | null;
  progress: TrailProgress;
  facts: TrailFacts;
  site: SiteFacts;
  urgent: UrgentFacts;
  ambient: AmbientFacts;
  /** The "Show everything" setting. */
  showEverything?: boolean;
}

const CATCH_COST = ENCOUNTER.catchCost;
const CLEANSE_COST = BLIGHT.cleanseCost;

function action(
  kind: NextStepActionKind,
  label: string,
  state: NextStepState,
  energy = 0,
): NextStepAction {
  return { kind, label, energy, affordable: state.energy >= energy };
}

function step(
  id: string,
  tier: NextStepTier,
  icon: NextStepIcon,
  text: string,
  act: NextStepAction | null,
  extra: Partial<Pick<NextStep, "detail" | "progress" | "trail">> = {},
): NextStep {
  return {
    id,
    tier,
    icon,
    text,
    action: act,
    detail: extra.detail ?? null,
    progress: extra.progress ?? null,
    trail: extra.trail ?? null,
  };
}

/** "2h 10m", "45m", "1m". Rounds up so "back in" is never early. */
export function formatWait(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) {
    return "any moment";
  }
  const minutes = Math.ceil(ms / 60_000);
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (h === 0) {
    return `${m}m`;
  }
  return m === 0 ? `${h}h` : `${h}h ${m}m`;
}

function clamp01(value: number): number {
  return Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0;
}

function starter(state: NextStepState): string {
  return state.starterName ?? "your starter";
}

function blocking(state: NextStepState): NextStep | null {
  if (!state.signedIn) {
    const biome = state.site.kind === "website" ? state.site.biome : null;
    return step(
      "blocking:sign-in",
      "blocking",
      "hello",
      biome
        ? `This site is a wild place: the ${BIOMES[biome].name}.`
        : "Every website is a wild place.",
      action("sign-in", "Start", state),
      { detail: "Sign in to find and catch the creatures that live here." },
    );
  }
  if (state.tribe === null) {
    return step(
      "blocking:tribe",
      "blocking",
      "tribe",
      "Pick your tribe. You stay in it for the whole season.",
      action("pick-tribe", "Pick a tribe", state),
    );
  }
  if (!state.facts.hatched) {
    return step(
      "blocking:hatch",
      "blocking",
      "egg",
      "Your egg is ready. Tap it to hatch.",
      action("hatch", "Hatch", state),
    );
  }
  return null;
}

function openAnySite(id: string, current: CurrentTrailStep): NextStep {
  return step(
    id,
    "trail",
    "footprints",
    "Open any website you like. I'll wait here.",
    null,
    trailMeta(current),
  );
}

function trailMeta(current: CurrentTrailStep): Pick<NextStep, "trail"> {
  return {
    trail: {
      id: current.trail.id,
      step: current.step.id,
      index: current.index,
      count: current.count,
      replay: current.replay,
    },
  };
}

function trailStep(state: NextStepState, current: CurrentTrailStep): NextStep {
  const { site } = state;
  const id = `trail:${current.trail.id}:${current.step.id}`;
  const meta = trailMeta(current);
  const name = starter(state);
  switch (id) {
    case "trail:first-steps:catch": {
      if (site.kind === "none") {
        return openAnySite(id, current);
      }
      if (site.wild) {
        return step(
          id,
          "trail",
          "wild",
          `A wild ${site.wild.name} is here!`,
          action("catch", "Catch", state, CATCH_COST),
          { ...meta, detail: "Catch it and it joins your team." },
        );
      }
      if (!site.visitCredited) {
        return step(id, "trail", "footprints", "Something is rustling…", null, {
          ...meta,
          progress: clamp01(site.visitProgress),
          detail: "Stay on this page a moment. Something is coming.",
        });
      }
      return step(
        id,
        "trail",
        "footprints",
        "No wild creature here this hour. Try another website.",
        null,
        meta,
      );
    }
    case "trail:first-steps:dex":
      return step(
        id,
        "trail",
        "dex",
        "Your new friend is in your dex.",
        action("open-dex", "Open Dex", state),
        { ...meta, detail: "Every biome has its own kinds to find." },
      );
    case "trail:first-steps:scout":
      if (site.kind === "none") {
        return openAnySite(id, current);
      }
      if (site.den === null) {
        return step(id, "trail", "den", "This site has no den. Try another website.", null, meta);
      }
      return step(
        id,
        "trail",
        "den",
        "Every site has a den. Let's see who holds this one.",
        action("scout", "Scout this den", state, ACTION_COSTS.scout),
        meta,
      );
    case "trail:first-steps:guard":
      if (site.kind === "none" || site.den === null) {
        return openAnySite(id, current);
      }
      return step(
        id,
        "trail",
        "den",
        `Guard this den with ${name}.`,
        action("guard", `Guard with ${name}`, state, ACTION_COSTS.guard),
        { ...meta, detail: "Guarding claims it for your tribe. Watch the badge change colour." },
      );
    case "trail:first-steps:map": {
      const blocked =
        state.facts.guardBlockedHere && state.tribe !== null
          ? `${TRIBES[state.tribe].name} can't guard here. We'll take it back later.`
          : null;
      if (site.kind === "website" && !site.visitCredited) {
        return step(id, "trail", "footprints", "Stay on this page a moment…", null, {
          ...meta,
          progress: clamp01(site.visitProgress),
          detail: blocked ?? "Then we'll see this place on your map.",
        });
      }
      return step(
        id,
        "trail",
        "map",
        blocked ? "Your tribe's dens are on the map." : "Your den is on the map.",
        action("open-map", "See map", state),
        { ...meta, detail: blocked },
      );
    }
    case "trail:team:open":
      return step(
        id,
        "trail",
        "team",
        "Your team is growing. Come and meet them.",
        action("open-team", "Open Team", state),
        meta,
      );
    case "trail:team:train": {
      const who = state.trainable?.name ?? name;
      return step(
        id,
        "trail",
        "team",
        `${who} has a training point to spend.`,
        action("train", "Train", state),
        { ...meta, detail: "Each type is strong against some types and weak to others." },
      );
    }
    case "trail:quests:open":
      return step(
        id,
        "trail",
        "quest",
        "You have daily quests. Finish them for Shells.",
        action("open-quests", "Open Quests", state),
        meta,
      );
    case "trail:quests:claim":
      return state.urgent.claimableQuest
        ? step(
            id,
            "trail",
            "quest",
            `Quest done: ${state.urgent.claimableQuest.title}.`,
            action("claim-quest", "Claim", state),
            meta,
          )
        : step(
            id,
            "trail",
            "quest",
            "Finish a quest, then claim your Shells.",
            action("open-quests", "Open Quests", state),
            { ...meta, detail: "Keep a streak going for a bonus." },
          );
    case "trail:rivals:practice":
      return step(
        id,
        "trail",
        "rivals",
        "Try a practice fight first. It's free.",
        action("practice", "Practice", state),
        { ...meta, detail: "Nobody gets hurt in a practice fight." },
      );
    case "trail:rivals:challenge":
      return step(
        id,
        "trail",
        "rivals",
        "Ready? Challenge a den another tribe holds.",
        action("challenge", "Challenge", state, ACTION_COSTS.challenge),
        { ...meta, detail: "Creatures that lose rest for a while, then come back." },
      );
    case "trail:rivals:tend": {
      const who = state.urgent.tendable?.name ?? name;
      return step(
        id,
        "trail",
        "tend",
        `${who} is resting. Tend it to help it recover.`,
        state.urgent.tendable ? action("tend", "Tend", state) : null,
        meta,
      );
    }
    case "trail:eggs:open":
      return step(
        id,
        "trail",
        "egg",
        "You have an egg! See when it hatches.",
        action("open-eggs", "Open Eggs", state),
        meta,
      );
    case "trail:eggs:hatch":
      return state.urgent.eggReady
        ? step(
            id,
            "trail",
            "egg",
            "Your egg is ready to hatch.",
            action("hatch-egg", "Hatch", state),
            meta,
          )
        : step(id, "trail", "egg", "Your egg is warming up. Check back later.", null, meta);
    case "trail:blight:open":
      return step(
        id,
        "trail",
        "blight",
        "The Blight is spreading. See where it is.",
        action("open-blight", "Open Blight", state),
        meta,
      );
    case "trail:blight:cleanse":
      return site.kind === "website" && site.blight
        ? step(
            id,
            "trail",
            "blight",
            "The Blight is here. Cleanse it to push it back.",
            action("cleanse", "Cleanse", state, CLEANSE_COST),
            meta,
          )
        : step(id, "trail", "blight", "Find a site with the Blight and cleanse it.", null, meta);
    case "trail:battle-prep:open":
      return step(
        id,
        "trail",
        "rivals",
        "Get your team ready for the next fight.",
        action("open-battle-prep", "Battle prep", state),
        meta,
      );
    case "trail:battle-prep:loadout":
      return step(
        id,
        "trail",
        "rivals",
        `Pick the moves ${name} takes into battle.`,
        action("open-battle-prep", "Battle prep", state),
        meta,
      );
    case "trail:breeding:breed":
      return step(
        id,
        "trail",
        "breed",
        "Two of your creatures are ready to breed.",
        action("breed", "Breed", state),
        { ...meta, detail: "Their egg mixes both parents." },
      );
    case "trail:clans:open":
      return step(
        id,
        "trail",
        "clan",
        "Clans are small groups inside your tribe.",
        action("open-clans", "See clans", state),
        meta,
      );
    case "trail:clans:join":
      return step(
        id,
        "trail",
        "clan",
        "Join a clan, or start your own.",
        action("open-clans", "See clans", state),
        meta,
      );
    default:
      // A step added to trail.ts without copy here still shows something useful.
      return step(id, "trail", "compass", `Next: ${current.trail.name}.`, null, meta);
  }
}

function urgent(state: NextStepState, unlocked: ReadonlySet<FeatureId>): NextStep | null {
  const u = state.urgent;
  if (u.denLost && unlocked.has("map")) {
    return step(
      "urgent:den-lost",
      "urgent",
      "den",
      "One of your dens was taken.",
      action("open-map", "See map", state),
    );
  }
  if (u.tendable && unlocked.has("tend")) {
    return step(
      "urgent:tend",
      "urgent",
      "tend",
      `${u.tendable.name} can be tended now.`,
      action("tend", "Tend", state),
    );
  }
  if (u.claimableQuest && unlocked.has("quests")) {
    return step(
      "urgent:claim-quest",
      "urgent",
      "quest",
      `Quest done: ${u.claimableQuest.title}.`,
      action("claim-quest", "Claim", state),
    );
  }
  if (u.eggReady && unlocked.has("eggs")) {
    return step(
      "urgent:egg-ready",
      "urgent",
      "egg",
      "Your egg is ready to hatch.",
      action("hatch-egg", "Hatch", state),
    );
  }
  return null;
}

function here(state: NextStepState, unlocked: ReadonlySet<FeatureId>): NextStep | null {
  const { site } = state;
  if (site.kind !== "website" || !unlocked.has("here")) {
    return null;
  }
  if (site.wild) {
    return step(
      "here:wild",
      "here",
      "wild",
      `A wild ${site.wild.name} is here.`,
      action("catch", "Catch", state, CATCH_COST),
    );
  }
  if (site.den && !site.den.scouted) {
    return step(
      "here:scout",
      "here",
      "den",
      "Nobody has scouted this den yet.",
      action("scout", "Scout this den", state, ACTION_COSTS.scout),
    );
  }
  if (site.blight && unlocked.has("blight")) {
    return step(
      "here:blight",
      "here",
      "blight",
      "The Blight has reached this site.",
      action("cleanse", "Cleanse", state, CLEANSE_COST),
    );
  }
  return null;
}

function ambient(state: NextStepState, unlocked: ReadonlySet<FeatureId>): NextStep {
  const a = state.ambient;
  if (a.teamBackInMs !== null) {
    return step(
      "ambient:resting",
      "ambient",
      "rest",
      `Your team is resting: back in ${formatWait(a.teamBackInMs)}.`,
      null,
      { detail: "Browse as usual. You can still scout dens while they rest." },
    );
  }
  if (a.quest && unlocked.has("quests")) {
    return step(
      "ambient:quest",
      "ambient",
      "quest",
      `Next quest: ${a.quest.title} (${Math.min(a.quest.progress, a.quest.goal)}/${a.quest.goal}).`,
      action("open-quests", "Open Quests", state),
    );
  }
  if (a.biomeHint) {
    return step(
      "ambient:biome",
      "ambient",
      "compass",
      `Visit a ${BIOMES[a.biomeHint.biome].name} site to find ${a.biomeHint.typeName} creatures.`,
      null,
    );
  }
  return step(
    "ambient:browse",
    "ambient",
    "compass",
    "Browse as usual. Wild creatures wander in every hour.",
    null,
  );
}

/** The single best next step for this player state. Never null. */
export function nextStep(state: NextStepState): NextStep {
  const block = blocking(state);
  if (block) {
    return block;
  }
  const current = currentTrailStep(state.progress, state.facts);
  if (current) {
    return trailStep(state, current);
  }
  const unlocked = unlockedFeatures(state.progress, {
    showEverything: state.showEverything === true,
  });
  return urgent(state, unlocked) ?? here(state, unlocked) ?? ambient(state, unlocked);
}
