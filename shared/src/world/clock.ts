import type { BiomeId } from "../types";
import { WORLD_BIOMES } from "../worldmap";

// The biome clock (ADR-0034). Every biome runs a 6-hour "web day": dawn 1 h, day
// 2 h, dusk 1 h, night 2 h. Biome i is offset by i hours (WORLD_BIOMES order), so
// the six biomes always sit on six different hours of the web day: at any moment
// exactly two biomes are at night, two in day, one at dawn and one at dusk. The
// clock is a pure function of UTC time: no server state, nothing to fetch.
//
// A 6-hour day (not the player's 24-hour local clock) means someone who only
// browses at lunch still sees every phase of every biome within the week.

export type PhaseId = "dawn" | "day" | "dusk" | "night";

export const PHASE_IDS: readonly PhaseId[] = ["dawn", "day", "dusk", "night"];

export const HOUR_MS = 60 * 60 * 1000;
export const WEB_DAY_HOURS = 6;

/** The phase for each hour of the web day. */
export const PHASE_SCHEDULE: readonly PhaseId[] = ["dawn", "day", "day", "dusk", "night", "night"];

/** Hours each biome's web day is shifted by: its index in WORLD_BIOMES. */
export const CLOCK_OFFSETS: Readonly<Record<BiomeId, number>> = Object.fromEntries(
  WORLD_BIOMES.map((biome, index) => [biome, index]),
) as Record<BiomeId, number>;

/** UTC hour index (hours since the epoch); the same index as encounter slots and pulses. */
export function worldHour(nowMs: number): number {
  return Math.floor(nowMs / HOUR_MS);
}

function mod(value: number, by: number): number {
  return ((value % by) + by) % by;
}

/** Hour of the biome's web day (0-5) during UTC hour `hour`. */
export function webDayHour(biome: BiomeId, hour: number): number {
  return mod(hour - CLOCK_OFFSETS[biome], WEB_DAY_HOURS);
}

export function phaseAtHour(biome: BiomeId, hour: number): PhaseId {
  return PHASE_SCHEDULE[webDayHour(biome, hour)] as PhaseId;
}

export interface PhaseInfo {
  biome: BiomeId;
  phase: PhaseId;
  /** When this phase started and ends, in ms (phases change on the UTC hour). */
  startsAt: number;
  endsAt: number;
  next: PhaseId;
}

export function phaseAt(biome: BiomeId, nowMs: number): PhaseInfo {
  const hour = worldHour(nowMs);
  const phase = phaseAtHour(biome, hour);
  let start = hour;
  while (phaseAtHour(biome, start - 1) === phase) {
    start -= 1;
  }
  let end = hour + 1;
  while (phaseAtHour(biome, end) === phase) {
    end += 1;
  }
  return {
    biome,
    phase,
    startsAt: start * HOUR_MS,
    endsAt: end * HOUR_MS,
    next: phaseAtHour(biome, end),
  };
}

/** Every biome's phase at once (for the Hub map). */
export function phasesAt(nowMs: number): Record<BiomeId, PhaseId> {
  const hour = worldHour(nowMs);
  return Object.fromEntries(
    WORLD_BIOMES.map((biome) => [biome, phaseAtHour(biome, hour)]),
  ) as Record<BiomeId, PhaseId>;
}
