// The World Pulse (ADR-0034): one small row the hourly cron writes with
// `world_tick()` (supabase/migrations/0009_world_pulse.sql). It carries a fresh
// random 128-bit seed drawn by Postgres at tick time and a compact state. The
// extension fetches the current pulse from `GET /world`; everything "alive"
// (weather, spawns) is a pure function of the pulse and the clock, recomputed by
// the Worker from the stored pulse when a player claims something. Future seeds
// do not exist yet, so nobody can compute a future hour's weather or spawns.

import type { BiomeId } from "../types";
import { parsePulseFestivals } from "../village-events";
import { type PulseAbundance, parsePulseAbundance } from "./abundance";
import { type PulseBlight, parsePulseBlight } from "./blight";
import { parsePulseEvents, type WorldEventRecord } from "./events";
import { type PulseMigration, parsePulseMigrations } from "./herds";
import { type PulseVillage, parsePulseVillages } from "./villages";

/** Hours of pulses the database keeps (the current one included). */
export const PULSE_RETENTION_HOURS = 48;

export interface PulseState {
  v: 1;
  /** Weather block seeds: `seed` is the seed of the block's first pulse, `prev` the previous block's. */
  weather: { block: number; seed: string; prev: string };
  /** The seed of the UTC day's first pulse (for daily systems: quests, spotlights). */
  day: { index: number; seed: string };
  /** Catch attempts and catches in the hour before the tick (feeds later sifters). */
  activity: { attempts: number; catches: number };
  /** The Blight grid and the week's hearts (L3, ADR-0037). Absent on pulses written before 0011. */
  blight?: PulseBlight;
  /** Species abundance per biome (L5, ADR-0109), only entries off the base. Absent before 0022. */
  abundance?: PulseAbundance;
  /** Active real-world events copied by world_tick() (E1, ADR-0122). Absent before 0043. */
  events?: WorldEventRecord[];
  /** Active herd migrations (L5b, ADR-0185). Absent before 0064 and when none are live. */
  migrations?: PulseMigration[];
  /** Village stage changes this hour (C7, ADR-0531). Absent when none changed. */
  villages?: PulseVillage[];
  /** Regions whose bustle is a festival today (C10, ADR-0543). Absent when none. */
  festivals?: BiomeId[];
}

export interface WorldPulse {
  /** UTC hour index (hours since the epoch), the same index as encounter slots. */
  hour: number;
  /** 32 hex chars from gen_random_bytes(16). */
  seed: string;
  state: PulseState;
}

const SEED_RE = /^[0-9a-f]{32}$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

/** Validates a pulse from the network or the database; anything malformed is null. */
export function parsePulse(value: unknown): WorldPulse | null {
  if (!isRecord(value) || !isCount(value.hour)) {
    return null;
  }
  if (typeof value.seed !== "string" || !SEED_RE.test(value.seed)) {
    return null;
  }
  const state = value.state;
  if (!isRecord(state) || state.v !== 1) {
    return null;
  }
  const weather = state.weather;
  const day = state.day;
  const activity = state.activity;
  if (
    !isRecord(weather) ||
    !isCount(weather.block) ||
    typeof weather.seed !== "string" ||
    !SEED_RE.test(weather.seed) ||
    typeof weather.prev !== "string" ||
    !SEED_RE.test(weather.prev)
  ) {
    return null;
  }
  if (
    !isRecord(day) ||
    !isCount(day.index) ||
    typeof day.seed !== "string" ||
    !SEED_RE.test(day.seed)
  ) {
    return null;
  }
  const attempts = isRecord(activity) && isCount(activity.attempts) ? activity.attempts : 0;
  const catches = isRecord(activity) && isCount(activity.catches) ? activity.catches : 0;
  const parsed: WorldPulse = {
    hour: value.hour,
    seed: value.seed,
    state: {
      v: 1,
      weather: { block: weather.block, seed: weather.seed, prev: weather.prev },
      day: { index: day.index, seed: day.seed },
      activity: { attempts, catches },
    },
  };
  const blight = parsePulseBlight(state.blight);
  if (blight) {
    parsed.state.blight = blight;
  }
  const abundance = parsePulseAbundance(state.abundance);
  if (abundance && Object.keys(abundance).length > 0) {
    parsed.state.abundance = abundance;
  }
  const events = parsePulseEvents(state.events);
  if (events && events.length > 0) {
    parsed.state.events = events;
  }
  const migrations = parsePulseMigrations(state.migrations);
  if (migrations && migrations.length > 0) {
    parsed.state.migrations = migrations;
  }
  const villages = parsePulseVillages(state.villages);
  if (villages && villages.length > 0) {
    parsed.state.villages = villages;
  }
  const festivals = parsePulseFestivals(state.festivals);
  if (festivals && festivals.length > 0) {
    parsed.state.festivals = festivals;
  }
  return parsed;
}
