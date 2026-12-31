import { BIOMES } from "../constants";
import type { BiomeId } from "../types";
import type { WorldPulse } from "./pulse";

// Species abundance (living world L5 slice, ADR-0109). Per biome and species an
// abundance A in 0.1-2.0 (stored in thousandths: 100-2000, base 1000) moves once an
// hour inside Postgres `world_tick()` (supabase/migrations/0022_abundance.sql, a
// port of `stepAbundance` below, compared in a parity test):
//
//   A' = A + r (A0 - A) - h C / E        r 0.04, h 0.15, A0 1,
//   E = max(5, 0.5 x players active in the biome), C = catches of the species there.
//
// Overhunting thins a species and it recovers. The maths is integer only (the
// formula is multiplied through by 100 x 2E), so SQL and TypeScript cannot drift.
// Only a species that is not at the base is stored, so the pulse stays small.

export const ABUNDANCE = {
  /** Thousandths: 1000 is the base abundance 1.0. */
  base: 1000,
  min: 100,
  max: 2000,
  /** Recovery per hour, percent of the gap to the base (r = 0.04). */
  recoveryPct: 4,
  /** Harvest pressure h = 0.15, expressed as 15 hundredths. */
  harvestPct: 15,
  /** `E = max(5, 0.5 x active)`, doubled to stay integer: `max(10, active)`. */
  minEffort2: 10,
  /** Below this a species is Scarce: spawns thin out and a catch pays half XP. */
  scarceBelow: 300,
  /** At or above this a species is Abundant (a tag only). */
  abundantFrom: 1500,
} as const;

/** biome -> species -> thousandths, only entries that differ from the base. */
export type PulseAbundance = Partial<Record<BiomeId, Record<string, number>>>;

export type AbundanceLevel = "scarce" | "normal" | "abundant";

export interface AbundanceInputs {
  /** biome -> species -> catches in the hour. */
  catches: Partial<Record<BiomeId, Record<string, number>>>;
  /** biome -> distinct players who attempted a catch there in the hour. */
  players: Partial<Record<BiomeId, number>>;
}

/** One species' next abundance (thousandths), exact integer maths. */
export function nextAbundance(prev: number, catches: number, players: number): number {
  const e2 = Math.max(ABUNDANCE.minEffort2, players);
  const num =
    prev * 100 * e2 +
    ABUNDANCE.recoveryPct * (ABUNDANCE.base - prev) * e2 -
    2 * ABUNDANCE.harvestPct * 1000 * catches;
  const den = 100 * e2;
  // Round half up on an exact integer quotient.
  let next = Math.floor((2 * num + den) / (2 * den));
  // Without catches a thinned or plentiful species always moves at least one
  // thousandth home, so a rounded-away recovery never leaves it stuck off the base.
  if (next === prev && catches === 0 && prev !== ABUNDANCE.base) {
    next += prev < ABUNDANCE.base ? 1 : -1;
  }
  return Math.min(ABUNDANCE.max, Math.max(ABUNDANCE.min, next));
}

/** The hourly step: the previous pulse's table plus the hour's catches. */
export function stepAbundance(
  prev: PulseAbundance | undefined,
  inputs: AbundanceInputs,
): PulseAbundance {
  const out: PulseAbundance = {};
  for (const biome of Object.keys(BIOMES) as BiomeId[]) {
    const species = new Set([
      ...Object.keys(prev?.[biome] ?? {}),
      ...Object.keys(inputs.catches[biome] ?? {}),
    ]);
    const row: Record<string, number> = {};
    for (const id of [...species].sort()) {
      const was = prev?.[biome]?.[id] ?? ABUNDANCE.base;
      const next = nextAbundance(was, inputs.catches[biome]?.[id] ?? 0, inputs.players[biome] ?? 0);
      if (next !== ABUNDANCE.base) {
        row[id] = next;
      }
    }
    if (Object.keys(row).length > 0) {
      out[biome] = row;
    }
  }
  return out;
}

/** A species' abundance in thousandths in a biome this hour (1000 without data). */
export function abundanceOf(
  pulse: Pick<WorldPulse, "state"> | null | undefined,
  biome: BiomeId,
  speciesId: string,
): number {
  return pulse?.state.abundance?.[biome]?.[speciesId] ?? ABUNDANCE.base;
}

export function abundanceLevel(thousandths: number): AbundanceLevel {
  if (thousandths < ABUNDANCE.scarceBelow) return "scarce";
  if (thousandths >= ABUNDANCE.abundantFrom) return "abundant";
  return "normal";
}

/** Catch XP is halved for a Scarce species. */
export function scaleCatchXp(xp: number, level: AbundanceLevel | undefined): number {
  return level === "scarce" ? Math.floor(xp / 2) : xp;
}

/** Spawn-weight multipliers for every species with a stored abundance in the biome. */
export function abundanceWeights(
  pulse: Pick<WorldPulse, "state"> | null | undefined,
  biome: BiomeId,
): Record<string, number> {
  const row = pulse?.state.abundance?.[biome];
  const out: Record<string, number> = {};
  if (row) {
    for (const [id, value] of Object.entries(row)) {
      out[id] = value / ABUNDANCE.base;
    }
  }
  return out;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Validates the pulse member; malformed is null (the pulse then reads as all base). */
export function parsePulseAbundance(value: unknown): PulseAbundance | null {
  if (!isRecord(value)) return null;
  const out: PulseAbundance = {};
  for (const [biome, row] of Object.entries(value)) {
    if (!(biome in BIOMES) || !isRecord(row)) return null;
    const clean: Record<string, number> = {};
    for (const [id, n] of Object.entries(row)) {
      if (!/^[a-z0-9-]{1,40}$/.test(id)) return null;
      if (typeof n !== "number" || !Number.isInteger(n) || n < ABUNDANCE.min || n > ABUNDANCE.max) {
        return null;
      }
      clean[id] = n;
    }
    out[biome as BiomeId] = clean;
  }
  return out;
}
