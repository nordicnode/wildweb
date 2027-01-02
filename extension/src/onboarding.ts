import { BIOMES, type BiomeId, TRIBE_IDS, TRIBES, type TribeId } from "@wildweb/shared";
import type { Nudge } from "./api";
import type { PanelStep } from "./flow";
import type { PanelKind } from "./platform";
import type { KeyValueStore } from "./session";

// The welcome flow (onboarding-v2 O8, ADR-0711): the old five-step intro
// overlay (ONBOARDING_STEPS) is retired. A new player meets an inline hello
// card in the panel, tribe cards that show the underdog bonus before
// the pick, and an egg they tap three times; the starter then speaks its
// first line. DOM-free so the flow is unit-tested; the panel and the Hub
// welcome page draw it.

/**
 * New version key for the welcome flow: the old `wildweb.onboarding` record
 * neither suppresses nor is read by the hello card, which shows once per
 * device until Start (or a signed-in step) marks it seen.
 */
export const WELCOME_KEY = "wildweb.welcome.v2";
export const WELCOME_VERSION = 2;

/** True when this device has not finished the hello card yet. */
export async function shouldShowWelcome(store: KeyValueStore): Promise<boolean> {
  try {
    const stored = (await store.get(WELCOME_KEY)) as { version?: unknown } | undefined;
    return !(typeof stored?.version === "number" && stored.version >= WELCOME_VERSION);
  } catch {
    return false;
  }
}

export async function markWelcomeSeen(store: KeyValueStore, now: number): Promise<void> {
  await store.set(WELCOME_KEY, { version: WELCOME_VERSION, seenAt: now });
}

export async function resetWelcome(store: KeyValueStore): Promise<void> {
  await store.remove(WELCOME_KEY);
}

/** The hello card's one line: the current site's biome, when there is one. */
export function helloLine(biomeName: string | null): string {
  return biomeName
    ? `This site is a wild place: the ${biomeName}.`
    : "Every website is a wild place.";
}

/**
 * The human check runs itself right after OAuth returns (or on reopening
 * mid-signup); the manual button only appears once that attempt has failed.
 * One automatic attempt per panel session, never a retry loop.
 */
export function autoSignupDue(options: {
  step: PanelStep;
  configured: boolean;
  attempted: boolean;
}): boolean {
  return options.step === "signup" && options.configured && !options.attempted;
}

/** Flavour only: the tribes play the same (onboarding-v2 §6.2). */
export const TRIBE_PERSONALITY: Record<TribeId, string> = {
  mossborn: "Patient, holds ground.",
  emberclaw: "Bold, strikes first.",
  tidewalkers: "Quick, goes everywhere.",
};

export interface TribeCard {
  id: TribeId;
  name: string;
  colour: string;
  personality: string;
  /** Members right now, from the server's nudge; null before it answers. */
  members: number | null;
  underdog: boolean;
  /** The bonus line, on underdog tribes' cards only, before the pick. */
  bonus: string | null;
}

/**
 * The three tribe cards. The underdog bonus is shown before the pick (it
 * used to be revealed after): +1 max energy while the tribe holds under a
 * quarter of held den strength (ADR-0160) — standings, not member counts.
 * Without standings no badge is invented.
 */
export function tribeCards(nudge: Nudge | null | undefined): TribeCard[] {
  return TRIBE_IDS.map((id) => {
    const underdog = nudge?.standings?.some((s) => s.tribe === id && s.underdog) ?? false;
    return {
      id,
      name: TRIBES[id].name,
      colour: TRIBES[id].colour,
      personality: TRIBE_PERSONALITY[id],
      members: nudge ? (nudge.counts[id] ?? 0) : null,
      underdog,
      bonus: underdog
        ? "Underdog right now: +1 max energy while this tribe holds under a quarter of the dens."
        : null,
    };
  });
}

/** Tap-to-hatch: the egg shakes and cracks over three taps. */
export const EGG_TAPS = 3;

export type EggTapStage = "whole" | "cracked" | "splitting" | "ready";

export function eggTapStage(taps: number): EggTapStage {
  if (taps >= EGG_TAPS) return "ready";
  if (taps === 2) return "splitting";
  if (taps === 1) return "cracked";
  return "whole";
}

export function nextEggTaps(taps: number): number {
  return Math.min(EGG_TAPS, Math.max(0, taps) + 1);
}

/** One strength line for the reveal, from the top two stats — no table. */
export function starterStrengthLine(rows: readonly { name: string; value: number }[]): string {
  const top = [...rows].sort((a, b) => b.value - a.value).slice(0, 2);
  const [first, second] = top;
  if (!first) return "Ready for its first trail.";
  if (!second) return `Strong ${first.name.toLowerCase()}.`;
  return `Strong ${first.name.toLowerCase()}, steady ${second.name.toLowerCase()}.`;
}

/** The starter is the guide: its first line, in a speech bubble. */
export function starterSpeech(name: string): string {
  return `Hi! I'm ${name}. Let's see what lives here.`;
}

/** How the welcome page names the way into the panel, per browser. */
export function welcomePinLine(kind: PanelKind): string {
  if (kind === "sidebar") return "Open Wildweb from the sidebar to begin.";
  if (kind === "side-panel") return "Pin Wildweb, then click it.";
  return "Click the Wildweb button in your toolbar to begin.";
}

export interface WelcomeSite {
  name: string;
  biome: BiomeId;
  biomeName: string;
  url: string;
  line: string;
}

/**
 * "Pick a site to start": three well-known sites, one per biome, so the
 * first panel opens on a real website. Plain links the player chooses to
 * open; nothing about them is stored or sent (ADR-0043).
 */
export const WELCOME_SITES: readonly WelcomeSite[] = [
  {
    name: "Wikipedia",
    biome: "highlands",
    biomeName: BIOMES.highlands.name,
    url: "https://en.wikipedia.org/",
    line: "Reference sites are the Highlands.",
  },
  {
    name: "BBC News",
    biome: "swamp",
    biomeName: BIOMES.swamp.name,
    url: "https://www.bbc.com/news",
    line: "News sites are the Swamp.",
  },
  {
    name: "YouTube",
    biome: "jungle",
    biomeName: BIOMES.jungle.name,
    url: "https://www.youtube.com/",
    line: "Video sites are the Jungle.",
  },
];
