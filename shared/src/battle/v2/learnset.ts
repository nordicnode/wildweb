import archetypesJson from "../../../../data/archetypes.json";
import partTechniquesJson from "../../../../data/part-techniques.json";
import scrollsJson from "../../../../data/scrolls.json";
import { BASE_TYPES, baseTypes } from "../../creature-types";
import { createRng } from "../../rng";
import type { AttackTypeId, TypeId } from "../../type-chart";
import { isTechniqueId, TECHNIQUE_IDS, TECHNIQUES, type Technique } from "./techniques";

// Archetype learnsets, technique scrolls and part techniques (battle v2 D7 /
// B5, ADR-0195, creature-depth 5.4). A creature knows the learnset moves of
// its archetype up to its level, the techniques its parts unlock (ADR-0033
// tags read from the genome) and every scroll technique it has been taught.
// It equips up to four of those as its loadout (loadout.ts).

export const LEARNSET_LEVELS: readonly number[] = [1, 5, 9, 13, 17, 22, 27, 33, 40];

export type LearnsetEntry = { level: number; technique: string };

export type Archetype = {
  /** Primary type first, optional secondary second. */
  types: readonly TypeId[];
  /** The archetype's two or three signatures (all part of its learnset). */
  signatures: readonly string[];
  learnset: readonly LearnsetEntry[];
};

export type ArchetypeData = Readonly<Record<string, Archetype>>;

/** A genome's parts in the shape the part tags need (a subset of CreatureGenome). */
export type GenomeParts = {
  wings?: string | null;
  features?: Partial<Record<string, { kind: string; size: number }>>;
};

export type PartTechniquesData = {
  slots: Readonly<Record<string, readonly string[]>>;
  features: Readonly<Record<string, readonly string[]>>;
};

export type Scroll = {
  id: string;
  technique: string;
  type: AttackTypeId;
  reusable: true;
};

function fail(message: string): never {
  throw new Error(`data/archetypes.json: ${message}`);
}

/** Validates the bundled archetype data; throws naming the first problem. */
export function parseArchetypes(
  raw: unknown,
  levels: readonly number[] = LEARNSET_LEVELS,
): ArchetypeData {
  const root = raw as { version?: unknown; levels?: unknown; archetypes?: unknown };
  if (root.version !== 1 || root.archetypes === null || typeof root.archetypes !== "object") {
    fail("needs version 1 and an archetypes map");
  }
  const twoAtOne = [1, ...levels];
  if (
    !Array.isArray(root.levels) ||
    root.levels.length !== twoAtOne.length ||
    root.levels.some((lvl, i) => lvl !== twoAtOne[i])
  ) {
    fail("levels must match the learnset schedule");
  }
  const out: Record<string, Archetype> = {};
  for (const [id, value] of Object.entries(root.archetypes as Record<string, unknown>)) {
    const types = baseTypes(id);
    if (!types) {
      fail(`${id} is not a base creature`);
    }
    const entry = value as { s?: unknown; l?: unknown };
    const allowed = new Set<string>([...types, "plain"]);
    const techniqueAt = (rawIndex: unknown): string => {
      if (
        typeof rawIndex !== "number" ||
        !Number.isInteger(rawIndex) ||
        rawIndex < 0 ||
        rawIndex >= TECHNIQUE_IDS.length
      ) {
        fail(`${id} teaches an unknown technique`);
      }
      return TECHNIQUE_IDS[rawIndex] as string;
    };
    if (!Array.isArray(entry.s) || entry.s.length < 2 || entry.s.length > 3) {
      fail(`${id} needs 2-3 technique signatures`);
    }
    const signatures = entry.s.map(techniqueAt);
    if (!Array.isArray(entry.l) || entry.l.length !== twoAtOne.length) {
      fail(`${id} needs one technique per level`);
    }
    const seen = new Set<string>();
    let levelOnePlain = 0;
    let levelOnePrimary = 0;
    const learnset: LearnsetEntry[] = [];
    (entry.l as unknown[]).forEach((rawIndex, index) => {
      const technique = techniqueAt(rawIndex);
      const level = twoAtOne[index] as number;
      if (seen.has(technique)) {
        fail(`${id} teaches ${technique} twice`);
      }
      seen.add(technique);
      const tech = TECHNIQUES.find((t) => t.id === technique) as Technique;
      if (!allowed.has(tech.type)) {
        fail(`${id} teaches ${technique} of a type it does not have`);
      }
      if (level === 1) {
        if (tech.type === "plain") {
          levelOnePlain += 1;
        } else if (tech.type === types[0]) {
          levelOnePrimary += 1;
        }
      }
      learnset.push({ level, technique });
    });
    if (levelOnePlain !== 1 || levelOnePrimary !== 1) {
      fail(`${id} must teach one Plain and one primary-type technique at level 1`);
    }
    for (const signature of signatures) {
      if (!seen.has(signature)) {
        fail(`${id} signature ${signature} is not in its learnset`);
      }
    }
    out[id] = {
      types,
      signatures,
      learnset,
    };
  }
  for (const baseId of BASE_TYPES.keys()) {
    if (!Object.hasOwn(out, baseId)) {
      fail(`missing archetype for ${baseId}`);
    }
  }
  return out;
}

/** Bundled archetypes: one per body-plan base creature for now. */
export const ARCHETYPES: ArchetypeData = parseArchetypes(archetypesJson);

/** Validates part technique tags: slot ids and feature kinds with known technique ids. */
export function parsePartTechniques(raw: unknown): PartTechniquesData {
  const root = raw as { version?: unknown; slots?: unknown; features?: unknown };
  const bad = (message: string): never => {
    throw new Error(`data/part-techniques.json: ${message}`);
  };
  if (root.version !== 1) {
    bad("needs version 1");
  }
  const readMap = (map: unknown, label: string): Record<string, string[]> => {
    if (map === null || typeof map !== "object") {
      bad(`${label} must be a map`);
    }
    const out: Record<string, string[]> = {};
    for (const [key, list] of Object.entries(map as Record<string, unknown>)) {
      if (!Array.isArray(list) || list.length === 0) {
        bad(`${label}.${key} needs technique ids`);
      }
      const ids = list as unknown[];
      if (!ids.every((t) => typeof t === "string" && isTechniqueId(t))) {
        bad(`${label}.${key} lists an unknown technique`);
      }
      out[key] = [...(ids as string[])];
    }
    return out;
  };
  return {
    slots: readMap(root.slots, "slots"),
    features: readMap(root.features, "features"),
  };
}

export const PART_TECHNIQUES: PartTechniquesData = parsePartTechniques(partTechniquesJson);

export function parseScrolls(raw: unknown): readonly Scroll[] {
  const root = raw as { version?: unknown; scrolls?: unknown };
  if (root.version !== 1 || !Array.isArray(root.scrolls)) {
    throw new Error("data/scrolls.json: needs version 1 and a scrolls list");
  }
  const out: Scroll[] = [];
  const seen = new Set<string>();
  for (const technique of root.scrolls as unknown[]) {
    if (typeof technique !== "string" || seen.has(technique) || !isTechniqueId(technique)) {
      throw new Error("data/scrolls.json: scroll must name a known technique once");
    }
    seen.add(technique);
    const tech = TECHNIQUES.find((t) => t.id === technique) as Technique;
    out.push({ id: `scroll-${technique}`, technique, type: tech.type, reusable: true });
  }
  for (const technique of TECHNIQUE_IDS) {
    if (!seen.has(technique)) {
      throw new Error(`data/scrolls.json: missing scroll for ${technique}`);
    }
  }
  return out;
}

export const SCROLLS: readonly Scroll[] = parseScrolls(scrollsJson);

const SCROLL_BY_ID = new Map(SCROLLS.map((scroll) => [scroll.id, scroll]));

export function isScrollId(value: unknown): value is string {
  return typeof value === "string" && SCROLL_BY_ID.has(value);
}

export function getScroll(id: string): Scroll | undefined {
  return SCROLL_BY_ID.get(id);
}

/** Whether a scroll may teach this creature: matching type or any Plain technique. */
export function canTeach(types: readonly TypeId[], technique: string): boolean {
  const tech = TECHNIQUES.find((t) => t.id === technique);
  if (!tech) {
    return false;
  }
  return tech.type === "plain" || (types as readonly string[]).includes(tech.type);
}

/** Every scroll whose technique this type pair may learn. */
export function scrollsForTypes(types: readonly TypeId[]): readonly Scroll[] {
  return SCROLLS.filter((scroll) => canTeach(types, scroll.technique));
}

/** The archetype record for a species id, or undefined for an unknown id. */
export function archetypeFor(speciesId: string): Archetype | undefined {
  return Object.hasOwn(ARCHETYPES, speciesId) ? ARCHETYPES[speciesId] : undefined;
}

/** Learnset moves unlocked at or below `level`, in learnset order. */
export function learnsetAtLevel(speciesId: string, level: number): string[] {
  const archetype = archetypeFor(speciesId);
  if (!archetype) {
    return [];
  }
  return archetype.learnset.filter((entry) => entry.level <= level).map((entry) => entry.technique);
}

/** Techniques unlocked by the parts present in a genome (ADR-0033 tags). */
export function partTechniquesFor(
  genome: GenomeParts | null | undefined,
  data: PartTechniquesData = PART_TECHNIQUES,
): string[] {
  if (!genome) {
    return [];
  }
  const out: string[] = [];
  for (const [slot, list] of Object.entries(data.slots)) {
    const value = (genome as Record<string, unknown>)[slot];
    if (typeof value === "string" && value.length > 0) {
      for (const technique of list) {
        if (!out.includes(technique)) {
          out.push(technique);
        }
      }
    }
  }
  for (const feature of Object.values(genome.features ?? {})) {
    if (!feature || typeof feature.kind !== "string") {
      continue;
    }
    for (const technique of data.features[feature.kind] ?? []) {
      if (!out.includes(technique)) {
        out.push(technique);
      }
    }
  }
  return out;
}

export type KnownTechniquesInput = {
  speciesId: string;
  level: number;
  genome?: GenomeParts | null;
  /** Scroll-taught technique ids stored on the creature row. */
  taught?: readonly unknown[];
};

/**
 * Every technique a creature knows: learnset moves up to its level, the moves
 * its parts unlock and the scrolls it has been taught, in that order, unique.
 */
export function knownTechniques(input: KnownTechniquesInput): string[] {
  const out: string[] = [];
  const add = (technique: string) => {
    if (isTechniqueId(technique) && !out.includes(technique)) {
      out.push(technique);
    }
  };
  for (const technique of learnsetAtLevel(input.speciesId, input.level)) {
    add(technique);
  }
  for (const technique of partTechniquesFor(input.genome)) {
    add(technique);
  }
  for (const technique of input.taught ?? []) {
    if (typeof technique === "string") {
      add(technique);
    }
  }
  return out;
}

/** Scrolls owned by the player that can still teach a creature something new. */
export function scrollsToLearn(
  types: readonly TypeId[],
  known: readonly string[],
  scrollsOwned: readonly unknown[],
): Array<{ id: string; technique: string; name: string }> {
  const out: Array<{ id: string; technique: string; name: string }> = [];
  const seen = new Set<string>();
  for (const id of scrollsOwned) {
    if (typeof id !== "string" || seen.has(id)) {
      continue;
    }
    const scroll = SCROLL_BY_ID.get(id);
    if (!scroll || known.includes(scroll.technique) || !canTeach(types, scroll.technique)) {
      continue;
    }
    const tech = TECHNIQUES.find((t) => t.id === scroll.technique);
    if (tech) {
      seen.add(id);
      out.push({ id: scroll.id, technique: scroll.technique, name: tech.name });
    }
  }
  return out;
}

/** Type ids of a base species, or an empty list for an unknown id. */
export function speciesTypes(speciesId: string): readonly TypeId[] {
  return baseTypes(speciesId) ?? [];
}

/** Shells paid instead of a scroll when every candidate is already owned (ADR-0705). */
export const SCROLL_FALLBACK_SHELLS = 20;

/** What a scroll reward draws from: the partner's types, or every scroll. */
export type ScrollRewardKind = "type" | "any";

export interface ScrollRewardPick {
  /** The scroll to grant, or null when the shelf already holds every candidate. */
  scrollId: string | null;
  /** SCROLL_FALLBACK_SHELLS when scrollId is null, else 0. */
  shells: number;
}

/**
 * One scroll reward, deterministic per seed (ADR-0705): the seed picks a
 * starting point in the candidate list and owned ids are re-rolled past, so
 * the same quest claim always names the same scroll and never pays a
 * duplicate. `type` candidates are the scrolls whose technique type matches
 * one of `types` (the partner's; Plain scrolls are not a type match), or
 * the Plain scrolls when no types are known, so the reward can always teach
 * the partner. `any` candidates are all 80 scrolls. When every candidate is
 * owned the reward is SCROLL_FALLBACK_SHELLS Shells instead.
 */
export function pickScrollReward(input: {
  seed: string;
  kind: ScrollRewardKind;
  types?: readonly TypeId[];
  owned: readonly string[];
}): ScrollRewardPick {
  const types = input.types ?? [];
  const candidates =
    input.kind === "any"
      ? SCROLLS
      : types.length > 0
        ? SCROLLS.filter((scroll) => (types as readonly string[]).includes(scroll.type))
        : SCROLLS.filter((scroll) => scroll.type === "plain");
  const owned = new Set(input.owned);
  const start = createRng(input.seed).nextInt(0, candidates.length);
  for (let i = 0; i < candidates.length; i++) {
    const scroll = candidates[(start + i) % candidates.length] as Scroll;
    if (!owned.has(scroll.id)) {
      return { scrollId: scroll.id, shells: 0 };
    }
  }
  return { scrollId: null, shells: SCROLL_FALLBACK_SHELLS };
}
