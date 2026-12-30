import { ALL_SWATCHES, BIOME_SWATCHES, SHINY_SWATCHES } from "./creature-palette";
import { CREATURE_BASES, CREATURE_PARTS, type CreatureBase, getBase } from "./creature-parts";
import {
  COMPATIBILITY,
  HEAD_AREA_RATIO,
  type PartKind,
  type PartSlot,
  SEAM_FIT_RATIO,
} from "./creature-skeleton";
import { createRng, type Rng } from "./rng";
import type { BiomeId } from "./types";

// Procedural creature genomes (ADR-0033). A genome names, per part slot, the
// base creature that part comes from, plus palette, pattern, eyes, size and
// mutation genes. It is small (about 200 bytes of JSON), pure data, and
// everything here is deterministic for a given seed.

export const EYE_STYLES = ["bead", "round", "iris", "happy", "glow", "wide"] as const;
export type EyeStyle = (typeof EYE_STYLES)[number];

export const PATTERNS = [
  "none",
  "spots",
  "stripes",
  "saddle",
  "belly",
  "mottled",
  "bands",
] as const;
export type Pattern = (typeof PATTERNS)[number];

export const SIZES = [0, 1, 2, 3] as const;
export type SizeGene = (typeof SIZES)[number];

/** Hue mutation steps of 30 degrees (0 = none). */
export const HUE_STEPS = 12;

/** Child slots a genome fills (the body is always present). */
export const GENOME_SLOTS = ["head", "crest", "wings", "tail", "frontLimbs", "backLimbs"] as const;
export type GenomeSlot = (typeof GENOME_SLOTS)[number];

export type Mutation =
  | `chimera-${GenomeSlot}` // a part the body type would not normally accept
  | "part" // a part from a random base that the body accepts anyway
  | "hue" // a hue-shifted palette
  | "pattern"
  | "palette";

export type CreatureGenome = {
  v: 1;
  body: string;
  head: string;
  crest: string | null;
  wings: string | null;
  tail: string | null;
  frontLimbs: string | null;
  backLimbs: string | null;
  eyes: EyeStyle;
  /** Swatch ids for primary, secondary and accent: a biome or shiny swatch, or `<base>.p|s|a`. */
  palette: [string, string, string];
  hue: number;
  pattern: Pattern;
  size: SizeGene;
  shiny: boolean;
  mutations: Mutation[];
};

export const MUTATION_RATE = 0.02;
export const SHINY_RATE = 1 / 256;

// --- palette ids -------------------------------------------------------------

const NATURAL_KEYS = ["p", "s", "a"] as const;

export function isSwatchId(id: string): boolean {
  if (ALL_SWATCHES.some((s) => s.id === id)) {
    return true;
  }
  const dot = id.lastIndexOf(".");
  return (
    dot > 0 &&
    CREATURE_BASES.has(id.slice(0, dot)) &&
    (NATURAL_KEYS as readonly string[]).includes(id.slice(dot + 1))
  );
}

export function naturalPalette(baseId: string): [string, string, string] {
  return [`${baseId}.p`, `${baseId}.s`, `${baseId}.a`];
}

// --- compatibility -------------------------------------------------------------

function kindAllowed(body: CreatureBase, slot: GenomeSlot, kind: PartKind | undefined): boolean {
  if (!kind) {
    return false;
  }
  const table = COMPATIBILITY[body.type];
  const list: readonly string[] =
    slot === "frontLimbs" || slot === "backLimbs"
      ? table.limbs
      : slot === "head"
        ? table.head
        : slot === "tail"
          ? table.tail
          : slot === "wings"
            ? table.wings
            : table.crest;
  return list.includes(kind);
}

/** Limbs are required where the body has its own legs and impossible where it has none. */
export function slotRequired(bodyId: string, slot: GenomeSlot): boolean {
  const body = getBase(bodyId);
  if (slot === "head") {
    return true;
  }
  return (slot === "frontLimbs" || slot === "backLimbs") && hasOwn(body, slot);
}

function hasOwn(body: CreatureBase, slot: PartSlot): boolean {
  return body.parts.body.own?.includes(slot) ?? false;
}

function withinRatio(a: number, b: number, ratio: number): boolean {
  return a <= b * ratio && b <= a * ratio;
}

export type SlotCheck = { ok: true } | { ok: false; reason: string };

/**
 * Whether the part of `partBaseId` may fill `slot` on a creature with body
 * `bodyId`. `chimera` lifts the body-type kind table (a mutation), never the
 * fit rules or socket rules.
 */
export function checkSlot(
  bodyId: string,
  slot: GenomeSlot,
  partBaseId: string | null,
  chimera = false,
): SlotCheck {
  const body = getBase(bodyId);
  if (partBaseId === null) {
    return slotRequired(bodyId, slot) ? { ok: false, reason: `${slot} is required` } : { ok: true };
  }
  const donor = CREATURE_BASES.get(partBaseId);
  if (!donor) {
    return { ok: false, reason: `unknown base ${partBaseId}` };
  }
  const part = donor.parts[slot];
  if (!part) {
    return { ok: false, reason: `${partBaseId} has no ${slot}` };
  }
  if ((slot === "frontLimbs" || slot === "backLimbs") && !hasOwn(body, slot)) {
    return { ok: false, reason: `${bodyId} has no ${slot} socket` };
  }
  if (!chimera && !kindAllowed(body, slot, part.kind)) {
    return { ok: false, reason: `${body.type} body does not take ${part.kind} ${slot}` };
  }
  const own = body.parts[slot];
  if (
    slot !== "crest" &&
    own?.seam &&
    part.seam &&
    !withinRatio(own.seam, part.seam, SEAM_FIT_RATIO)
  ) {
    return { ok: false, reason: `${slot} seam does not fit` };
  }
  if (slot === "head" && !withinRatio(body.parts.head.px, part.px, HEAD_AREA_RATIO)) {
    return { ok: false, reason: "head is out of scale with the body" };
  }
  return { ok: true };
}

/** Every base whose part fits `slot` on this body, in base order. */
export function compatibleParts(bodyId: string, slot: GenomeSlot, chimera = false): string[] {
  return CREATURE_PARTS.bases
    .filter((base) => checkSlot(bodyId, slot, base.id, chimera).ok)
    .map((base) => base.id);
}

export function validateGenome(genome: CreatureGenome): string[] {
  const problems: string[] = [];
  if (genome.v !== 1) {
    problems.push("unknown genome version");
  }
  if (!CREATURE_BASES.has(genome.body)) {
    return [...problems, `unknown body ${genome.body}`];
  }
  for (const slot of GENOME_SLOTS) {
    const check = checkSlot(
      genome.body,
      slot,
      genome[slot],
      genome.mutations.includes(`chimera-${slot}`),
    );
    if (!check.ok) {
      problems.push(check.reason);
    }
  }
  if (!EYE_STYLES.includes(genome.eyes)) problems.push("unknown eyes");
  if (!PATTERNS.includes(genome.pattern)) problems.push("unknown pattern");
  if (!SIZES.includes(genome.size)) problems.push("unknown size");
  if (!Number.isInteger(genome.hue) || genome.hue < 0 || genome.hue >= HUE_STEPS) {
    problems.push("hue out of range");
  }
  if (genome.palette.length !== 3 || !genome.palette.every(isSwatchId)) {
    problems.push("unknown palette swatch");
  }
  return problems;
}

export function isCreatureGenome(value: unknown): value is CreatureGenome {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const g = value as Partial<CreatureGenome>;
  if (
    g.v !== 1 ||
    typeof g.body !== "string" ||
    typeof g.head !== "string" ||
    !Array.isArray(g.palette) ||
    !Array.isArray(g.mutations)
  ) {
    return false;
  }
  try {
    return validateGenome(g as CreatureGenome).length === 0;
  } catch {
    return false;
  }
}

/** Every part comes from one base, in its natural colours: the founder look. */
export function founderGenome(baseId: string): CreatureGenome {
  const base = getBase(baseId);
  const own = (slot: GenomeSlot) => (base.parts[slot] ? baseId : null);
  return {
    v: 1,
    body: baseId,
    head: baseId,
    crest: own("crest"),
    wings: own("wings"),
    tail: own("tail"),
    frontLimbs: own("frontLimbs"),
    backLimbs: own("backLimbs"),
    eyes: "round",
    palette: naturalPalette(baseId),
    hue: 0,
    pattern: "none",
    size: 2,
    shiny: false,
    mutations: [],
  };
}

// --- random wild genomes -------------------------------------------------------

/**
 * The RNG for genomes and eggs. ADR-0033 added its own avalanche here because
 * `createRng`'s old FNV-1a seed hash was weak for seeds differing only in their
 * last character; ADR-0038 fixed that in `createRng` itself, so this is now an
 * alias kept for callers and readability.
 */
export function creatureRng(seed: string): Rng {
  return createRng(seed);
}

function pick<T>(rng: Rng, items: readonly T[]): T {
  return items[rng.nextInt(0, items.length)] as T;
}

function weightedPick<T>(rng: Rng, items: ReadonlyArray<readonly [T, number]>): T {
  const total = items.reduce((sum, [, w]) => sum + w, 0);
  let roll = rng.nextFloat() * total;
  for (const [item, weight] of items) {
    roll -= weight;
    if (roll < 0) {
      return item;
    }
  }
  return (items[items.length - 1] as readonly [T, number])[0];
}

/** Chance an optional slot is filled, depending on whether the body's own base had one. */
const PRESENCE: Readonly<Record<"crest" | "wings" | "tail", { own: number; other: number }>> = {
  crest: { own: 0.85, other: 0.3 },
  wings: { own: 0.9, other: 0.08 },
  tail: { own: 0.95, other: 0.15 },
};

function choosePart(
  rng: Rng,
  body: CreatureBase,
  slot: GenomeSlot,
  biome: BiomeId,
  candidates: string[],
): string {
  const own = candidates.includes(body.id) ? body.id : null;
  if (own && rng.nextFloat() < 0.3) {
    return own;
  }
  const local = candidates.filter((id) => getBase(id).biome === biome);
  if (local.length > 0 && rng.nextFloat() < 0.55) {
    return pick(rng, local);
  }
  void slot;
  return pick(rng, candidates);
}

export type RandomGenomeOptions = {
  /** Biome the creature is native to: its body comes from there; parts and palette lean to it. */
  biome?: BiomeId;
  /** Chance of one mutation; defaults to MUTATION_RATE. */
  mutationRate?: number;
  /** Chance of a shiny; defaults to SHINY_RATE. */
  shinyRate?: number;
  /**
   * Weight of each candidate body (bases of the biome). Defaults to 1, or 0.15
   * for the two rare bases. Wild spawns (ADR-0038) shift it by rarity and by
   * the World Pulse's species multipliers.
   */
  bodyWeight?: (base: CreatureBase) => number;
};

/** A wild creature, deterministic for `seed`. */
export function randomGenome(
  seed: number | string,
  options: RandomGenomeOptions = {},
): CreatureGenome {
  const rng = creatureRng(`genome:${seed}`);
  const bases = CREATURE_PARTS.bases;
  const biome = options.biome ?? pick(rng, bases).biome;
  // Wild creatures grow on a body native to their biome; rare bodies are rarer.
  const body = weightedPick(
    rng,
    bases
      .filter((b) => b.biome === biome)
      .map((b) => [b, options.bodyWeight ? options.bodyWeight(b) : b.rare ? 0.15 : 1] as const),
  );
  const genome = founderGenome(body.id);
  for (const slot of GENOME_SLOTS) {
    const candidates = compatibleParts(body.id, slot);
    if (slot === "head" || slotRequired(body.id, slot)) {
      genome[slot] = choosePart(rng, body, slot, biome, candidates);
      continue;
    }
    if (slot === "frontLimbs" || slot === "backLimbs") {
      genome[slot] = null; // body has no socket for it
      continue;
    }
    const presence = PRESENCE[slot];
    const chance = body.parts[slot] ? presence.own : presence.other;
    genome[slot] =
      candidates.length > 0 && rng.nextFloat() < chance
        ? choosePart(rng, body, slot, biome, candidates)
        : null;
  }
  // Front and back legs usually come from the same animal.
  if (genome.frontLimbs && genome.backLimbs && rng.nextFloat() < 0.7) {
    if (checkSlot(body.id, "backLimbs", genome.frontLimbs).ok) {
      genome.backLimbs = genome.frontLimbs;
    }
  }
  genome.eyes = pick(rng, EYE_STYLES);
  genome.pattern = weightedPick(
    rng,
    PATTERNS.map((p) => [p, p === "none" ? 4 : 1] as const),
  );
  genome.size = pick(rng, SIZES);
  if (rng.nextFloat() < 0.35) {
    const donor = pick(
      rng,
      [genome.body, genome.head, genome.tail].filter((id): id is string => id !== null),
    );
    genome.palette = naturalPalette(donor);
  } else {
    const local = BIOME_SWATCHES.filter((s) => s.biome === biome);
    genome.palette = [
      pick(rng, rng.nextFloat() < 0.75 ? local : BIOME_SWATCHES).id,
      pick(rng, rng.nextFloat() < 0.6 ? local : BIOME_SWATCHES).id,
      pick(rng, BIOME_SWATCHES).id,
    ];
  }
  if (rng.nextFloat() < (options.mutationRate ?? MUTATION_RATE)) {
    mutate(genome, rng);
  }
  if (rng.nextFloat() < (options.shinyRate ?? SHINY_RATE)) {
    makeShiny(genome, rng);
  }
  return genome;
}

function makeShiny(genome: CreatureGenome, rng: Rng): void {
  genome.shiny = true;
  genome.palette = [pick(rng, SHINY_SWATCHES).id, genome.palette[1], genome.palette[2]];
}

/**
 * Applies one mutation in place: a chimera part (any base, even one the body
 * type would refuse), a hue step, a new pattern or a new swatch.
 */
export function mutate(genome: CreatureGenome, rng: Rng): Mutation {
  const kind = weightedPick<"chimera" | "hue" | "pattern" | "palette">(rng, [
    ["chimera", 40],
    ["hue", 25],
    ["pattern", 20],
    ["palette", 15],
  ]);
  if (kind === "chimera") {
    const slots = GENOME_SLOTS.filter(
      (slot) => compatibleParts(genome.body, slot, true).length > 0,
    );
    const slot = pick(rng, slots);
    const id = pick(rng, compatibleParts(genome.body, slot, true));
    genome[slot] = id;
    const flag: Mutation = `chimera-${slot}`;
    const needsFlag = !checkSlot(genome.body, slot, id).ok;
    genome.mutations = genome.mutations.filter((m) => m !== flag);
    if (needsFlag) {
      genome.mutations.push(flag);
      return flag;
    }
    return addFlag(genome, "part", () => {});
  }
  if (kind === "hue") {
    return addFlag(genome, "hue", () => {
      genome.hue = (genome.hue + rng.nextInt(1, HUE_STEPS)) % HUE_STEPS;
    });
  }
  if (kind === "pattern") {
    return addFlag(genome, "pattern", () => {
      genome.pattern = pick(
        rng,
        PATTERNS.filter((p) => p !== genome.pattern),
      );
    });
  }
  return addFlag(genome, "palette", () => {
    const channel = rng.nextInt(0, 3);
    genome.palette[channel] = pick(rng, BIOME_SWATCHES).id;
  });
}

function addFlag(genome: CreatureGenome, flag: Mutation, apply: () => void): Mutation {
  apply();
  if (!genome.mutations.includes(flag)) {
    genome.mutations.push(flag);
  }
  return flag;
}

// --- breeding ---------------------------------------------------------------------

export type BreedResult = {
  child: CreatureGenome;
  mutated: Mutation | null;
  /** Parents' bodies came from different biomes. */
  crossBiome: boolean;
};

/**
 * A child genome from two parents (ADR-0033, living-world design 3.1): each
 * slot comes from one parent (head and crest usually together), palette
 * channels mix, and there is a MUTATION_RATE chance of one mutation and a
 * SHINY_RATE chance of a shiny. Parts that do not fit the child's body fall
 * back to the other parent's, then to the body's own.
 */
export function breed(a: CreatureGenome, b: CreatureGenome, seed: number | string): BreedResult {
  const rng = creatureRng(`breed:${seed}`);
  const parents = [a, b] as const;
  const bodyParent = rng.nextInt(0, 2);
  const child = founderGenome((parents[bodyParent] as CreatureGenome).body);
  child.mutations = [];
  const crossBiome = getBase(a.body).biome !== getBase(b.body).biome;
  let headParent = rng.nextInt(0, 2);
  for (const slot of GENOME_SLOTS) {
    let first = rng.nextInt(0, 2);
    if (slot === "head") headParent = first;
    if (slot === "crest" && rng.nextFloat() < 0.7) first = headParent;
    const order = [parents[first], parents[1 - first]] as CreatureGenome[];
    let chosen: string | null | undefined;
    for (const parent of order) {
      const value = parent[slot];
      const chimera = parent.mutations.includes(`chimera-${slot}`);
      if (checkSlot(child.body, slot, value, chimera).ok) {
        chosen = value;
        if (value !== null && chimera && !checkSlot(child.body, slot, value).ok) {
          child.mutations.push(`chimera-${slot}`);
        }
        break;
      }
    }
    if (chosen === undefined) {
      const own = getBase(child.body).parts[slot] ? child.body : null;
      chosen = checkSlot(child.body, slot, own).ok
        ? own
        : pick(rng, compatibleParts(child.body, slot));
    }
    (child as Record<GenomeSlot, string | null>)[slot] = chosen;
  }
  child.eyes = (parents[rng.nextInt(0, 2)] as CreatureGenome).eyes;
  child.pattern = (parents[rng.nextInt(0, 2)] as CreatureGenome).pattern;
  child.hue = (parents[rng.nextInt(0, 2)] as CreatureGenome).hue;
  child.palette = [0, 1, 2].map(
    (i) => (parents[rng.nextInt(0, 2)] as CreatureGenome).palette[i] as string,
  ) as [string, string, string];
  if (crossBiome && rng.nextFloat() < 0.25) {
    // Hybrids sometimes wear one parent's main colour as the other's markings.
    child.palette[1] = (parents[1 - bodyParent] as CreatureGenome).palette[0];
  }
  const mid = (a.size + b.size) / 2 + rng.nextInt(-1, 2) * 0.5;
  child.size = Math.min(3, Math.max(0, Math.round(mid))) as SizeGene;
  child.shiny = SHINY_SWATCHES.some((s) => s.id === child.palette[0]);
  for (const flag of ["hue", "pattern", "palette"] as const) {
    if (a.mutations.includes(flag) || b.mutations.includes(flag)) {
      child.mutations.push(flag);
    }
  }
  let mutated: Mutation | null = null;
  if (rng.nextFloat() < MUTATION_RATE) {
    mutated = mutate(child, rng);
  }
  if (rng.nextFloat() < SHINY_RATE) {
    makeShiny(child, rng);
  }
  child.mutations = [...new Set(child.mutations)];
  return { child, mutated, crossBiome };
}

/** Biomes the creature's parts come from; more than one makes it a hybrid. */
export function genomeBiomes(genome: CreatureGenome): BiomeId[] {
  const ids = [genome.body, ...GENOME_SLOTS.map((slot) => genome[slot])].filter(
    (id): id is string => id !== null,
  );
  return [...new Set(ids.map((id) => getBase(id).biome))].sort();
}

export function isHybrid(genome: CreatureGenome): boolean {
  return genomeBiomes(genome).length > 1;
}

// --- names ---------------------------------------------------------------------

/**
 * A species-style name from the parts: the head's first syllable, the body's
 * middle syllable and the tail's (or body's) last. A founder keeps its base name.
 */
export function creatureName(genome: CreatureGenome): string {
  const body = getBase(genome.body);
  const isFounder = GENOME_SLOTS.every(
    (slot) => genome[slot] === (body.parts[slot] ? body.id : null),
  );
  if (isFounder) {
    return body.name;
  }
  const head = getBase(genome.head);
  const tail = genome.tail ? getBase(genome.tail) : body;
  const raw = `${head.syll[0]}${body.syll[1]}${tail.syll[2]}`.toLowerCase();
  const tidy = raw.replace(/(.)\1\1+/g, "$1$1");
  return tidy.charAt(0).toUpperCase() + tidy.slice(1);
}

// --- combinatorics -------------------------------------------------------------------

export type GenomeSpace = {
  bodies: number;
  /** Distinct part assemblies (body + every slot choice), ignoring colours. */
  partCombinations: number;
  eyes: number;
  patterns: number;
  sizes: number;
  hues: number;
  /** Ordered (primary, secondary, accent) swatch triples. */
  paletteTriples: number;
  /** Everything multiplied: distinct genomes without mutations' chimera parts. */
  total: number;
};

export function genomeSpace(): GenomeSpace {
  let partCombinations = 0;
  for (const base of CREATURE_PARTS.bases) {
    let combos = 1;
    for (const slot of GENOME_SLOTS) {
      const options = compatibleParts(base.id, slot).length;
      combos *= options + (slotRequired(base.id, slot) ? 0 : 1);
    }
    partCombinations += combos;
  }
  const swatches = ALL_SWATCHES.length + CREATURE_PARTS.bases.length * NATURAL_KEYS.length;
  const paletteTriples = swatches ** 3;
  const total =
    partCombinations *
    EYE_STYLES.length *
    PATTERNS.length *
    SIZES.length *
    HUE_STEPS *
    paletteTriples;
  return {
    bodies: CREATURE_PARTS.bases.length,
    partCombinations,
    eyes: EYE_STYLES.length,
    patterns: PATTERNS.length,
    sizes: SIZES.length,
    hues: HUE_STEPS,
    paletteTriples,
    total,
  };
}
