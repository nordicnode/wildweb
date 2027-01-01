import materialsJson from "../../data/materials.json";
import { createRng } from "./rng";
import type { BiomeId } from "./types";

// Forage materials (ADR-0145; living-world 3.4/3.5). The twelve biome materials
// in data/materials.json: two per biome, chosen by the server on a seeded roll.
// Blightshards are the one material that is never foraged: only a cleanse or a
// Blight Heart strike grants them (server/src/blight.ts).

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

export function isMaterialId(value: unknown): value is string {
  return typeof value === "string" && MATERIAL_BY_ID.has(value);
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
 * and sell spread around this base; den yield (crew 5) uses the ids as is.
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

/** Blightshards (ADR-0145): granted only by a cleanse or a Blight Heart strike. */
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
