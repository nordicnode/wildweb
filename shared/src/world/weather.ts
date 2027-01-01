import worldJson from "../../../data/world.json";
import { type CreatureSpeciesId, speciesBiome } from "../creature-species";
import type { RarityTier, SpawnModifiers } from "../encounter";
import { createRng } from "../rng";
import type { BiomeId, StatKey } from "../types";
import type { PhaseId } from "./clock";
import { phaseAtHour } from "./clock";
import { eventSpawnModifiers, eventWeatherBoosts, eventWeatherId } from "./events";
import type { WorldPulse } from "./pulse";

// Weather (ADR-0034). Each biome has one weather per 3-hour block, chosen from
// its table in data/world.json by the pulse's weather seeds: three common
// weathers by weight, plus a rare signature weather (Thunderhead, Gold Rain,
// Glowfall, Riptide, Canopy Storm, Aurora) with its own small chance. The roll
// for a block blends the block's seed with the previous block's, so weather
// tends to persist across blocks (a storm builds and fades) while each weather
// still appears at exactly its table weight overall. Nothing is stored: the
// client and the Worker derive the same weather from the same pulse.

export const WEATHER_BLOCK_HOURS = 3;

/** Pixel icons the weather table may name (extension/public/art/world/). */
export const WEATHER_ICONS = [
  "clear",
  "mist",
  "rain",
  "downpour",
  "storm",
  "wind",
  "haze",
  "still",
  "echo",
  "wave",
  "bloom",
  "snow",
  "gold-rain",
  "glowfall",
  "riptide",
  "canopy-storm",
  "aurora",
] as const;

export type WeatherIcon = (typeof WEATHER_ICONS)[number];

/**
 * Battle effect of a weather, as data only. The battle sim does not read it yet
 * (a creature combat redesign is in progress); when it does, `BattleInput` gains
 * the weather and BATTLE_VERSION bumps. Capped at ±10% on one stat.
 * `who`: "all", "natives" (the biome's native species), "attackers",
 * "defenders", or one species id.
 */
export interface WeatherBattleHook {
  stat: StatKey;
  pct: number;
  who: "all" | "natives" | "attackers" | "defenders" | CreatureSpeciesId;
}

export interface WeatherDef {
  id: string;
  name: string;
  icon: WeatherIcon;
  /** Relative weight among the biome's common weathers (0 for the signature). */
  weight: number;
  signature: boolean;
  /** Chance per block of the signature weather (0 for common weathers). */
  chance: number;
  description: string | null;
  spawn: SpawnModifiers;
  battle: WeatherBattleHook | null;
}

export interface PhaseDef {
  name: string;
  description: string;
  spawn: SpawnModifiers;
}

interface RawSpawn {
  chance?: number;
  tiers?: Record<string, number>;
  species?: Record<string, number>;
}

interface RawWeather {
  id: string;
  name: string;
  icon: string;
  weight?: number;
  signature?: boolean;
  chance?: number;
  description?: string;
  spawn?: RawSpawn;
  battle?: { stat: string; pct: number; who: string };
}

interface RawWorld {
  phases: Record<string, { name: string; description: string; spawn?: RawSpawn }>;
  weather: Record<string, RawWeather[]>;
}

const raw = worldJson as unknown as RawWorld;

function toSpawn(spawn: RawSpawn | undefined): SpawnModifiers {
  const out: SpawnModifiers = {};
  if (spawn?.chance !== undefined) {
    out.chance = spawn.chance;
  }
  if (spawn?.tiers) {
    out.tiers = spawn.tiers as Partial<Record<RarityTier, number>>;
  }
  if (spawn?.species) {
    out.species = spawn.species as Partial<Record<CreatureSpeciesId, number>>;
  }
  return out;
}

export const PHASES: Readonly<Record<PhaseId, PhaseDef>> = Object.fromEntries(
  Object.entries(raw.phases).map(([id, phase]) => [
    id,
    { name: phase.name, description: phase.description, spawn: toSpawn(phase.spawn) },
  ]),
) as Record<PhaseId, PhaseDef>;

export const WEATHER_TABLES: Readonly<Record<BiomeId, readonly WeatherDef[]>> = Object.fromEntries(
  Object.entries(raw.weather).map(([biome, list]) => [
    biome,
    list.map(
      (entry): WeatherDef => ({
        id: entry.id,
        name: entry.name,
        icon: entry.icon as WeatherIcon,
        weight: entry.signature ? 0 : (entry.weight ?? 0),
        signature: entry.signature === true,
        chance: entry.signature ? (entry.chance ?? 0) : 0,
        description: entry.description ?? null,
        spawn: toSpawn(entry.spawn),
        battle: entry.battle
          ? {
              stat: entry.battle.stat as StatKey,
              pct: entry.battle.pct,
              who: entry.battle.who as WeatherBattleHook["who"],
            }
          : null,
      }),
    ),
  ]),
) as Record<BiomeId, WeatherDef[]>;

/** Special event weather (E1, ADR-0122): a real solar eclipse dims every biome. */
export const ECLIPSE_WEATHER: WeatherDef = {
  id: "eclipse",
  name: "Eclipse",
  icon: "haze",
  weight: 0,
  signature: true,
  chance: 0,
  description: "A real solar eclipse dims the sky; rare creatures stir and Titanborn odds rise.",
  spawn: { tiers: { rare: 1.5 } },
  battle: null,
};

/** Looks up any weather a table or an event override may name. */
export function weatherDefById(id: string): WeatherDef | null {
  if (id === ECLIPSE_WEATHER.id) {
    return ECLIPSE_WEATHER;
  }
  for (const table of Object.values(WEATHER_TABLES)) {
    const found = table.find((entry) => entry.id === id);
    if (found) {
      return found;
    }
  }
  return null;
}

export function weatherBlock(hour: number): number {
  return Math.floor(hour / WEATHER_BLOCK_HOURS);
}

function unit(seed: string): number {
  return createRng(seed).nextFloat();
}

/** CDF of the mean of two independent uniforms, so the blended roll is uniform again. */
function triangularCdf(s: number): number {
  return s < 0.5 ? 2 * s * s : 1 - 2 * (1 - s) * (1 - s);
}

/**
 * The weather roll for one biome from a block seed and the previous block's.
 * Exported for tests; use `weatherAt` in game code.
 */
export function rollWeather(
  biome: BiomeId,
  seed: string,
  prevSeed: string,
  boosts: Readonly<Record<string, number>> = {},
): WeatherDef {
  const table = WEATHER_TABLES[biome];
  const signature = table.find((entry) => entry.signature);
  if (signature) {
    const chance = Math.min(1, signature.chance * (boosts[signature.id] ?? 1));
    if (unit(`wx:sig:v1:${seed}:${biome}`) < chance) {
      return signature;
    }
  }
  const now = unit(`wx:v1:${seed}:${biome}`);
  const roll =
    prevSeed === seed ? now : triangularCdf((unit(`wx:v1:${prevSeed}:${biome}`) + now) / 2);
  const common = table.filter((entry) => !entry.signature);
  const total = common.reduce((sum, entry) => sum + entry.weight, 0);
  let acc = 0;
  for (const entry of common) {
    acc += entry.weight / total;
    if (roll < acc) {
      return entry;
    }
  }
  return common[common.length - 1] as WeatherDef;
}

/** The biome's weather during the pulse's hour, with active event overrides. */
export function weatherAt(pulse: WorldPulse, biome: BiomeId): WeatherDef {
  const events = pulse.state.events;
  const forced = eventWeatherId(events, biome);
  if (forced) {
    const def = weatherDefById(forced);
    if (def) {
      return def;
    }
  }
  return rollWeather(
    biome,
    pulse.state.weather.seed,
    pulse.state.weather.prev,
    eventWeatherBoosts(events, biome),
  );
}

/** When the pulse's weather block ends, in UTC hours. */
export function weatherBlockEndHour(hour: number): number {
  return (weatherBlock(hour) + 1) * WEATHER_BLOCK_HOURS;
}

function mergeModifiers(...all: SpawnModifiers[]): SpawnModifiers {
  const out: SpawnModifiers = {};
  for (const mods of all) {
    if (mods.chance !== undefined) {
      out.chance = (out.chance ?? 1) * mods.chance;
    }
    for (const [tier, value] of Object.entries(mods.tiers ?? {})) {
      out.tiers ??= {};
      const key = tier as RarityTier;
      out.tiers[key] = (out.tiers[key] ?? 1) * (value ?? 1);
    }
    for (const [species, value] of Object.entries(mods.species ?? {})) {
      out.species ??= {};
      const key = species as CreatureSpeciesId;
      out.species[key] = (out.species[key] ?? 1) * (value ?? 1);
    }
  }
  return out;
}

/** Spawn multipliers from a phase and a weather, combined multiplicatively. */
export function spawnModifiersFor(phase: PhaseId, weather: WeatherDef | null): SpawnModifiers {
  return mergeModifiers(PHASES[phase].spawn, weather?.spawn ?? {});
}

/** The world's spawn multipliers for a biome during the pulse's hour. */
export function worldSpawnModifiers(pulse: WorldPulse, biome: BiomeId): SpawnModifiers {
  const phase = phaseAtHour(biome, pulse.hour);
  return mergeModifiers(
    spawnModifiersFor(phase, weatherAt(pulse, biome)),
    eventSpawnModifiers(pulse.state.events, biome, phase),
  );
}

/**
 * The weather's battle hook for a combatant, or null. Documented hook only:
 * nothing in the battle sim calls this yet (ADR-0034).
 */
export function weatherBattleModifier(
  weather: WeatherDef,
  combatant: { speciesId: CreatureSpeciesId; side: "attacker" | "defender" },
  biome: BiomeId,
): { stat: StatKey; pct: number } | null {
  const hook = weather.battle;
  if (!hook) {
    return null;
  }
  const applies =
    hook.who === "all" ||
    (hook.who === "natives" && speciesBiome(combatant.speciesId) === biome) ||
    (hook.who === "attackers" && combatant.side === "attacker") ||
    (hook.who === "defenders" && combatant.side === "defender") ||
    hook.who === combatant.speciesId;
  return applies ? { stat: hook.stat, pct: hook.pct } : null;
}
