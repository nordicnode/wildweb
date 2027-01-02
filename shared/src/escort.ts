import { type Genes, wildTraining } from "./creature-stats";
import { createRng } from "./rng";
import { SPECIES_IDS } from "./species";
import type { SpeciesId } from "./types";

// Caravan escorts and clear the road (Living villages trade S4-S5, ADR-0582).
// Pure rules only: the Worker and Postgres own every check that touches
// stored state. Leg ids are the 39 trade legs of the design (32 road + 7
// sea); the shared trade graph (S1) and trade state (S2) are not on main
// yet, so ids are validated by range only and the aggregate below is what
// the future trade tick will read. Beset state (a Blighted corridor cell)
// likewise waits for the graph, so the KO roll and marauder band here are
// pinned pure rules the S5 endpoint will call, not yet a live battle.

export const ESCORT = {
  /** A post lasts 4 hours. */
  postMs: 4 * 60 * 60 * 1000,
  /** 32 road legs + 7 sea legs (trade design S3). */
  legCount: 39,
  /** Accounts younger than this cannot escort (the clan rule). */
  minAccountAgeMs: 3 * 24 * 60 * 60 * 1000,
  /** Guard-equivalent XP paid when a post ends. */
  xp: 12,
  /** Guard Renown paid when a post ends, under the 60/day cap (ADR-0161). */
  renown: 2,
  /** Cargo units per player per UTC day once the leg graph lands. */
  cargoDailyCap: 6,
  /** Beset-leg KO risk per hour, basis points (S5 wires the beset state). */
  besetKoRiskBp: 1500,
} as const;

export function isEscortLegId(value: unknown): value is number {
  return (
    typeof value === "number" && Number.isInteger(value) && value >= 0 && value < ESCORT.legCount
  );
}

/** Strength tier of a creature level: bands at 10, 20 and 35. */
export function escortTier(level: number): number {
  const l = Number.isFinite(level) ? Math.floor(level) : 1;
  if (l >= 35) return 3;
  if (l >= 20) return 2;
  if (l >= 10) return 1;
  return 0;
}

/** Strength units one escort adds to its leg: 1 + tier(level), so 1-4. */
export function escortUnits(level: number): number {
  return 1 + escortTier(level);
}

/** Escorts one player may post at once, by their highest creature level. */
export function escortCapForLevel(highestLevel: number): number {
  return highestLevel >= 10 ? 2 : 1;
}

export interface EscortStrengthRow {
  legId: number;
  units: number;
  /** Warden-tribe escorts count x1.25 (trade design S5.4). */
  warden: boolean;
}

/** Per-leg escort strength E_l for the trade tick safety formula. */
export function aggregateEscortStrength(rows: readonly EscortStrengthRow[]): Map<number, number> {
  const totals = new Map<number, number>();
  for (const row of rows) {
    if (!isEscortLegId(row.legId) || !(row.units > 0)) continue;
    const weighted = row.warden ? row.units * 1.25 : row.units;
    totals.set(row.legId, (totals.get(row.legId) ?? 0) + weighted);
  }
  for (const [legId, total] of totals) {
    totals.set(legId, Math.round(total));
  }
  return totals;
}

/** Safety-target bonus from escort strength: min(96, 8 * E_l). */
export function escortSafetyBonus(units: number): number {
  if (!(units > 0)) return 0;
  return Math.min(96, Math.round(8 * units));
}

/**
 * Whether a beset leg knocks this escort out this hour: 15% per hour,
 * seeded by (hour, leg, creature) so the tick replays the same roll, and
 * never when the leg was cleared that hour. A KO, never a loss: the caller
 * ends the post as a normal KO recovery, creature kept.
 */
export function escortKoRoll(input: {
  hour: number;
  legId: number;
  creatureId: string;
  beset: boolean;
  clearedThisHour: boolean;
}): boolean {
  if (!input.beset || input.clearedThisHour || !isEscortLegId(input.legId)) {
    return false;
  }
  const rng = createRng(`escort-ko:v1:${input.hour}:${input.legId}:${input.creatureId}`);
  return rng.nextInt(0, 10_000) < ESCORT.besetKoRiskBp;
}

/** Clear the road (trade S5): the fixed rules the endpoint will enforce. */
export const ROAD_CLEAR = {
  /** Energy per attempt, the same as a Cleanse. */
  energyCost: 2,
  /** Clears one player may win per UTC day. */
  dailyCap: 3,
  /** Blightshards per win, through the existing grant_material path. */
  blightshards: 1,
  /** Marauders in the band holding a beset leg. */
  bandSize: 3,
  /** Band level before its small deterministic spread. */
  bandLevel: 20,
} as const;

export interface Marauder {
  id: string;
  speciesId: SpeciesId;
  level: number;
  genes: Genes;
  temperament: string;
  /** Blight-typed in the battle build; never a player's creature. */
  blighted: true;
}

/**
 * The marauder band holding a beset leg: seeded by the pulse hour plus the
 * leg id, so it is the same band for every player that hour and a different
 * one the next, the way Heart strikes are seeded (ADR-0215). PvE only:
 * player goods are never stolen.
 */
export function marauderBand(input: { hour: number; legId: number }): Marauder[] {
  if (!isEscortLegId(input.legId)) {
    return [];
  }
  const rng = createRng(`marauders:v1:${input.hour}:${input.legId}`);
  const out: Marauder[] = [];
  for (let index = 0; index < ROAD_CLEAR.bandSize; index++) {
    const speciesId = SPECIES_IDS[rng.nextInt(0, SPECIES_IDS.length)] as SpeciesId;
    const training = wildTraining(
      `marauder:${input.hour}:${input.legId}:${index}`,
      index === 0 ? "rare" : "common",
    );
    out.push({
      id: `marauder:${input.legId}:${index}`,
      speciesId,
      level: Math.max(1, Math.min(50, ROAD_CLEAR.bandLevel + rng.nextInt(0, 5) - 2)),
      genes: training.genes,
      temperament: training.temperament,
      blighted: true,
    });
  }
  return out;
}

/** Chronicle lines for a beset and a cleared road (plain words, no ids). */
export function roadChronicleLine(kind: "beset" | "cleared", roadName: string): string {
  return kind === "beset"
    ? `Marauders are holding ${roadName}; its caravans have thinned.`
    : `${roadName} is clear again; the caravans are rolling.`;
}
