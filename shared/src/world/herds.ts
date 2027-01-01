import { BIOMES } from "../constants";
import { type CreatureSpeciesId, speciesName } from "../creature-species";
import { SPAWN_TABLES } from "../encounter";
import type { BiomeId } from "../types";
import type { PulseAbundance } from "./abundance";

// Herd migrations (living world L5b, ADR-0185). Once an hour `world_tick()`
// (supabase/migrations/0064_world_stories.sql, a port of `stepHerds` below)
// moves herds between continents:
//
//  - Pressure: a species thinned out in its biome (abundance < 0.4) crosses to
//    its neighbour across the strait when that neighbour has less Blight, where
//    it spawns at weight 0.3 for 48 hours.
//  - Scheduled: three wide-ranging species move one biome per week along a
//    route seeded by the quest week seed.
//
// At most one active herd per species, carried in the pulse as
// `state.migrations: [{ species, from, to, until }]` (until = epoch ms).
// Only integer maths, so SQL and TypeScript cannot drift.

export const HERD_WEEK_MS = 7 * 24 * 60 * 60 * 1000;
export const HERD_HOUR_MS = 60 * 60 * 1000;

export const HERDS = {
  /** Pressure move when the home abundance (thousandths) is below this (0.4). */
  pressureBelow: 400,
  /** Spawn weight multiplier in the destination biome while the herd is there. */
  destinationWeight: 1.5,
  /** Spawn weight multiplier in the origin biome while the herd is away. */
  originWeight: 0.3,
  /** How long a pressure herd stays after it crosses. */
  durationHours: 48,
  /** Cap so the pulse stays small. */
  maxActive: 16,
} as const;

/** Vertical continent neighbours on the 3x2 grid: a herd crosses the strait. */
export const HERD_NEIGHBOURS: Readonly<Record<BiomeId, BiomeId>> = {
  swamp: "reef",
  reef: "swamp",
  bazaar: "jungle",
  jungle: "bazaar",
  caverns: "highlands",
  highlands: "caverns",
};

/** Species that travel on their own weekly route (wide-ranging native species). */
export const MIGRATORY_SPECIES = ["glowmoth", "canopy-howler", "highland-ibex"] as const;

export interface PulseMigration {
  species: string;
  from: BiomeId;
  to: BiomeId;
  /** Epoch ms when the herd stops passing through. */
  until: number;
}

const BIOME_ORDER: readonly BiomeId[] = [
  "swamp",
  "bazaar",
  "caverns",
  "reef",
  "jungle",
  "highlands",
];

const SPECIES_RE = /^[a-z0-9-]{2,40}$/;

function isBiome(value: unknown): value is BiomeId {
  return typeof value === "string" && Object.hasOwn(BIOMES, value);
}

export function isPulseMigration(value: unknown): value is PulseMigration {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const m = value as Record<string, unknown>;
  return (
    typeof m.species === "string" &&
    SPECIES_RE.test(m.species) &&
    isBiome(m.from) &&
    isBiome(m.to) &&
    m.from !== m.to &&
    typeof m.until === "number" &&
    Number.isSafeInteger(m.until) &&
    m.until >= 0
  );
}

/** Validates the pulse's `migrations` member; null when absent or malformed. */
export function parsePulseMigrations(value: unknown): PulseMigration[] | null {
  if (!Array.isArray(value) || value.length > HERDS.maxActive) {
    return null;
  }
  const out: PulseMigration[] = [];
  for (const raw of value) {
    if (!isPulseMigration(raw)) {
      return null;
    }
    out.push({ species: raw.species, from: raw.from, to: raw.to, until: raw.until });
  }
  return out;
}

/** Two hex digits of the week seed as a byte. */
function seedByte(weekSeed: string, pos: number): number {
  const hex = weekSeed.slice((pos % 16) * 2, (pos % 16) * 2 + 2);
  const value = Number.parseInt(hex, 16);
  return Number.isFinite(value) ? value : 0;
}

/**
 * The biomes whose spawn table lists `species` (BIOME_ORDER order). A herd may
 * only leave a biome that actually has the species, or the destination pool
 * would never learn about it and the rumour would name nobody a player can meet.
 */
export function herdHomeBiomes(species: string): BiomeId[] {
  return BIOME_ORDER.filter((biome) =>
    Object.values(SPAWN_TABLES[biome]).some((list) =>
      (list as readonly string[]).includes(species),
    ),
  );
}

/** The weekly route of migratory species `index`: `from` and `to` come from the seed. */
export function weeklyRoute(
  weekSeed: string,
  index: number,
  species: string,
): { from: BiomeId; to: BiomeId } {
  const homes = herdHomeBiomes(species);
  const from: BiomeId = homes[seedByte(weekSeed, index * 4) % homes.length] ?? "swamp";
  const step = 1 + (seedByte(weekSeed, index * 4 + 2) % (BIOME_ORDER.length - 1));
  const toIdx = (BIOME_ORDER.indexOf(from) + step) % BIOME_ORDER.length;
  return {
    from,
    to: BIOME_ORDER[toIdx] as BiomeId,
  };
}

export interface HerdInput {
  /** Migrations of the previous pulse. */
  prev: readonly PulseMigration[];
  /** The brand new abundance table for this hour (thousandths). */
  abundance: PulseAbundance;
  /** Blighted land cells per biome in the new pulse. */
  blightByBiome: Partial<Record<BiomeId, number>>;
  /** The quest week seed (32 hex); routes are stable within a week. */
  weekSeed: string;
  now: number;
}

/** The hour's herd step: keep live herds, add scheduled and pressure moves. */
export function stepHerds(input: HerdInput): PulseMigration[] {
  const active: PulseMigration[] = input.prev
    .filter((m) => m.until > input.now)
    .map((m) => ({ ...m }));
  const has = (species: string) => active.some((m) => m.species === species);

  // Quest weeks start Monday 00:00 UTC (day 0 was a Thursday).
  const day = Math.floor(input.now / (24 * 60 * 60 * 1000));
  const week = Math.floor((day + 3) / 7);
  const weekEnd = (week * 7 - 3 + 7) * 24 * 60 * 60 * 1000;
  MIGRATORY_SPECIES.forEach((species, index) => {
    if (has(species)) {
      return;
    }
    const route = weeklyRoute(input.weekSeed, index, species);
    active.push({ species, from: route.from, to: route.to, until: weekEnd });
  });

  for (const home of BIOME_ORDER) {
    const row = input.abundance[home];
    if (!row) {
      continue;
    }
    const neighbour = HERD_NEIGHBOURS[home];
    if ((input.blightByBiome[home] ?? 0) <= (input.blightByBiome[neighbour] ?? 0)) {
      continue;
    }
    for (const species of Object.keys(row).sort()) {
      if ((row[species] ?? 1000) >= HERDS.pressureBelow || has(species)) {
        continue;
      }
      active.push({
        species,
        from: home,
        to: neighbour,
        until: input.now + HERDS.durationHours * HERD_HOUR_MS,
      });
    }
  }

  return active
    .sort((a, b) => (a.species < b.species ? -1 : a.species > b.species ? 1 : 0))
    .slice(0, HERDS.maxActive);
}

/** Species -> spawn weight multiplier in `biome` from the pulse's herds. */
export function herdWeights(
  migrations: readonly PulseMigration[] | undefined | null,
  biome: BiomeId,
): Record<string, number> {
  const out: Record<string, number> = {};
  if (!migrations) {
    return out;
  }
  for (const m of migrations) {
    if (m.to === biome) {
      out[m.species] = HERDS.destinationWeight;
    } else if (m.from === biome && out[m.species] === undefined) {
      out[m.species] = HERDS.originWeight;
    }
  }
  return out;
}

function liveHerd(
  migrations: readonly PulseMigration[] | undefined | null,
  biome: BiomeId,
  now: number,
): PulseMigration | null {
  if (!migrations) {
    return null;
  }
  return migrations.find((m) => m.to === biome && m.until > now) ?? null;
}

/** One plain-words line for the site card when a herd is passing through `biome` now. */
export function herdLine(
  migrations: readonly PulseMigration[] | undefined | null,
  biome: BiomeId,
  now: number,
): string | null {
  const herd = liveHerd(migrations, biome, now);
  if (!herd) {
    return null;
  }
  return `A herd of ${speciesName(herd.species as CreatureSpeciesId)} is passing through`;
}

/** Event condition tag (`herd`) while a herd is passing through `biome` now. */
export function herdTagsFor(
  migrations: readonly PulseMigration[] | undefined | null,
  biome: BiomeId,
  now: number,
): string[] {
  return liveHerd(migrations, biome, now) ? ["herd"] : [];
}

/** True while any herd is on the move (quest condition eligibility). */
export function hasLiveHerd(
  migrations: readonly PulseMigration[] | undefined | null,
  now: number,
): boolean {
  return (migrations ?? []).some((m) => m.until > now);
}
