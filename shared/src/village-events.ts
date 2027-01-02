import { BIOMES } from "./constants";
import { isWildDenKey } from "./den-key";
import { sha256Hex } from "./sha256";
import { TRADER } from "./trader";
import type { BiomeId, SpeciesId } from "./types";
import { villageFor, villageSeed } from "./village";
import { BUSTLE } from "./world/bustle";

// Village events (ADR-0543; living villages C10, docs/design/living-villages/
// reasons.md §4.4). A village's day is already written in data the server
// holds: its own seed (and patron, from village.ts), the UTC day in the World
// Pulse and the season. This module turns those into at most one event per
// village per UTC day (market day, patron's day, festival) and the effects it
// carries. Nothing here is stored per player: the same inputs give the same
// event on the device and on the Worker, and no new table or column exists.

export const VILLAGE_EVENT_KINDS = ["festival", "patrons-day", "market-day"] as const;

export type VillageEventKind = (typeof VILLAGE_EVENT_KINDS)[number];

export const VILLAGE_EVENTS = {
  /** One village in seven holds a market day on any UTC day. */
  marketDayEvery: 7,
  /** Patron's day falls when the village's own roll lands on the UTC weekday. */
  patronDayEvery: 7,
  /** Market day takes the Trader's Bazaar-landmark discount (10% off, extends ADR-0151). */
  marketDiscountBp: TRADER.bazaarDiscountBp,
  /** A market-day request pays half as much again (basis points, 150%). */
  marketRequestRewardBp: 15_000,
  /** Patron's day doubles the patron's catch edge to +20% (1.2x). */
  patronCatchFactor: 1.2,
  /** A festival adds one more forage roll on the village square. */
  festivalExtraForageRolls: 1,
  /** The pulse carries at most the day's three festival regions (ADR-0120). */
  maxFestivalRegions: BUSTLE.maxFestivals,
} as const;

/** The settlement sizes of ADR-0520 decision 3 (hamlet -> capital). */
export type VillageSize = "hamlet" | "village" | "town" | "city" | "capital";

/**
 * The size class the server can derive without the Charter: every chartered
 * site is at least a village (ADR-0520 decision 3) and every wild den key is a
 * hamlet, so a festival never leaks a rank onto a hashed key (ADR-0043).
 */
export function villageSizeForDenKey(denKey: string): VillageSize {
  return isWildDenKey(denKey) ? "hamlet" : "village";
}

export interface VillageEvent {
  kind: VillageEventKind;
  /** The UTC day index (00:00 to 24:00 UTC) the event lasts for. */
  day: number;
  /** The village's patron creature: the one patron's day favours. */
  patron: SpeciesId;
}

export interface VillageEventInput {
  /** The village seed: `villageSeed(denKey)` (already salted, never a domain). */
  seed: string;
  biome: BiomeId;
  patron: SpeciesId;
  /** Festival villages are at least village size; hamlets throw no festival. */
  size: VillageSize;
  /** The pulse day: its UTC day index and 32-hex day seed. */
  day: number;
  daySeed: string;
  /** The season number (`seasonAt(now).number`). */
  season: number;
  /** Regions the pulse says are holding a festival today. */
  festivals: readonly BiomeId[];
}

function seedByte(seed: string, index: number): number {
  const hex = seed.slice(index * 2, index * 2 + 2);
  const value = Number.parseInt(hex, 16);
  return Number.isFinite(value) ? value : 0;
}

/** UTC weekday of a day index: 0 Monday .. 6 Sunday (day 0 was a Thursday). */
export function eventWeekday(day: number): number {
  return (((day + 3) % 7) + 7) % 7;
}

/** The village's patron's-day roll: one of seven, fixed for the village's seed. */
export function patronsDayRoll(seed: string): number {
  return seedByte(seed, 0) % VILLAGE_EVENTS.patronDayEvery;
}

/** The village's market-day roll for one UTC day and season: 0 is market day. */
export function marketDayRoll(daySeed: string, season: number, seed: string): number {
  const hash = sha256Hex(`wildweb:village-event:market:v1:${daySeed}:${season}:${seed}`);
  return Number.parseInt(hash.slice(0, 8), 16) % VILLAGE_EVENTS.marketDayEvery;
}

/**
 * At most one event for a village on a UTC day. Precedence: a regional festival
 * first (it fills the square), then the village's patron's day, then market day.
 */
export function villageEventAt(input: VillageEventInput): VillageEvent | null {
  const { seed, biome, patron, size, day, daySeed, season, festivals } = input;
  if (size !== "hamlet" && festivals.includes(biome)) {
    return { kind: "festival", day, patron };
  }
  if (patronsDayRoll(seed) === eventWeekday(day)) {
    return { kind: "patrons-day", day, patron };
  }
  if (marketDayRoll(daySeed, season, seed) === 0) {
    return { kind: "market-day", day, patron };
  }
  return null;
}

/** The members of a World Pulse this module reads (state.day and state.festivals). */
export interface VillagePulseLike {
  state?: {
    day?: { index?: number; seed?: string } | undefined;
    festivals?: readonly BiomeId[] | undefined;
  };
}

export interface VillageEventSource {
  denKey: string;
  biome: BiomeId;
  size: VillageSize;
  season: number;
}

/** The event for a den key's village from the stored pulse (device and Worker alike). */
export function villageEventForPulse(
  pulse: VillagePulseLike | null | undefined,
  source: VillageEventSource,
): VillageEvent | null {
  const day = pulse?.state?.day;
  if (!day || typeof day.index !== "number" || typeof day.seed !== "string") {
    return null;
  }
  const village = villageFor(source.denKey, source.biome);
  return villageEventAt({
    seed: villageSeed(source.denKey),
    biome: source.biome,
    patron: village.patron,
    size: source.size,
    day: day.index,
    daySeed: day.seed,
    season: source.season,
    festivals: pulse?.state?.festivals ?? [],
  });
}

function isBiome(value: unknown): value is BiomeId {
  return typeof value === "string" && Object.hasOwn(BIOMES, value);
}

/** Validates the pulse's `festivals` list; null when absent or malformed. */
export function parsePulseFestivals(value: unknown): BiomeId[] | null {
  if (
    !Array.isArray(value) ||
    value.length === 0 ||
    value.length > VILLAGE_EVENTS.maxFestivalRegions
  ) {
    return null;
  }
  const out: BiomeId[] = [];
  for (const raw of value) {
    if (!isBiome(raw) || out.includes(raw)) {
      return null;
    }
    out.push(raw);
  }
  return out;
}

/** The Trader discount (basis points) a market day adds: 10% off, else 0. */
export function villageEventTraderDiscountBp(event: VillageEvent | null | undefined): number {
  return event?.kind === "market-day" ? VILLAGE_EVENTS.marketDiscountBp : 0;
}

/** Request reward multiplier in basis points: 150% on a market day, else 100%. */
export function villageEventRequestRewardBp(event: VillageEvent | null | undefined): number {
  return event?.kind === "market-day" ? VILLAGE_EVENTS.marketRequestRewardBp : 10_000;
}

/** Catch chance factor for a species: 1.2x for the patron on its day, else 1. */
export function villageEventCatchFactor(
  event: VillageEvent | null | undefined,
  speciesId: string,
): number {
  return event?.kind === "patrons-day" && speciesId === event.patron
    ? VILLAGE_EVENTS.patronCatchFactor
    : 1;
}

/** Forage rolls on a village today: one more on a festival, else 1. */
export function villageEventForageRolls(event: VillageEvent | null | undefined): number {
  return event?.kind === "festival" ? 1 + VILLAGE_EVENTS.festivalExtraForageRolls : 1;
}

/**
 * How an event crowds the village (people.md §2.3 activity modifiers): the
 * folk layer multiplies its square/market shares by these and renormalises.
 * A festival fills the square (x4) and doubles the market; market day doubles
 * the market; patron's day gathers folk in the square (x2, patron at the gate).
 */
export interface VillageEventCrowd {
  square: number;
  market: number;
}

export function villageEventCrowd(event: VillageEvent | null | undefined): VillageEventCrowd {
  switch (event?.kind) {
    case "festival":
      return { square: 4, market: 2 };
    case "market-day":
      return { square: 1, market: 2 };
    case "patrons-day":
      return { square: 2, market: 1 };
    default:
      return { square: 1, market: 1 };
  }
}

/** Plain-words name of an event kind. */
export function villageEventName(kind: VillageEventKind): string {
  switch (kind) {
    case "market-day":
      return "Market day";
    case "patrons-day":
      return "Patron's day";
    case "festival":
      return "Festival day";
  }
}

/** One plain-words line for the site card. */
export function villageEventLine(
  event: VillageEvent,
  names: { village: string; patron: string },
): string {
  switch (event.kind) {
    case "market-day":
      return `Market day in ${names.village}: the stalls are open and the Trader is 10% off here today.`;
    case "patrons-day":
      return `It\u2019s ${names.patron}\u2019s day in ${names.village}: ${names.patron} are easier to catch here today.`;
    case "festival":
      return `Festival day in ${names.village}: lanterns in the square and a bonus forage here today.`;
  }
}
