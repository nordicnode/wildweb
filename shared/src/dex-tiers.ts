import { type CreatureSpeciesId, isCreatureSpeciesId, speciesBiome } from "./creature-species";
import { WEATHER_TABLES } from "./world/weather";

// Dex depth (cohesion audit #8, ADR-0165). After the first catch of a species,
// the dex still has five reasons to meet it again: catch a variant, catch one
// at night, catch one in every weather of its home biome, and breed one. The
// facts are recorded server-side from real events (catch, hatch, breed) in
// `player_dex_tiers` and shown per species as six pips: seen, caught, variant,
// night, every weather, bred. The tier list is pure data so the extension, the
// Worker and the tests agree on what each tier means.

export type DexTierId = "seen" | "caught" | "variant" | "night" | "weathers" | "bred";

export interface DexTierDef {
  id: DexTierId;
  label: string;
  /** Plain words for what the player still has to do (empty state copy). */
  hint: string;
}

export const DEX_TIERS: readonly DexTierDef[] = [
  { id: "seen", label: "Seen", hint: "Meet one in the wild." },
  { id: "caught", label: "Caught", hint: "Catch one or hatch it from an egg." },
  { id: "variant", label: "Variant", hint: "Catch or hatch a variant of this species." },
  { id: "night", label: "At night", hint: "Catch one while its home biome is at night." },
  {
    id: "weathers",
    label: "Every weather",
    hint: "Catch one in every weather of its home biome.",
  },
  { id: "bred", label: "Bred", hint: "Breed an egg of this species." },
];

/** The facts `player_dex_tiers` stores per player and species. */
export interface DexTierFacts {
  variant?: boolean;
  night?: boolean;
  /** Weather ids the species was caught in (at most one per catch). */
  weathers?: readonly string[];
  bred?: boolean;
}

export interface DexTierRecord extends DexTierFacts {
  seen?: boolean;
  caught?: boolean;
}

export interface DexTierView extends DexTierDef {
  done: boolean;
  /** Weathers ticked for the "every weather" tier; 1/0 for the others. */
  progress: number;
  total: number;
}

/** The weather ids that can occur in a species' home biome (the "every weather" tier). */
export function speciesWeatherIds(speciesId: CreatureSpeciesId): string[] {
  if (!isCreatureSpeciesId(speciesId)) {
    return [];
  }
  const biome = speciesBiome(speciesId);
  if (!biome) {
    return [];
  }
  return WEATHER_TABLES[biome].map((entry) => entry.id);
}

/** The six tier pips for one species, in display order. */
export function dexTierViews(speciesId: CreatureSpeciesId, record: DexTierRecord): DexTierView[] {
  const caughtIn = new Set(record.weathers ?? []);
  const needed = speciesWeatherIds(speciesId);
  const ticked = needed.filter((id) => caughtIn.has(id)).length;
  return DEX_TIERS.map((tier) => {
    if (tier.id === "weathers") {
      return {
        ...tier,
        done: needed.length > 0 && ticked === needed.length,
        progress: ticked,
        total: needed.length,
      };
    }
    const flag =
      tier.id === "seen"
        ? record.seen === true
        : tier.id === "caught"
          ? record.caught === true
          : tier.id === "variant"
            ? record.variant === true
            : tier.id === "night"
              ? record.night === true
              : record.bred === true;
    return { ...tier, done: flag, progress: flag ? 1 : 0, total: 1 };
  });
}

export interface DexTierCount {
  done: number;
  total: number;
}

/** How many of the six tiers are complete (for a dex row or the whole dex). */
export function dexTierCount(record: DexTierRecord, speciesId: CreatureSpeciesId): DexTierCount {
  const views = dexTierViews(speciesId, record);
  return { done: views.filter((view) => view.done).length, total: views.length };
}

/** One-line plain text for a dex entry: "3/6 · At night, Every weather 2/4". */
export function dexTierLine(speciesId: CreatureSpeciesId, record: DexTierRecord): string {
  const views = dexTierViews(speciesId, record);
  const done = views.filter((view) => view.done);
  const next = views.find((view) => !view.done);
  const count = `${done.length}/${views.length}`;
  if (!next) {
    return `${count} · complete`;
  }
  const todo =
    next.id === "weathers" && next.total > 0
      ? `${next.label} ${next.progress}/${next.total}`
      : next.label;
  return `${count} · next: ${todo}`;
}

/** The record a fresh player starts with for an unseen species. */
export function emptyDexTierFacts(): Required<DexTierFacts> {
  return { variant: false, night: false, weathers: [], bred: false };
}

/** Merges one recorded event into the facts (server-side mirror of the SQL upsert). */
export function mergeDexTierFacts(
  prev: DexTierFacts | undefined,
  next: DexTierFacts,
): Required<DexTierFacts> {
  const base = { ...emptyDexTierFacts(), ...prev };
  const weathers = new Set<string>([...(base.weathers ?? []), ...(next.weathers ?? [])]);
  return {
    variant: base.variant || next.variant === true,
    night: base.night || next.night === true,
    bred: base.bred || next.bred === true,
    weathers: [...weathers].sort(),
  };
}
