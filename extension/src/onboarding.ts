import { BIOME_ART, CREATURE_ART, TRIBE_ART } from "./art";
import type { KeyValueStore } from "./session";

// First-run guided intro in the side panel (ADR-0036). Shown once per device
// (flag in chrome.storage.local), skippable at any step, and re-opened from the
// "?" button. DOM-free so the flow is unit-tested; the panel draws it.

export const ONBOARDING_KEY = "wildweb.onboarding";
/** Bump to show a rewritten intro once more to players who saw an older one. */
export const ONBOARDING_VERSION = 1;

export interface OnboardingStep {
  id: string;
  title: string;
  body: string;
  /** Bundled pixel-art images shown above the text. */
  art: readonly string[];
  artKind: "biome" | "tribe" | "creature";
}

export const ONBOARDING_STEPS: readonly OnboardingStep[] = [
  {
    id: "world",
    title: "Every website is a wild place",
    body: "Wildweb turns the sites you visit into six biomes full of creatures. Nothing about your browsing leaves your device.",
    art: [BIOME_ART.jungle, BIOME_ART.reef],
    artKind: "biome",
  },
  {
    id: "tribe",
    title: "Join a tribe",
    body: "Pick one of three tribes for the season. Tribes hold dens on sites and work together.",
    art: [TRIBE_ART.mossborn, TRIBE_ART.emberclaw, TRIBE_ART.tidewalkers],
    artKind: "tribe",
  },
  {
    id: "starter",
    title: "Hatch your starter",
    body: "Your first creature hatches from an egg. Catch more as you browse: each site has its own wild ones.",
    art: [CREATURE_ART.bognewt, CREATURE_ART.glowmoth, CREATURE_ART["reef-puffer"]],
    artKind: "creature",
  },
  {
    id: "dens",
    title: "Scout, guard, challenge",
    body: "Scout a site's den, guard it with a creature, or challenge a den another tribe holds. Knocked-out creatures rest, then come back.",
    art: [CREATURE_ART["canopy-howler"], CREATURE_ART["highland-ibex"]],
    artKind: "creature",
  },
  {
    id: "hub",
    title: "Open the Hub",
    body: "The Hub shows your world map. Places you visit light up on it. Tap ? any time to see this again.",
    art: [BIOME_ART.highlands],
    artKind: "biome",
  },
];

export interface OnboardingState {
  open: boolean;
  step: number;
}

export function startOnboarding(): OnboardingState {
  return { open: true, step: 0 };
}

export function nextStep(state: OnboardingState): OnboardingState {
  if (!state.open) {
    return state;
  }
  return state.step >= ONBOARDING_STEPS.length - 1
    ? { open: false, step: state.step }
    : { open: true, step: state.step + 1 };
}

export function previousStep(state: OnboardingState): OnboardingState {
  return state.open ? { open: true, step: Math.max(0, state.step - 1) } : state;
}

export function closeOnboarding(state: OnboardingState): OnboardingState {
  return { open: false, step: state.step };
}

/** True when this device has not finished (or skipped) the current intro. */
export async function shouldShowOnboarding(store: KeyValueStore): Promise<boolean> {
  try {
    const stored = (await store.get(ONBOARDING_KEY)) as { version?: unknown } | undefined;
    return !(typeof stored?.version === "number" && stored.version >= ONBOARDING_VERSION);
  } catch {
    return false;
  }
}

/** Finishing or skipping both count as seen. */
export async function markOnboardingSeen(store: KeyValueStore, now: number): Promise<void> {
  await store.set(ONBOARDING_KEY, { version: ONBOARDING_VERSION, seenAt: now });
}

export async function resetOnboarding(store: KeyValueStore): Promise<void> {
  await store.remove(ONBOARDING_KEY);
}
