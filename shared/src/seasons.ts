import { TRIBE_IDS, TRIBES } from "./constants";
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
    record.phase === "upcoming" || record.phase === "land-rush" || record.phase === "final-72h"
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

const DAY_MS = 24 * 60 * 60 * 1000;

/** When the next rollover happens: an upcoming season opens at `startsAt`, one
 * already running ends at `endsAt` (ADR-0361). */
export function nextSeasonStart(nowMs: number): number {
  const clock = seasonAt(nowMs);
  return clock.phase === "upcoming" ? clock.startsAt : clock.endsAt;
}

export interface SeasonRollover {
  /** True while the new season's opening day (the land rush) is running. */
  inLandRush: boolean;
  /** The season that opened, or null when no rollover is showing. */
  opened: number | null;
  /** One plain-words line for the opening day, or null. */
  line: string | null;
}

/**
 * The rollover view (ADR-0361): an opening day resets Renown to 0 and leaves
 * every biome up for grabs; titles and prestige are kept. Shown only during
 * the land rush, so every other phase returns nulls.
 */
export function seasonRollover(state: SeasonState): SeasonRollover {
  if (state.phase !== "land-rush") {
    return { inLandRush: false, opened: null, line: null };
  }
  const previous = state.archive.find((entry) => entry.number === state.number - 1) ?? null;
  const winner = previous?.winnerTribe ?? null;
  const line = `Season ${state.number} opened \u2014 Renown is back to 0 and every biome is up for grabs.${
    previous && winner ? ` Season ${previous.number} went to the ${TRIBES[winner].name} tribe.` : ""
  }`;
  return { inLandRush: true, opened: state.number, line };
}

function shortSpan(ms: number): string {
  const totalMinutes = Math.max(0, Math.floor(ms / 60_000));
  const days = Math.floor(totalMinutes / (60 * 24));
  const hours = Math.floor((totalMinutes - days * 60 * 24) / 60);
  const minutes = totalMinutes % 60;
  if (days > 0) {
    return `${days}d ${hours}h`;
  }
  if (hours > 0) {
    return `${hours}h ${minutes}m`;
  }
  return `${minutes}m`;
}

function multiplierLabel(bp: number): string {
  return `\u00d7${Number((bp / 10_000).toFixed(2))}`;
}

export interface SeasonTrackGoal {
  key: "explorer" | "champion" | "victor";
  label: string;
  hint: string;
  met: boolean;
}

/** The season track view model (ADR-0162): the player's place in the season in plain words. */
export interface SeasonTrack {
  number: number;
  phase: SeasonPhase;
  /** "Season 1 \u00b7 day 5 of 28" */
  headline: string;
  /** "23d 0h left" / "Starts in 3d 4h" / "Final 72 hours \u00b7 2d 6h left" */
  clockLine: string;
  /** How far through the season, 0..10000. */
  progressBp: number;
  renown: number;
  dailyCap: number;
  /** What an action pays today and the daily cap. */
  rateLine: string;
  goals: SeasonTrackGoal[];
}

export function seasonTrack(input: {
  state: SeasonState;
  nowMs: number;
  renown: number;
  tribe: TribeId | null;
  underdog: boolean;
}): SeasonTrack {
  const { state, nowMs, tribe, underdog } = input;
  const renown = Math.max(0, Math.round(input.renown));
  const startsAt = Date.parse(state.startsAt);
  const endsAt = Date.parse(state.endsAt);
  const totalDays = Math.max(1, Math.round((endsAt - startsAt) / DAY_MS));
  const dayIndex =
    nowMs < startsAt ? 0 : Math.min(totalDays, Math.floor((nowMs - startsAt) / DAY_MS) + 1);
  const progressBp =
    endsAt <= startsAt
      ? 0
      : Math.max(
          0,
          Math.min(10_000, Math.round(((nowMs - startsAt) / (endsAt - startsAt)) * 10_000)),
        );
  const headline =
    state.phase === "upcoming"
      ? `Season ${state.number} \u00b7 starts soon`
      : `Season ${state.number} \u00b7 day ${dayIndex} of ${totalDays}`;
  let clockLine: string;
  if (state.phase === "upcoming") {
    clockLine = `Starts in ${shortSpan(startsAt - nowMs)}`;
  } else if (state.phase === "land-rush") {
    clockLine = `Land rush \u00b7 ${shortSpan(startsAt + SEASON_RULES.landRushMs - nowMs)} left`;
  } else if (state.phase === "final-72h") {
    clockLine = `Final 72 hours \u00b7 ${shortSpan(endsAt - nowMs)} left`;
  } else {
    clockLine = `${shortSpan(endsAt - nowMs)} left`;
  }
  const options = { underdog, phase: state.phase };
  const bp = renownMultiplierBp(options);
  const rateLine = `A catch pays ${renownFor("catch", options)} Renown${
    bp > 10_000 ? ` (underdog ${multiplierLabel(bp)})` : ""
  } \u00b7 challenge win ${renownFor("challengeWin", options)} \u00b7 daily cap ${state.renownDailyCap}`;
  const lastTop = state.top[state.top.length - 1];
  const cutoff = state.top.length >= SEASON_RULES.championTop && lastTop ? lastTop.renown : null;
  const championMet = renown > 0 && (cutoff === null || renown > cutoff);
  const explorerMet = renown >= 1;
  const leader = state.tribes[0]?.tribe ?? null;
  const victorMet = tribe !== null && leader === tribe;
  const goals: SeasonTrackGoal[] = [
    {
      key: "explorer",
      label: `Season ${state.number} Explorer`,
      hint: explorerMet
        ? "Title plate earned \u2014 you are on the board"
        : "Earn 1 Renown this season to get the title plate",
      met: explorerMet,
    },
    {
      key: "champion",
      label: `Season ${state.number} Champion`,
      hint: championMet
        ? "Top 10 finish \u2014 title and a prestige star"
        : cutoff === null
          ? "Top 10 finish: title and a prestige star"
          : `Top 10 finish: ${Math.max(1, cutoff - renown + 1)} more Renown to reach the top 10`,
      met: championMet,
    },
    {
      key: "victor",
      label: `Season ${state.number} Victor`,
      hint: victorMet
        ? "Your tribe leads the season \u2014 title and a prestige star for every member"
        : "Your tribe\u2019s den strength decides the Victor title",
      met: victorMet,
    },
  ];
  return {
    number: state.number,
    phase: state.phase,
    headline,
    clockLine,
    progressBp,
    renown,
    dailyCap: state.renownDailyCap,
    rateLine,
    goals,
  };
}

/** Re-exported so callers can reuse the control parser without another import. */
export { parseBiomeControlState };
