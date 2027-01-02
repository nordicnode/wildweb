import {
  BLIGHT,
  ENCOUNTER,
  ENERGY,
  energyAt,
  formatKoRemaining,
  koStateAt,
  speciesName,
  type TendState,
  tendStateAt,
} from "@wildweb/shared";
import type { Creature, Profile } from "./api";
import type { KoWatchEntry } from "./notify";

// Empty and edge states for the side panel (ADR-0036), DOM-free for tests.

/** "14 min", "1h 5m", "40s". */
export function formatWait(ms: number): string {
  return formatKoRemaining(ms);
}

export interface EnergyStatus {
  energy: number;
  cap: number;
  /** Time until the next point, or null when full. */
  nextInMs: number | null;
  /** Time until full, or null when full. */
  fullInMs: number | null;
  text: string;
}

/** Energy right now (regen computed on the device, like the server) and when it refills. */
export function energyStatus(
  profile: Pick<Profile, "energy" | "energyUpdatedAt">,
  now: number,
  capBonus = 0,
): EnergyStatus {
  const updatedAt = Date.parse(profile.energyUpdatedAt);
  const base = Number.isFinite(updatedAt) ? updatedAt : now;
  const cap = ENERGY.cap + Math.max(0, capBonus);
  const energy = Math.min(cap, energyAt(profile.energy, base, now, cap));
  if (energy >= cap) {
    return { energy, cap, nextInMs: null, fullInMs: null, text: `Energy ${energy}/${cap} · full` };
  }
  const elapsed = Math.max(0, now - base);
  const nextInMs = ENERGY.regenMs - (elapsed % ENERGY.regenMs);
  const fullInMs = nextInMs + (cap - energy - 1) * ENERGY.regenMs;
  const text =
    energy === 0
      ? `Out of energy · +1 in ${formatWait(nextInMs)} · full in ${formatWait(fullInMs)}`
      : `Energy ${energy}/${cap} · +1 in ${formatWait(nextInMs)}`;
  return { energy, cap, nextInMs, fullInMs, text };
}

/**
 * The next hour on the player's own clock, e.g. "3 pm" (glossary §8.3).
 * Slots turn on the UTC hour, so in a half-hour zone (UTC+5:30 and kin)
 * the local time carries minutes — keep them ("6:30 pm") or the player
 * comes back half an hour early (task #22).
 */
export function nextHourText(now: number): string {
  const next = new Date(now + (ENCOUNTER.slotMs - (now % ENCOUNTER.slotMs)));
  const hour = next.getHours() % 12 === 0 ? 12 : next.getHours() % 12;
  const minutes = next.getMinutes();
  const clock = minutes === 0 ? `${hour}` : `${hour}:${String(minutes).padStart(2, "0")}`;
  return `${clock} ${next.getHours() < 12 ? "am" : "pm"}`;
}

/** Text for a site with no wild creature this hour. */
export function noSpawnText(now: number): string {
  const wait = ENCOUNTER.slotMs - (now % ENCOUNTER.slotMs);
  return `No wild creature here right now. Try another site, or come back at ${nextHourText(now)} (in ${formatWait(wait)}).`;
}

export interface RestingCreature {
  id: string;
  name: string;
  koRemainingMs: number;
  koUntil: number;
  tend: TendState;
}

/** How the panel names a creature (procedural genomes have their own names). */
export type NameOf = (creature: Creature) => string;

const speciesNameOf: NameOf = (creature) => speciesName(creature.speciesId);

/** KO'd creatures, soonest to recover first, with their tend state. */
export function restingCreatures(
  creatures: readonly Creature[],
  now: number,
  nameOf: NameOf = speciesNameOf,
): RestingCreature[] {
  const rows: RestingCreature[] = [];
  for (const creature of creatures) {
    const ko = koStateAt(creature.status, creature.koUntil, now);
    if (ko.status !== "ko" || ko.koUntil === null) {
      continue;
    }
    rows.push({
      id: creature.id,
      name: nameOf(creature),
      koRemainingMs: ko.koRemainingMs,
      koUntil: Date.parse(ko.koUntil),
      tend: tendStateAt(creature, now),
    });
  }
  return rows.sort((a, b) => a.koUntil - b.koUntil);
}

/** "(Blighted, 3 of 7 days tended)" or "Cleansed" for a creature card (ADR-0108). */
export function blightTraitText(
  creature: Pick<Creature, "blighted" | "cleansed" | "blightCareDays">,
  careDays: number = BLIGHT.careDays,
): string | null {
  if (creature.cleansed === true) {
    return "Cleansed";
  }
  if (creature.blighted === true) {
    const days = Math.max(0, Math.min(careDays, Math.floor(creature.blightCareDays ?? 0)));
    return `(Blighted, ${days} of ${careDays} days tended)`;
  }
  return null;
}

/** True when the player has creatures and every one of them is resting. */
export function allKnockedOut(creatures: readonly Creature[], now: number): boolean {
  return (
    creatures.length > 0 &&
    creatures.every((c) => koStateAt(c.status, c.koUntil, now).status === "ko")
  );
}

/** What a player can do while the whole team rests (nothing here needs a healthy creature). */
export const WHILE_THEY_REST: readonly { id: string; text: string }[] = [
  {
    id: "catch",
    text: "Catch wild creatures on the sites you visit. New catches can fight right away.",
  },
  { id: "scout", text: "Scout dens to see who holds them." },
  { id: "explore", text: "Explore: every new site lights up more of the Map." },
  { id: "dex", text: "Fill your Dex with new species." },
  { id: "tend", text: "Tend your team: tending takes 30 minutes off their rest." },
];

export function koWatchFrom(
  creatures: readonly Creature[],
  now: number,
  nameOf: NameOf = speciesNameOf,
): KoWatchEntry[] {
  return restingCreatures(creatures, now, nameOf).map((r) => ({
    id: r.id,
    name: r.name,
    koUntil: r.koUntil,
  }));
}

/**
 * Guards knocked out since the panel last looked (a challenge at their den), for
 * a "while you were away" line. `previouslyPosted` comes from local storage.
 */
export function knockedOutGuards(
  previouslyPosted: readonly string[],
  creatures: readonly Creature[],
  now: number,
  nameOf: NameOf = speciesNameOf,
): string[] {
  const before = new Set(previouslyPosted);
  return creatures
    .filter((c) => before.has(c.id) && koStateAt(c.status, c.koUntil, now).status === "ko")
    .map((c) => nameOf(c));
}

export function awayNotice(names: readonly string[]): string | null {
  if (names.length === 0) {
    return null;
  }
  if (names.length === 1) {
    return `While you were away, ${names[0]} lost a den fight. It's resting now.`;
  }
  return `While you were away, ${names.length} of your guards lost den fights. They're resting now.`;
}

/** Shown while this hour's World Pulse (ADR-0034) has not arrived yet, so no spawn can show. */
/** Shown on a site the player has not really visited yet (ADR-0043: ~20 s on a loaded page). */
export function settlingText(): string {
  return "Look around this page for a moment. Wild creatures show themselves once you've spent a little time here.";
}

/** Shown when the soft daily cap hid this hour's spawn on a new wild site (ADR-0043). */
export function quietWildsText(now: number): string {
  return `The wilds are quiet here today, after so many new sites. Try another site, or come back at ${nextHourText(now)}.`;
}

export function pulseWaitingText(): string {
  return "The hour has just turned. Wild creatures show up in a moment, usually within a minute.";
}
