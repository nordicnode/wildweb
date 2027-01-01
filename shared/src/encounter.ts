import type { SiteTier } from "./classify";
import { type CreatureGenome, randomGenome } from "./creature-genome";
import { type CreatureSpeciesId, DEX_SPECIES_IDS } from "./creature-species";
import type { CaptureContext } from "./creature-variants";
import { isWildDenKey } from "./den-key";
import { createRng } from "./rng";
import { SPECIES } from "./species";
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
  /**
   * The species: for `rollSpawn` the founder picked from the spawn table; for a
   * live spawn (`rollWorldSpawn`, ADR-0038) the base of the genome's body.
   */
  speciesId: CreatureSpeciesId;
  rarity: RarityTier;
  /** The UTC slot index the spawn belongs to (`encounterSlot`). */
  slot: number;
  /** A Blighted variant: the den's cell is Blighted this hour (ADR-0037). Catch odds are lower. */
  blighted?: boolean;
  /**
   * The player's guaranteed first wild creature (onboarding v2 O3, ADR-0127):
   * set only when the roll was asked for one (`firstWild`), and the catch
   * always succeeds. Absent on every other spawn.
   */
  firstWild?: true;
}

/**
 * Multipliers the living world applies to a spawn roll (ADR-0034): `chance`
 * scales the spawn chance (capped at `ENCOUNTER.maxSpawnChance`), `tiers` the
 * rarity-band weights and `species` a species' weight inside its band.
 */
export interface SpawnModifiers {
  chance?: number;
  tiers?: Partial<Record<RarityTier, number>>;
  /** Keyed by any species (base) id: founders in the table pick, every base in the body pick. */
  species?: Partial<Record<CreatureSpeciesId, number>>;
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
  /** Species a passing herd adds to this biome's pool, by rarity (L5b, ADR-0185). */
  extraSpecies?: Partial<Record<RarityTier, readonly SpeciesId[]>>;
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
    : `spawn:v3:${pulseSeed}:${playerId}:${denKey}:${slot}`;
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
  const base: readonly SpeciesId[] = SPAWN_TABLES[input.biome][rarity];
  const extra: readonly SpeciesId[] = (input.extraSpecies?.[rarity] ?? []).filter(
    (id) => !base.includes(id),
  );
  const pool: readonly SpeciesId[] = extra.length > 0 ? [...base, ...extra] : base;
  return { speciesId: pickSpecies(rng.nextFloat(), pool, mods.species), rarity, slot: input.slot };
}

function pickSpecies(
  roll: number,
  pool: readonly SpeciesId[],
  multipliers: Partial<Record<CreatureSpeciesId, number>> = {},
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

// --- guaranteed first wild creature (onboarding v2 O3, ADR-0127) -----------

/**
 * A new player's first wild creature is guaranteed: after hatching, the first
 * real visit to any playable site always has a wild creature, and catching it
 * always works. It happens once per account: the server keys it on its own
 * record of the account's first wild catch (`profiles.first_catch_at`), never
 * on anything the device says.
 */
export const FIRST_WILD = {
  /** The band of the creature that fills an otherwise empty hour: the easiest to catch. */
  rarity: "common",
} as const satisfies { rarity: RarityTier };

/** What decides the guarantee, as the server stores it (GET /me `profile`). */
export interface FirstWildState {
  /** The starter hatch; null before hatching. */
  hatchedAt: string | null;
  /**
   * The account's first wild catch (migration 0060). `null` means none yet;
   * `undefined` means the server predates migration 0060, which never grants it.
   */
  firstCatchAt?: string | null;
}

/** True while the account's guaranteed first wild creature is still waiting for it. */
export function firstWildReady(state: FirstWildState | null | undefined): boolean {
  return state != null && state.hatchedAt !== null && state.firstCatchAt === null;
}

/**
 * The table spawn that fills an empty hour for a player owed their first wild
 * creature: the biome's common band (its native founder), picked with the
 * hour's species weights. Deterministic from the same inputs as `rollSpawn`,
 * so the device and the Worker agree on it.
 */
export function firstWildTableSpawn(input: SpawnInput): Spawn {
  if (!Number.isInteger(input.slot)) {
    throw new RangeError(`slot must be an integer, got ${input.slot}`);
  }
  const rng = createRng(
    `first-wild:v1:${spawnSeed(input.playerId, input.denKey, input.slot, input.pulseSeed)}`,
  );
  const pool = SPAWN_TABLES[input.biome][FIRST_WILD.rarity];
  return {
    speciesId: pickSpecies(rng.nextFloat(), pool, input.modifiers?.species),
    rarity: FIRST_WILD.rarity,
    slot: input.slot,
  };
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

/** `chanceFactor` scales the tier's chance (a Blighted spawn uses `BLIGHT.catchChanceFactor`). */
export function rollCatch(seed: string, rarity: RarityTier, chanceFactor = 1): boolean {
  return createRng(`${seed}:roll`).nextFloat() < CATCH_CHANCE[rarity] * chanceFactor;
}

/** Base stats of the species ±1 each, like a starter (ADR-0017). */
export function rollCaughtStats(seed: string, speciesId: CreatureSpeciesId): StatBlock {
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
  speciesId: CreatureSpeciesId;
  seen: boolean;
  caught: boolean;
}

/**
 * Full dex in canonical order (`DEX_SPECIES_IDS`: the six founders, then the
 * other 44 bases, ADR-0038), from the species a player has seen and caught.
 * Unknown ids are ignored.
 */
export function buildDex(
  seen: Iterable<CreatureSpeciesId>,
  caught: Iterable<CreatureSpeciesId>,
): DexEntry[] {
  const caughtSet = new Set(caught);
  const seenSet = new Set(seen);
  return DEX_SPECIES_IDS.map((speciesId) => ({
    speciesId,
    caught: caughtSet.has(speciesId),
    // Catching (or owning) a species implies having seen it.
    seen: seenSet.has(speciesId) || caughtSet.has(speciesId),
  }));
}

// --- live genomes (ADR-0038) ------------------------------------------------

/**
 * How a spawn's rarity band shapes its genome: rarer spawns mutate and shine
 * more often and are likelier to grow on one of the two rare bases.
 */
export const WILD_GENOME: Readonly<{
  mutationRate: Readonly<Record<RarityTier, number>>;
  shinyRate: Readonly<Record<RarityTier, number>>;
  rareBodyWeight: Readonly<Record<RarityTier, number>>;
}> = {
  mutationRate: { common: 0.02, uncommon: 0.05, rare: 0.12 },
  shinyRate: { common: 1 / 256, uncommon: 1 / 128, rare: 1 / 64 },
  rareBodyWeight: { common: 0.15, uncommon: 0.3, rare: 1 },
};

export interface WildGenomeInput {
  pulseSeed: string;
  denKey: string;
  slot: number;
  /** Biome the creature comes from (its body is one of that biome's bases). */
  biome: BiomeId;
  rarity: RarityTier;
  /** The pulse's species multipliers, applied to the body pick. */
  species?: Partial<Record<CreatureSpeciesId, number>>;
  /** Phase, weather and Blight of the encounter: they unlock context variants (ADR-0039). */
  context?: CaptureContext;
}

/** Seed of a wild genome: the hour's pulse, the den and the slot, never the player. */
export function wildGenomeSeed(pulseSeed: string, denKey: string, slot: number): string {
  return `wild:v1:${pulseSeed}:${denKey}:${slot}`;
}

/**
 * The genome of a wild creature (ADR-0038). Deterministic from (pulse seed,
 * den key, slot) plus the spawn's biome and rarity, so the extension can draw
 * it and the Worker recomputes the same one at catch time. Every player whose
 * spawn on this den this hour has the same biome and band meets the same animal.
 */
export function wildGenome(input: WildGenomeInput): CreatureGenome {
  const species = input.species ?? {};
  return randomGenome(wildGenomeSeed(input.pulseSeed, input.denKey, input.slot), {
    biome: input.biome,
    mutationRate: WILD_GENOME.mutationRate[input.rarity],
    shinyRate: WILD_GENOME.shinyRate[input.rarity],
    bodyWeight: (base) =>
      (base.rare ? WILD_GENOME.rareBodyWeight[input.rarity] : 1) * (species[base.id] ?? 1),
    ...(input.context ? { context: input.context } : {}),
  });
}

/** A live spawn: species is the genome's body base. */
export interface WildSpawn extends Spawn {
  genome: CreatureGenome;
  /** Set only when the species is Scarce or Abundant in this biome this hour (ADR-0109). */
  abundance?: "scarce" | "abundant";
}

/**
 * Turns a table spawn into a live one: the founder picked from the spawn table
 * sets the biome the creature comes from (so the ADR-0030 travel structure
 * holds: uncommon neighbours, a far-off rare), then the genome is grown there.
 */
export function withWildGenome(
  spawn: Spawn,
  input: {
    pulseSeed: string;
    denKey: string;
    modifiers?: SpawnModifiers;
    context?: CaptureContext;
  },
): WildSpawn {
  const founder = SPECIES[spawn.speciesId as SpeciesId];
  if (!founder) {
    throw new RangeError(`Spawn table species must be a founder, got ${spawn.speciesId}`);
  }
  const genome = wildGenome({
    pulseSeed: input.pulseSeed,
    denKey: input.denKey,
    slot: spawn.slot,
    biome: founder.nativeBiome,
    rarity: spawn.rarity,
    ...(input.modifiers?.species ? { species: input.modifiers.species } : {}),
    ...(input.context ? { context: input.context } : {}),
  });
  return { speciesId: genome.body, rarity: spawn.rarity, slot: spawn.slot, genome };
}
