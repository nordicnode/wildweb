import basesJson from "../../data/creature-bases.json";
import speciesStatsJson from "../../data/species-stats.json";
import { BASE_STAT_RULES, STAT7_KEYS, type Stats7, statTotal } from "./species-stats-rules";

// Validated seven-stat base spreads (ADR-0040). The rules that produce the
// derived entries live in species-stats-rules.ts; this module only loads and
// checks data/species-stats.json.

const RAW_BASES = (basesJson as unknown as { bases: { id: string; rare?: boolean }[] }).bases;

export type SpeciesStatsSource = "design" | "derived";

export interface SpeciesStatsEntry {
  id: string;
  source: SpeciesStatsSource;
  stats: Stats7;
}

export class SpeciesStatsError extends Error {}

/** Validates data/species-stats.json against the base list; throws naming the first problem. */
export function parseSpeciesStats(
  raw: unknown,
  bases: readonly { id: string; rare?: boolean }[] = RAW_BASES,
): ReadonlyMap<string, SpeciesStatsEntry> {
  const list = (raw as { species?: unknown })?.species;
  if (!Array.isArray(list)) {
    throw new SpeciesStatsError("species-stats.json: `species` must be a list");
  }
  const rare = new Map(bases.map((b) => [b.id, b.rare === true]));
  const out = new Map<string, SpeciesStatsEntry>();
  for (const item of list as unknown[]) {
    const entry = item as Partial<SpeciesStatsEntry>;
    const id = entry?.id;
    if (typeof id !== "string" || !rare.has(id)) {
      throw new SpeciesStatsError(`species-stats.json: unknown species ${String(id)}`);
    }
    if (out.has(id)) {
      throw new SpeciesStatsError(`species-stats.json: duplicate species ${id}`);
    }
    if (entry.source !== "design" && entry.source !== "derived") {
      throw new SpeciesStatsError(`species-stats.json: ${id} needs source design|derived`);
    }
    const stats = entry.stats as Partial<Stats7> | undefined;
    const clean = {} as Stats7;
    for (const key of STAT7_KEYS) {
      const value = stats?.[key];
      if (
        typeof value !== "number" ||
        !Number.isInteger(value) ||
        value < BASE_STAT_RULES.min ||
        value > BASE_STAT_RULES.max
      ) {
        throw new SpeciesStatsError(`species-stats.json: ${id}.${key} must be an integer 20-120`);
      }
      clean[key] = value;
    }
    const [lo, hi] = rare.get(id) ? BASE_STAT_RULES.band.rare : BASE_STAT_RULES.band.common;
    const total = statTotal(clean);
    if (total < lo || total > hi) {
      throw new SpeciesStatsError(`species-stats.json: ${id} total ${total} outside ${lo}-${hi}`);
    }
    out.set(id, { id, source: entry.source, stats: clean });
  }
  for (const base of bases) {
    if (!out.has(base.id)) {
      throw new SpeciesStatsError(`species-stats.json: missing species ${base.id}`);
    }
  }
  return out;
}

/** Every species' validated seven-stat base spread. */
export const SPECIES_STATS: ReadonlyMap<string, SpeciesStatsEntry> =
  parseSpeciesStats(speciesStatsJson);

/** Seven-stat base spread of a species, or null for an id this build does not know. */
export function speciesBaseStats7(id: string): Stats7 | null {
  const entry = SPECIES_STATS.get(id);
  return entry ? { ...entry.stats } : null;
}
