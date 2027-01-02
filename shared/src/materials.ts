import materialsJson from "../../data/materials.json";
import type { DenTier } from "./den";
import { createRng } from "./rng";
import type { BiomeId } from "./types";

// Forage materials (living-world 3.4/3.5, data/materials.json). The ids match
// the art in extension/src/art.ts MATERIAL_ART (ADR-0068). Dens that pay
// (ADR-0155) credit the biome's primary material with the daily den yield;
// forage, crafting and the Trader (ADR-0145, ADR-0146) share the same wallet
// (`profiles.materials`).

export const MATERIAL_IDS = [
  "peat",
  "reed",
  "brass",
  "silk",
  "crystal",
  "wire",
  "coral",
  "pearl",
  "vine",
  "amber",
  "slate",
  "wool",
] as const;

export type MaterialId = (typeof MATERIAL_IDS)[number];

/** The twelve forage materials (a material that is foraged in a biome). */
export function isMaterialId(value: unknown): value is MaterialId {
  return typeof value === "string" && (MATERIAL_IDS as readonly string[]).includes(value);
}

/** The material a biome's dens pay out (the first of the biome's two, data/materials.json). */
export const DEN_BIOME_MATERIAL: Record<BiomeId, MaterialId> = {
  swamp: "peat",
  bazaar: "brass",
  caverns: "crystal",
  reef: "coral",
  jungle: "vine",
  highlands: "slate",
};

/** One day's den yield by strength tier (ADR-0155): Shells and the biome's material. */
export const DEN_YIELD: Record<DenTier, { shells: number; material: number }> = {
  0: { shells: 1, material: 1 },
  1: { shells: 2, material: 1 },
  2: { shells: 3, material: 1 },
  3: { shells: 5, material: 2 },
};

/** What a guard's owner earns when a challenge against their den fails (ADR-0155). */
export const DEN_HELD_AWARD = { xp: 12, shells: 2 } as const;

// ---------------------------------------------------------------------------
// The material table itself (ADR-0145). `materials` in data/materials.json are
// the twelve biome materials; `special` holds the materials that come from an
// action instead of a forage (Blightshard, from cleansing) and have no biome.

export type MaterialSource = "forage" | "cleanse";

export interface MaterialDefinition {
  id: string;
  name: string;
  /** The biome the material is foraged in; null when it comes from something else. */
  biome: BiomeId | null;
  source: MaterialSource;
}

export interface MaterialsFile {
  forage: readonly MaterialDefinition[];
  special: readonly MaterialDefinition[];
}

function fail(message: string): never {
  throw new Error(`data/materials.json: ${message}`);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const ID_RE = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/;
const BIOMES_KNOWN = new Set(["swamp", "bazaar", "caverns", "reef", "jungle", "highlands"]);
const SOURCES_KNOWN = new Set(["forage", "cleanse"]);

/** Validates raw materials JSON (data/materials.json shape). */
export function parseMaterials(raw: unknown): MaterialsFile {
  if (!isRecord(raw)) {
    fail("root must be an object");
  }
  if (typeof raw.version !== "number" || !Number.isInteger(raw.version) || raw.version < 1) {
    fail("version must be a positive integer");
  }
  if (!Array.isArray(raw.materials)) {
    fail("materials must be an array");
  }
  const seen = new Set<string>();
  const forage: MaterialDefinition[] = [];
  for (const [index, entry] of raw.materials.entries()) {
    if (!isRecord(entry)) {
      fail(`materials[${index}] must be an object`);
    }
    const { id, name, biome } = entry;
    if (typeof id !== "string" || !ID_RE.test(id)) {
      fail(`materials[${index}].id must be a kebab-case id`);
    }
    if (seen.has(id)) {
      fail(`duplicate material id ${id}`);
    }
    if (typeof name !== "string" || name.trim().length === 0) {
      fail(`materials[${index}].name must be a non-empty string`);
    }
    if (typeof biome !== "string" || !BIOMES_KNOWN.has(biome)) {
      fail(`materials[${index}].biome must be a biome id`);
    }
    seen.add(id);
    forage.push({ id, name, biome: biome as BiomeId, source: "forage" });
  }
  const special: MaterialDefinition[] = [];
  const rawSpecial = raw.special ?? [];
  if (!Array.isArray(rawSpecial)) {
    fail("special must be an array");
  }
  for (const [index, entry] of rawSpecial.entries()) {
    if (!isRecord(entry)) {
      fail(`special[${index}] must be an object`);
    }
    const { id, name, source } = entry;
    if (typeof id !== "string" || !ID_RE.test(id)) {
      fail(`special[${index}].id must be a kebab-case id`);
    }
    if (seen.has(id)) {
      fail(`duplicate material id ${id}`);
    }
    if (typeof name !== "string" || name.trim().length === 0) {
      fail(`special[${index}].name must be a non-empty string`);
    }
    if (typeof source !== "string" || source === "forage" || !SOURCES_KNOWN.has(source)) {
      fail(`special[${index}].source must be a non-forage source`);
    }
    if (entry.biome !== undefined && entry.biome !== null) {
      fail(`special[${index}] must not name a biome`);
    }
    seen.add(id);
    special.push({ id, name, biome: null, source: source as MaterialSource });
  }
  return { forage, special };
}

const PARSED = parseMaterials(materialsJson);

/** The twelve forage materials (two per biome) and the special ones (Blightshard). */
export const MATERIALS: readonly MaterialDefinition[] = [...PARSED.forage, ...PARSED.special];
export const FORAGE_MATERIALS: readonly MaterialDefinition[] = PARSED.forage;
export const SPECIAL_MATERIALS: readonly MaterialDefinition[] = PARSED.special;

const MATERIAL_BY_ID: ReadonlyMap<string, MaterialDefinition> = new Map(
  MATERIALS.map((material) => [material.id, material] as const),
);

export function materialById(id: string): MaterialDefinition | undefined {
  return MATERIAL_BY_ID.get(id);
}

/** Any material the game knows, including the cleanse-only ones (Blightshard). */
export function isKnownMaterialId(value: unknown): value is string {
  return typeof value === "string" && MATERIAL_BY_ID.has(value);
}

/** Plain-words material name for a material id. */
export function materialName(id: string): string {
  return MATERIAL_BY_ID.get(id)?.name ?? id;
}

/** The materials a biome yields when foraged: exactly two. */
export function biomeForageMaterials(biome: BiomeId): readonly MaterialDefinition[] {
  const matches = FORAGE_MATERIALS.filter((material) => material.biome === biome);
  if (matches.length === 0) {
    throw new RangeError(`no forage materials for biome ${biome}`);
  }
  return matches;
}

/**
 * Trade value of one material in Shells (the Trader hook, ADR-0145): what a
 * material is worth when bought or sold. The Trader (crew 4) sets its own buy
 * and sell spread around this base; den yield (ADR-0155) uses the ids as is.
 */
export const MATERIAL_PRICES: Readonly<Record<string, number>> = {
  peat: 3,
  reed: 5,
  brass: 3,
  silk: 5,
  crystal: 3,
  wire: 5,
  coral: 3,
  pearl: 5,
  vine: 3,
  amber: 5,
  slate: 3,
  wool: 5,
  blightshard: 12,
};

export function materialPrice(id: string): number | undefined {
  return Object.hasOwn(MATERIAL_PRICES, id) ? MATERIAL_PRICES[id] : undefined;
}

/** Forage tuning (ADR-0145). Energy is untouched: forage is free, once a site a day. */
export const FORAGE = {
  /** One forage per site (den key) per UTC day, per player. */
  perSitePerDay: 1,
  /** Most forages one player can take in a UTC day across all sites. */
  dailyCap: 20,
  /** Every forage yields exactly one material. */
  yieldPerForage: 1,
} as const;

/** Blightshards (ADR-0145): granted by a cleanse, a Blight Heart strike, or the weekly world-boss chest (ADR-0704, 6/12/20 by tier). */
export const BLIGHT_SHARDS = {
  perCleanse: 1,
  perHeartStrike: 2,
} as const;

/** Seed for the server's material roll on a forage (never known to the client). */
export function forageSeed(
  gameSeed: string,
  playerId: string,
  denKey: string,
  day: string,
): string {
  return `forage:v1:${gameSeed}:${playerId}:${denKey}:${day}`;
}

/** The biome's material for this forage: a seeded pick between its two. */
export function rollForageMaterial(biome: BiomeId, seed: string): string {
  const pool = biomeForageMaterials(biome);
  const rng = createRng(seed);
  const pick = pool[rng.nextInt(0, pool.length)];
  if (!pick) {
    throw new RangeError(`no forage materials for biome ${biome}`);
  }
  return pick.id;
}
