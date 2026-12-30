import basesJson from "../../data/creature-bases.json";
import type { CreatureGenome } from "./creature-genome";
import { type CreatureTypes, TYPE_CHART, TYPE_IDS, type TypeId } from "./type-chart";
import type { BiomeId } from "./types";

// Types of the 50 procedural base creatures (ADR-0035 on top of ADR-0033).
// Each base in data/creature-bases.json carries `types` (mono or dual); the
// primary type is always one of its biome's two types. A generated creature
// takes the types of its body's base for now; part-tag voting (design 3.3)
// comes later and will start from these.

type RawBase = { id: string; biome: string; types?: unknown };

function isTypeId(value: unknown): value is TypeId {
  return typeof value === "string" && (TYPE_IDS as readonly string[]).includes(value);
}

/** Validates the base list's typings; throws naming the first bad base. */
export function parseBaseTypes(bases: readonly RawBase[]): ReadonlyMap<string, CreatureTypes> {
  const out = new Map<string, CreatureTypes>();
  for (const base of bases) {
    const types = base.types;
    if (!Array.isArray(types) || types.length < 1 || types.length > 2) {
      throw new Error(`data/creature-bases.json: ${base.id} needs one or two types`);
    }
    if (!types.every(isTypeId)) {
      throw new Error(`data/creature-bases.json: ${base.id} has an unknown type`);
    }
    if (types.length === 2 && types[0] === types[1]) {
      throw new Error(`data/creature-bases.json: ${base.id} repeats a type`);
    }
    const primary = types[0] as TypeId;
    if (TYPE_CHART.types[primary].biome !== (base.biome as BiomeId)) {
      throw new Error(
        `data/creature-bases.json: ${base.id}'s primary type ${primary} is not a ${base.biome} type`,
      );
    }
    out.set(base.id, (types.length === 2 ? [primary, types[1]] : [primary]) as CreatureTypes);
  }
  return out;
}

export const BASE_TYPES: ReadonlyMap<string, CreatureTypes> = parseBaseTypes(
  (basesJson as { bases: RawBase[] }).bases,
);

/** Types of a base creature, or undefined for an unknown base id. */
export function baseTypes(baseId: string): CreatureTypes | undefined {
  return BASE_TYPES.get(baseId);
}

/** Types of a generated creature: those of its body's base. */
export function genomeTypes(genome: Pick<CreatureGenome, "body">): CreatureTypes | undefined {
  return baseTypes(genome.body);
}
