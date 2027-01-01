import { TRIBE_IDS } from "./constants";
import { parseBiomeControlState } from "./tribes";
import type { TribeId } from "./types";

// Seasons v1 (ADR-0161). A season is four weeks from the anchor 2027-01-04
// 00:00 UTC (week 1 of the Wildweb year). Every season opens with a 24-hour
// land rush (dens reset, everyone starts equal) and closes with a final 72
// hours where the underdog tribe earns more Renown. Renown comes from every
// action, capped per UTC day; the season's end pays titles, a banner line and
// a prestige star and archives the standings.

export const SEASON_ANCHOR_MS = Date.UTC(2027, 0, 4);
export const SEASON_RULES = {
  ms: 4 * 7 * 24 * 60 * 60 * 1000,
  landRushMs: 24 * 60 * 60 * 1000,
  finalMs: 72 * 60 * 60 * 1000,
  dailyCap: 60,
  underdogBp: 12_500,
  finalUnderdogBp: 15_000,
  championTop: 10,
} as const;

export const RENOWN_AWARDS = {
  catch: 5,
  catchEscaped: 1,
  scout: 2,
  guard: 2,
  challengeWin: 6,
  challengeLoss: 2,
  cleanse: 4,
  heartStrike: 5,
  tend: 2,
  quest: 3,
  hatch: 2,
} as const;

export type RenownSource = keyof typeof RENOWN_AWARDS;

export type SeasonPhase = "upcoming" | "land-rush" | "open" | "final-72h";

export interface SeasonClock {
  /** 1-based season number. */
  number: number;
  startsAt: number;
  endsAt: number;
  phase: SeasonPhase;
}

/** The season a moment falls in, its bounds and its phase. */
export function seasonAt(nowMs: number): SeasonClock {
  const ms = SEASON_RULES.ms;
  const index = Math.max(0, Math.floor((nowMs - SEASON_ANCHOR_MS) / ms));
  const number = index + 1;
  const startsAt = SEASON_ANCHOR_MS + index * ms;
  const endsAt = startsAt + ms;
  const phase: SeasonPhase =
    nowMs < startsAt
      ? "upcoming"
      : nowMs - startsAt < SEASON_RULES.landRushMs
        ? "land-rush"
        : endsAt - nowMs <= SEASON_RULES.finalMs
          ? "final-72h"
          : "open";
  return { number, startsAt, endsAt, phase };
}

/** Renown multiplier in basis points: x1.25 while underdog, x1.5 in the final 72 h. */
export function renownMultiplierBp(options: { underdog: boolean; phase: SeasonPhase }): number {
  if (!options.underdog) {
    return 10_000;
  }
  return options.phase === "final-72h" ? SEASON_RULES.finalUnderdogBp : SEASON_RULES.underdogBp;
}

/** What one action earns in Renown for a tribe state. */
export function renownFor(
  source: RenownSource,
  options: { underdog: boolean; phase: SeasonPhase },
): number {
  return Math.floor((RENOWN_AWARDS[source] * renownMultiplierBp(options)) / 10_000);
}

export interface SeasonTribeScore {
  tribe: TribeId;
  score: number;
  shareBp: number;
}

export interface SeasonTopPlayer {
  name: string;
  renown: number;
  tribe: TribeId | null;
}

export interface SeasonArchiveEntry {
  number: number;
  winnerTribe: TribeId | null;
  tribes: SeasonTribeScore[];
  endedAt: string;
}

export interface SeasonState {
  number: number;
  startsAt: string;
  endsAt: string;
  phase: SeasonPhase;
  renownDailyCap: number;
  tribes: SeasonTribeScore[];
  top: SeasonTopPlayer[];
  archive: SeasonArchiveEntry[];
}

function isTribeId(value: unknown): value is TribeId {
  return typeof value === "string" && (TRIBE_IDS as readonly string[]).includes(value);
}

function finiteInt(value: unknown, fallback: number): number {
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? Math.round(n) : fallback;
}

function parseTribes(raw: unknown): SeasonTribeScore[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const out: SeasonTribeScore[] = [];
  for (const entry of raw) {
    if (typeof entry !== "object" || entry === null) {
      continue;
    }
    const row = entry as Record<string, unknown>;
    if (!isTribeId(row.tribe) || out.some((t) => t.tribe === row.tribe)) {
      continue;
    }
    out.push({
      tribe: row.tribe,
      score: finiteInt(row.score, 0),
      shareBp: finiteInt(row.shareBp, 0),
    });
  }
  return out;
}

/** Strict parser for the Worker's GET /season answer. */
export function parseSeasonState(raw: unknown): SeasonState | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return null;
  }
  const record = raw as Record<string, unknown>;
  const number = finiteInt(record.number, 0);
  if (number < 1 || typeof record.startsAt !== "string" || typeof record.endsAt !== "string") {
    return null;
  }
  const phase =
    record.phase === "upcoming" ||
    record.phase === "land-rush" ||
    record.phase === "final-72h"
      ? record.phase
      : "open";
  const top: SeasonTopPlayer[] = [];
  if (Array.isArray(record.top)) {
    for (const entry of record.top) {
      if (typeof entry !== "object" || entry === null) {
        continue;
      }
      const row = entry as Record<string, unknown>;
      if (typeof row.name !== "string") {
        continue;
      }
      top.push({
        name: row.name,
        renown: finiteInt(row.renown, 0),
        tribe: isTribeId(row.tribe) ? row.tribe : null,
      });
    }
  }
  const archive: SeasonArchiveEntry[] = [];
  if (Array.isArray(record.archive)) {
    for (const entry of record.archive) {
      if (typeof entry !== "object" || entry === null) {
        continue;
      }
      const row = entry as Record<string, unknown>;
      const n = finiteInt(row.number, 0);
      if (n < 1) {
        continue;
      }
      const scores =
        typeof row.scores === "object" && row.scores !== null
          ? (row.scores as Record<string, unknown>)
          : {};
      archive.push({
        number: n,
        winnerTribe: isTribeId(row.winnerTribe) ? row.winnerTribe : null,
        tribes: parseTribes(scores.tribes),
        endedAt: typeof row.endedAt === "string" ? row.endedAt : "",
      });
    }
  }
  return {
    number,
    startsAt: record.startsAt,
    endsAt: record.endsAt,
    phase,
    renownDailyCap: finiteInt(record.renownDailyCap, SEASON_RULES.dailyCap),
    tribes: parseTribes(record.tribes),
    top,
    archive,
  };
}

/** Re-exported so callers can reuse the control parser without another import. */
export { parseBiomeControlState };
