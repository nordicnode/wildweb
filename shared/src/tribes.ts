import { BIOME_IDS, ENERGY, TRIBE_IDS } from "./constants";
import type { BiomeId, TribeId } from "./types";

// Tribes with a stake: weekly biome control (ADR-0160).
//
// The tribe with the most den strength in a biome at the weekly tally controls
// it for the next week: its members catch 10% better there and fight with home
// advantage in that biome's dens. A tribe under 25% of all held den strength is
// the underdog while it stays there: +1 energy cap (and x1.25 Renown once the
// season track lands).

export const TRIBE_CONTROL = {
  /** +10% catch chance in a biome the player's tribe controls (basis points). */
  catchBonusBp: 1_000,
  /** Home advantage there: x1.10 damage dealt, basis points. */
  homeDamageBp: 11_000,
  /** Under 25% of all held den strength is the underdog (basis points). */
  underdogShareBp: 2_500,
  /** Underdog energy cap bonus (apply_energy_cost in migration 0052). */
  underdogEnergyCap: 1,
  /** Underdog Renown multiplier in basis points (seasons, ADR-0161). */
  underdogRenownBp: 12_500,
} as const;

export interface BiomeControlEntry {
  biome: BiomeId;
  tribe: TribeId;
  score: number;
  /** The controller's share of the biome's den strength, in basis points. */
  shareBp: number;
}

export interface TribeStanding {
  tribe: TribeId;
  score: number;
  /** Share of all held den strength, in basis points. */
  shareBp: number;
  underdog: boolean;
}

export interface BiomeControlState {
  /** Monday of the controlled week, YYYY-MM-DD (UTC). */
  weekStart: string;
  /** True when the week's control came from the stored weekly tally. */
  tallied: boolean;
  /** Sum of live den strength across all tribes. */
  total: number;
  biomes: BiomeControlEntry[];
  tribes: TribeStanding[];
}

export const EMPTY_CONTROL_STATE: BiomeControlState = {
  weekStart: "",
  tallied: false,
  total: 0,
  biomes: [],
  tribes: [],
};

function isBiomeId(value: unknown): value is BiomeId {
  return typeof value === "string" && (BIOME_IDS as readonly string[]).includes(value);
}

function isTribeId(value: unknown): value is TribeId {
  return typeof value === "string" && (TRIBE_IDS as readonly string[]).includes(value);
}

function finiteInt(value: unknown, fallback: number): number {
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? Math.round(n) : fallback;
}

/** Strict parser for the Worker answer; unknown biomes, tribes and fields are dropped. */
export function parseBiomeControlState(raw: unknown): BiomeControlState | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return null;
  }
  const record = raw as Record<string, unknown>;
  if (typeof record.weekStart !== "string" || !Array.isArray(record.biomes)) {
    return null;
  }
  const biomes: BiomeControlEntry[] = [];
  const seenBiomes = new Set<string>();
  for (const entry of record.biomes) {
    if (typeof entry !== "object" || entry === null) {
      continue;
    }
    const row = entry as Record<string, unknown>;
    if (!isBiomeId(row.biome) || !isTribeId(row.tribe) || seenBiomes.has(row.biome)) {
      continue;
    }
    seenBiomes.add(row.biome);
    biomes.push({
      biome: row.biome,
      tribe: row.tribe,
      score: finiteInt(row.score, 0),
      shareBp: finiteInt(row.shareBp, 0),
    });
  }
  const tribes: TribeStanding[] = [];
  if (Array.isArray(record.tribes)) {
    for (const entry of record.tribes) {
      if (typeof entry !== "object" || entry === null) {
        continue;
      }
      const row = entry as Record<string, unknown>;
      if (!isTribeId(row.tribe) || tribes.some((t) => t.tribe === row.tribe)) {
        continue;
      }
      tribes.push({
        tribe: row.tribe,
        score: finiteInt(row.score, 0),
        shareBp: finiteInt(row.shareBp, 0),
        underdog: row.underdog === true,
      });
    }
  }
  return {
    weekStart: record.weekStart,
    tallied: record.tallied === true,
    total: finiteInt(record.total, 0),
    biomes,
    tribes,
  };
}

/** The tribe that controls a biome this week, or null. */
export function controllerOf(state: BiomeControlState | null, biome: BiomeId): TribeId | null {
  if (!state) {
    return null;
  }
  return state.biomes.find((entry) => entry.biome === biome)?.tribe ?? null;
}

/** The underdog state for one tribe; an absent tribe holds nothing, so it is one when dens exist. */
export function standingOf(
  state: BiomeControlState | null,
  tribe: TribeId | null,
): Omit<TribeStanding, "tribe"> & { tribe: TribeId | null } {
  if (!tribe) {
    return { tribe: null, score: 0, shareBp: 0, underdog: false };
  }
  const found = state?.tribes.find((entry) => entry.tribe === tribe);
  if (found) {
    return found;
  }
  return { tribe, score: 0, shareBp: 0, underdog: (state?.total ?? 0) > 0 };
}

export function isUnderdog(state: BiomeControlState | null, tribe: TribeId | null): boolean {
  return standingOf(state, tribe).underdog;
}

/** Energy cap for a player: 12, plus 1 while their tribe is the underdog. */
export function energyCapFor(state: BiomeControlState | null, tribe: TribeId | null): number {
  return ENERGY.cap + (isUnderdog(state, tribe) ? TRIBE_CONTROL.underdogEnergyCap : 0);
}

/** Catch chance factor in a biome: 1.10 for the controlling tribe's members, else 1. */
export function catchChanceFactor(
  state: BiomeControlState | null,
  tribe: TribeId | null,
  biome: BiomeId,
): number {
  if (!tribe || controllerOf(state, biome) !== tribe) {
    return 1;
  }
  return 1 + TRIBE_CONTROL.catchBonusBp / 10_000;
}

/** True when the tribe fights with home advantage in the biome's dens. */
export function hasHomeAdvantage(
  state: BiomeControlState | null,
  tribe: TribeId | null,
  biome: BiomeId,
): boolean {
  return tribe !== null && controllerOf(state, biome) === tribe;
}

/** What a renown award becomes for a tribe: x1.25 while underdog (ADR-0161). */
export function underdogRenown(amount: number, underdog: boolean): number {
  return underdog ? Math.floor((amount * TRIBE_CONTROL.underdogRenownBp) / 10_000) : amount;
}

/** Monday 00:00 UTC of the week a moment falls in, YYYY-MM-DD. */
export function controlWeekStart(nowMs: number): string {
  const date = new Date(nowMs);
  const day = date.getUTCDay();
  const sinceMonday = (day + 6) % 7;
  const monday = Date.UTC(
    date.getUTCFullYear(),
    date.getUTCMonth(),
    date.getUTCDate() - sinceMonday,
  );
  return new Date(monday).toISOString().slice(0, 10);
}
