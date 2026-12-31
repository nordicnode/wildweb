import variantsJson from "../../data/creature-variants.json";
import type { Rng } from "./rng";
import type { BiomeId } from "./types";
import type { PhaseId } from "./world/clock";

// Creature variants (ADR-0039): rare looks layered on top of a genome, data
// driven by data/creature-variants.json. This module is pure and knows only
// the data: which variants a wild egg rolls under its capture context, how
// they pass to offspring (recessive alleles), how they combine (one per
// group) and how they name the creature. The composer draws them.

export type VariantTier = "biome" | "rare" | "epic" | "event" | "legendary";
export type VariantInherit = "recessive" | "palette" | "none";
export type VariantSource = "wild" | "blighted-den" | "titan" | "event";

export type VariantTint = { h: number; c: number; l: number; mix: number };

export type VariantShow = {
  tint?: VariantTint;
  overlay?: VariantOverlay;
  /** Colour of the variant's own glow or markings. */
  fx?: string;
  /** Alpha for non-outline pixels (translucent variants). */
  alpha?: number;
  /** Size multiplier on the size gene (size variants); above 1 also lifts the ordinary fit box. */
  scale?: number;
  eyes?: "glow" | "red";
  keepAccent?: boolean;
  shiny?: boolean;
  chimera?: boolean;
};

export const VARIANT_OVERLAYS = [
  "sparkle-frame",
  "snowcap",
  "cracks",
  "biolum",
  "moss",
  "facets",
  "sparks",
  "veins",
  "tiger",
  "rosettes",
  "runes",
  "aura",
  "moonspots",
  "ghost",
] as const;
export type VariantOverlay = (typeof VARIANT_OVERLAYS)[number];

export type VariantSpec = {
  id: string;
  prefix: string;
  badge: string;
  tier: VariantTier;
  /** At most one variant of each group is expressed. */
  group: string;
  inherit: VariantInherit;
  cleansable?: boolean;
  /** Chance per wild egg when `when` matches. */
  odds: number;
  when?: {
    biomes?: readonly BiomeId[];
    phases?: readonly PhaseId[];
    weathers?: readonly string[];
    source?: VariantSource;
  };
  show: VariantShow;
};

type VariantsData = { version: number; maxExpressed: number; variants: VariantSpec[] };

const DATA = variantsJson as unknown as VariantsData;

export const CREATURE_VARIANTS: readonly VariantSpec[] = DATA.variants;
export const MAX_EXPRESSED_VARIANTS = DATA.maxExpressed;
const BY_ID = new Map(CREATURE_VARIANTS.map((v) => [v.id, v] as const));

export function getVariant(id: string): VariantSpec | undefined {
  return BY_ID.get(id);
}

export function isVariantId(id: string): boolean {
  return BY_ID.has(id);
}

/** Variants a genome stores in `variants` (shiny and chimera live in their own genes). */
export function isStoredVariant(id: string): boolean {
  const v = BY_ID.get(id);
  return v !== undefined && v.inherit !== "palette" && v.show.chimera !== true;
}

/** Where and when an egg was found; decides which context variants can roll. */
export type CaptureContext = {
  biome?: BiomeId;
  phase?: PhaseId;
  weather?: string;
  source?: VariantSource;
};

/** Whether a variant's conditions hold. A variant with a source needs that source. */
export function variantApplies(v: VariantSpec, ctx: CaptureContext): boolean {
  const when = v.when;
  if (!when) return (ctx.source ?? "wild") === "wild" || ctx.source === "blighted-den";
  if (when.source !== undefined && when.source !== (ctx.source ?? "wild")) return false;
  const anyOf = <T>(list: readonly T[] | undefined, value: T | undefined) =>
    list === undefined || (value !== undefined && list.includes(value));
  // Biome and weather lists are alternatives: a frost creature turns up in the
  // highlands or in snowy weather anywhere it snows.
  const place =
    when.biomes === undefined && when.weathers === undefined
      ? true
      : (when.biomes !== undefined && anyOf(when.biomes, ctx.biome)) ||
        (when.weathers !== undefined && anyOf(when.weathers, ctx.weather));
  return place && anyOf(when.phases, ctx.phase);
}

/**
 * Keeps at most one variant per group (the rarer one wins) and at most
 * MAX_EXPRESSED_VARIANTS (rarest first); returns them in data order.
 */
export function normalizeVariants(ids: readonly string[]): string[] {
  const chosen = new Map<string, VariantSpec>();
  for (const v of CREATURE_VARIANTS) {
    if (!ids.includes(v.id)) continue;
    const held = chosen.get(v.group);
    if (!held || v.odds < held.odds) chosen.set(v.group, v);
  }
  return CREATURE_VARIANTS.filter((v) => [...chosen.values()].includes(v))
    .sort((a, b) => a.odds - b.odds)
    .slice(0, MAX_EXPRESSED_VARIANTS)
    .sort((a, b) => CREATURE_VARIANTS.indexOf(a) - CREATURE_VARIANTS.indexOf(b))
    .map((v) => v.id);
}

export type VariantGenes = { variants: string[]; carriers: string[] };

/**
 * Rolls a wild egg's variants under its capture context: each applicable
 * stored variant at its odds; recessive ones also leave carriers (a hidden
 * copy) at 6x their odds, so rare looks can surface in later generations.
 */
export function rollWildVariants(rng: Rng, ctx: CaptureContext): VariantGenes {
  const expressed: string[] = [];
  const carriers: string[] = [];
  for (const v of CREATURE_VARIANTS) {
    if (!isStoredVariant(v.id) || v.odds <= 0) continue;
    const applies = variantApplies(v, ctx);
    const roll = rng.nextFloat();
    if (applies && roll < v.odds) {
      expressed.push(v.id);
    } else if (v.inherit === "recessive" && applies && roll < v.odds * 7) {
      carriers.push(v.id);
    }
  }
  const variants = normalizeVariants(expressed);
  return {
    variants,
    carriers: carriers.filter((id) => !variants.includes(id)),
  };
}

/**
 * Mendelian recessive inheritance: a parent showing a variant passes a copy
 * always, a carrier half the time; a child with two copies shows it, with one
 * carries it. Non-inherited variants (blight, legendary) never pass on.
 */
export function inheritVariants(
  a: { variants?: readonly string[]; carriers?: readonly string[] },
  b: { variants?: readonly string[]; carriers?: readonly string[] },
  rng: Rng,
): VariantGenes {
  const copies = (p: typeof a, id: string) =>
    p.variants?.includes(id) ? 2 : p.carriers?.includes(id) ? 1 : 0;
  const expressed: string[] = [];
  const carriers: string[] = [];
  for (const v of CREATURE_VARIANTS) {
    if (v.inherit !== "recessive") continue;
    const ca = copies(a, v.id);
    const cb = copies(b, v.id);
    if (ca + cb === 0) continue;
    const fromA = rng.nextFloat() < ca / 2;
    const fromB = rng.nextFloat() < cb / 2;
    if (fromA && fromB) expressed.push(v.id);
    else if (fromA || fromB) carriers.push(v.id);
  }
  const variants = normalizeVariants(expressed);
  // A variant pushed out by its group still travels as a carried copy.
  for (const id of expressed) if (!variants.includes(id)) carriers.push(id);
  return { variants, carriers: [...new Set(carriers)].filter((id) => !variants.includes(id)) };
}

/** Removes a cleansable variant (Blighted) from the shown list, e.g. after a cleansing. */
export function cleanseVariant<T extends { variants?: string[] }>(genome: T, id: string): T {
  const v = getVariant(id);
  if (!v?.cleansable || !genome.variants?.includes(id)) return genome;
  return { ...genome, variants: genome.variants.filter((x) => x !== id) };
}

/**
 * Hook for titans and events: grants a legendary variant when its source
 * matches. Legendary variants are never rolled or inherited.
 */
export function grantVariant<T extends { variants?: string[] }>(
  genome: T,
  id: string,
  source: VariantSource,
): T {
  const v = getVariant(id);
  if (v?.tier !== "legendary" || v.when?.source !== source) {
    throw new RangeError(`Variant ${id} cannot be granted by ${source}`);
  }
  return { ...genome, variants: normalizeVariants([...(genome.variants ?? []), id]) };
}
