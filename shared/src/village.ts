import { speciesName } from "./creature-species";
import { RARITY_TIERS, SPAWN_TABLES } from "./encounter";
import { biomeForageMaterials, isMaterialId, type MaterialId, materialName } from "./materials";
import { villageName } from "./place-names";
import { createRng } from "./rng";
import { sha256Hex } from "./sha256";
import type { BiomeId, SpeciesId } from "./types";

// Village identity (ADR-0522, living villages C2): every website is a village,
// and a village's whole face — its name, patron creature, speciality and the
// lines its villagers greet you with — is derived from the den key alone. The
// salt keeps a village seed apart from every other key derivation, and the
// public den key is the only input: nothing here reads, hashes or returns a
// domain (ADR-0043).

export const VILLAGE_SEED_PREFIX = "wildweb:village:v1:";

/** How much more likely a common species is to be a village's patron. */
const PATRON_WEIGHT: Readonly<Record<(typeof RARITY_TIERS)[number], number>> = {
  common: 4,
  uncommon: 2,
  rare: 1,
};

export interface Village {
  /** First 16 hex of the village seed: the village's public identity token. */
  id: string;
  /** Its own name, salted apart from the map's place names. */
  name: string;
  biome: BiomeId;
  /** The species the village is proud of (a weighted pick from its biome). */
  patron: SpeciesId;
  /** The one of the biome's two forage materials the village is known for. */
  speciality: MaterialId;
  /** The biome's two forage materials, the speciality first. */
  specialities: readonly MaterialId[];
  /** Plain-words lines a villager might greet a passing player with. */
  greetings: readonly string[];
}

/** `sha256("wildweb:village:v1:" + denKey)`, lowercase hex. Stable per den key. */
export function villageSeed(denKey: string): string {
  return sha256Hex(`${VILLAGE_SEED_PREFIX}${denKey}`);
}

/** The village's public identity token: the first 16 hex of its seed. */
export function villageId(denKey: string): string {
  return villageSeed(denKey).slice(0, 16);
}

/**
 * The whole village identity for a den key and its biome. Pure: the same key and
 * biome give the same village on every device and on the Worker, and no step
 * reads a domain.
 */
export function villageFor(denKey: string, biome: BiomeId): Village {
  const seed = villageSeed(denKey);
  const rng = createRng(seed);
  const forage: MaterialId[] = biomeForageMaterials(biome)
    .map((material) => material.id)
    .filter(isMaterialId);
  const first = forage[0];
  if (first === undefined) throw new RangeError(`no forage materials for biome ${biome}`);
  const speciality = biomeExtraBit(seed) === 0 ? first : (forage[1] ?? first);
  const specialities = [speciality, ...forage.filter((material) => material !== speciality)];
  const patron = patronFor(biome, rng.nextFloat());
  const name = villageName(denKey, biome);
  const greetings = greetingLines(rng, name, speciesName(patron), materialName(speciality));
  return {
    id: seed.slice(0, 16),
    name,
    biome,
    patron,
    speciality,
    specialities,
    greetings,
  };
}

/** The lowest bit of the seed's first byte picks which forage material leads. */
function biomeExtraBit(seed: string): number {
  return Number.parseInt(seed.slice(0, 2), 16) & 1;
}

/** A weighted pick from the biome's spawn table: common > uncommon > rare. */
function patronFor(biome: BiomeId, roll: number): SpeciesId {
  const table = SPAWN_TABLES[biome];
  const pool: SpeciesId[] = [];
  const weights: number[] = [];
  for (const rarity of RARITY_TIERS) {
    for (const species of table[rarity]) {
      pool.push(species);
      weights.push(PATRON_WEIGHT[rarity]);
    }
  }
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  let target = roll * total;
  for (let i = 0; i < pool.length; i++) {
    target -= weights[i] ?? 0;
    const id = pool[i];
    if (target < 0 && id !== undefined) return id;
  }
  const last = pool[pool.length - 1];
  if (last === undefined) throw new RangeError(`no spawn table for biome ${biome}`);
  return last;
}

const GREETINGS: readonly ((village: string, patron: string, good: string) => string)[] = [
  (village, patron) => `Welcome to ${village}. Our ${patron} keep the gate.`,
  (village, _patron, good) => `${village} is known for its ${good} — mind the stalls.`,
  (village, patron) => `A ${patron} lifts its head as you pass through ${village}.`,
  (_village, patron) => `Nobody here agrees about the ${patron}, but everyone keeps one.`,
  (village, _patron, good) => `The ${good} from ${village} travels well.`,
  (_village, patron, good) => `Traders say a ${patron} brings good ${good} to the market.`,
];

/** Three distinct plain-words greetings, shuffled by the village's own rng. */
function greetingLines(
  rng: ReturnType<typeof createRng>,
  name: string,
  patron: string,
  good: string,
): readonly string[] {
  const order = GREETINGS.map((line) => line);
  for (let i = order.length - 1; i > 0; i--) {
    const j = rng.nextInt(0, i + 1);
    const a = order[i];
    const b = order[j];
    if (a !== undefined && b !== undefined) {
      order[i] = b;
      order[j] = a;
    }
  }
  return order.slice(0, 3).map((line) => line(name, patron, good));
}
