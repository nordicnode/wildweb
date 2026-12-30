import type { SiteTier } from "./classify";
import { isWildDenKey } from "./den-key";
import { createRng } from "./rng";
import { SPECIES_IDS } from "./species";
import { rollStarterStats } from "./starter";
import type { BiomeId, SpeciesId, StatBlock } from "./types";

// Wild encounters (M3-3, ADR-0030). A spawn is a pure function of public inputs:
// (player id, den key, UTC time slot). The extension computes it on the device for
// the current tab, so seeing a creature sends nothing anywhere; a catch sends only
// the den key, and the server recomputes the same spawn before accepting it. Whether
// the catch succeeds is rolled server-side from a secret seed (see `catchSeed`).

export type RarityTier = "common" | "uncommon" | "rare";

export const RARITY_TIERS: readonly RarityTier[] = ["common", "uncommon", "rare"];

export const ENCOUNTER = {
  /** Spawns re-roll once per UTC hour. */
  slotMs: 60 * 60 * 1000,
  /** Chance that a site has a spawn in a given slot, per player. */
  spawnChance: 0.3,
  /** Energy spent per catch attempt (success or not). */
  catchCost: 1,
  /** A catch sent just after the hour still counts for the spawn the player saw. */
  graceMs: 2 * 60 * 1000,
  /** Catch attempts per player per UTC day (bounds ghost-key farming and storage). */
  dailyAttemptCap: 30,
  /** Creatures a player can hold. Catching is refused when full; nothing is ever deleted. */
  rosterCap: 200,
  /** Upper bound on the spawn chance after world modifiers (ADR-0034). */
  maxSpawnChance: 0.6,
} as const;

/** Rarer spawns are harder to catch. */
export const CATCH_CHANCE: Readonly<Record<RarityTier, number>> = {
  common: 0.8,
  uncommon: 0.55,
  rare: 0.3,
};

/** Tier weights per site tier: the deep wilds have rarer spawns (PLAN "Whole-web design"). */
export const TIER_WEIGHTS: Readonly<Record<SiteTier, Readonly<Record<RarityTier, number>>>> = {
  curated: { common: 70, uncommon: 25, rare: 5 },
  wilds: { common: 55, uncommon: 33, rare: 12 },
};

/**
 * Who lives where. Each biome's native species is its common spawn; two
 * neighbouring species are uncommon and one far-off species is rare. Every
 * species is common in exactly one biome, uncommon in two and rare in one, so a
 * full dex needs travel across the web. New species slot into these lists.
 */
export const SPAWN_TABLES: Readonly<
  Record<BiomeId, Readonly<Record<RarityTier, readonly SpeciesId[]>>>
> = {
  swamp: { common: ["bognewt"], uncommon: ["reef-puffer", "canopy-howler"], rare: ["glowmoth"] },
  bazaar: {
    common: ["gilded-magpie"],
    uncommon: ["reef-puffer", "highland-ibex"],
    rare: ["canopy-howler"],
  },
  caverns: {
    common: ["glowmoth"],
    uncommon: ["highland-ibex", "gilded-magpie"],
    rare: ["bognewt"],
  },
  reef: {
    common: ["reef-puffer"],
    uncommon: ["bognewt", "gilded-magpie"],
    rare: ["highland-ibex"],
  },
  jungle: {
    common: ["canopy-howler"],
    uncommon: ["bognewt", "glowmoth"],
    rare: ["reef-puffer"],
  },
  highlands: {
    common: ["highland-ibex"],
    uncommon: ["glowmoth", "canopy-howler"],
    rare: ["gilded-magpie"],
  },
};

export interface Spawn {
  speciesId: SpeciesId;
  rarity: RarityTier;
  /** The UTC slot index the spawn belongs to (`encounterSlot`). */
  slot: number;
}

/**
 * Multipliers the living world applies to a spawn roll (ADR-0034): `chance`
 * scales the spawn chance (capped at `ENCOUNTER.maxSpawnChance`), `tiers` the
 * rarity-band weights and `species` a species' weight inside its band.
 */
export interface SpawnModifiers {
  chance?: number;
  tiers?: Partial<Record<RarityTier, number>>;
  species?: Partial<Record<SpeciesId, number>>;
}

export interface SpawnInput {
  playerId: string;
  denKey: string;
  biome: BiomeId;
  slot: number;
  /**
   * The World Pulse seed of the slot's hour (ADR-0034). Drawn by the server at
   * tick time, so nobody can compute a future hour's spawns. Without it the
   * pre-pulse v1 seed is used (kept for the pinned test vectors only).
   */
  pulseSeed?: string;
  modifiers?: SpawnModifiers;
}

/** UTC slot index for a timestamp (hours since the epoch). */
export function encounterSlot(nowMs: number): number {
  return Math.floor(nowMs / ENCOUNTER.slotMs);
}

export function slotStartMs(slot: number): number {
  return slot * ENCOUNTER.slotMs;
}

/** Curated den keys are plain domains; anything shaped `wilds:` is the deep wilds. */
export function siteTierForDenKey(denKey: string): SiteTier {
  return isWildDenKey(denKey) ? "wilds" : "curated";
}

export function spawnSeed(
  playerId: string,
  denKey: string,
  slot: number,
  pulseSeed?: string,
): string {
  return pulseSeed === undefined
    ? `spawn:v1:${playerId}:${denKey}:${slot}`
    : `spawn:v2:${pulseSeed}:${playerId}:${denKey}:${slot}`;
}

function pickTier(
  roll: number,
  weights: Readonly<Record<RarityTier, number>>,
  multipliers: Partial<Record<RarityTier, number>> = {},
): RarityTier {
  const weight = (tier: RarityTier) => weights[tier] * (multipliers[tier] ?? 1);
  const total = RARITY_TIERS.reduce((sum, tier) => sum + weight(tier), 0);
  let acc = 0;
  for (const tier of RARITY_TIERS) {
    acc += weight(tier) / total;
    if (roll < acc) {
      return tier;
    }
  }
  return "common";
}

/**
 * The spawn (if any) for this player on this den in this slot. Deterministic:
 * the extension and the Worker get the same answer for the same inputs.
 */
export function rollSpawn(input: SpawnInput): Spawn | null {
  if (!Number.isInteger(input.slot)) {
    throw new RangeError(`slot must be an integer, got ${input.slot}`);
  }
  const mods = input.modifiers ?? {};
  const rng = createRng(spawnSeed(input.playerId, input.denKey, input.slot, input.pulseSeed));
  const chance = Math.min(ENCOUNTER.maxSpawnChance, ENCOUNTER.spawnChance * (mods.chance ?? 1));
  if (rng.nextFloat() >= chance) {
    return null;
  }
  const rarity = pickTier(
    rng.nextFloat(),
    TIER_WEIGHTS[siteTierForDenKey(input.denKey)],
    mods.tiers,
  );
  const pool = SPAWN_TABLES[input.biome][rarity];
  return { speciesId: pickSpecies(rng.nextFloat(), pool, mods.species), rarity, slot: input.slot };
}

function pickSpecies(
  roll: number,
  pool: readonly SpeciesId[],
  multipliers: Partial<Record<SpeciesId, number>> = {},
): SpeciesId {
  const weights = pool.map((id) => multipliers[id] ?? 1);
  if (weights.every((weight) => weight === 1)) {
    // Unweighted pick, identical to the v1 roll (pinned test vectors).
    return pool[Math.floor(roll * pool.length)] as SpeciesId;
  }
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  let acc = 0;
  for (let i = 0; i < pool.length; i++) {
    acc += (weights[i] ?? 0) / total;
    if (roll < acc) {
      return pool[i] as SpeciesId;
    }
  }
  return pool[pool.length - 1] as SpeciesId;
}

/** Server-only seed for the catch roll and the caught creature's stats. */
export function catchSeed(
  gameSeed: string,
  playerId: string,
  denKey: string,
  slot: number,
): string {
  return `catch:v1:${gameSeed}:${playerId}:${denKey}:${slot}`;
}

export function rollCatch(seed: string, rarity: RarityTier): boolean {
  return createRng(`${seed}:roll`).nextFloat() < CATCH_CHANCE[rarity];
}

/** Base stats of the species ±1 each, like a starter (ADR-0017). */
export function rollCaughtStats(seed: string, speciesId: SpeciesId): StatBlock {
  return rollStarterStats(seed, speciesId);
}

/**
 * Which slot a catch sent at `nowMs` may claim: the current one, or the previous
 * one during the first `graceMs` of a new hour. `requested` (from the client) picks
 * between them; anything else is refused with null.
 */
export function claimableSlot(nowMs: number, requested?: number): number | null {
  const current = encounterSlot(nowMs);
  if (requested === undefined || requested === current) {
    return current;
  }
  if (requested === current - 1 && nowMs - slotStartMs(current) < ENCOUNTER.graceMs) {
    return requested;
  }
  return null;
}

export interface DexEntry {
  speciesId: SpeciesId;
  seen: boolean;
  caught: boolean;
}

/** Full dex in canonical species order, from the species a player has seen and caught. */
export function buildDex(seen: Iterable<SpeciesId>, caught: Iterable<SpeciesId>): DexEntry[] {
  const caughtSet = new Set(caught);
  const seenSet = new Set(seen);
  return SPECIES_IDS.map((speciesId) => ({
    speciesId,
    caught: caughtSet.has(speciesId),
    // Catching (or owning) a species implies having seen it.
    seen: seenSet.has(speciesId) || caughtSet.has(speciesId),
  }));
}
