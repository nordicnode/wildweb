import { TRIBE_IDS, TRIBES } from "./constants";
import type { TribeId } from "./types";

// Living villages C12: tribe favour per village (ADR-0546..0548).
//
// Helping a village earns favour for the player's tribe at that village: +1 for
// a Scout, +2 for a Cleanse of a Blighted cell from there, +3 for a paid
// village request. Favour is kept per village for one Monday-anchored UTC week
// and resets lazily: a row stored in an older week reads as zero (and the first
// credit of the new week starts from zero), so no cron touches it.
//
// The tribe with the most favour at a village, once it has at least
// FAVOUR.threshold points, is that village's favoured tribe. Only the leader
// and the village's total are ever shown, never a per-player list.

export const VILLAGE_FAVOUR = {
  /** Points a tribe needs to be a village's favoured tribe. */
  threshold: 10,
  /** Each favoured village adds this many points to the season territory score. */
  perVillage: 0.25,
  /** Favour may add at most this share of a tribe's territory score. */
  seasonCap: 0.2,
  /** Weekly cap per village per tribe (village_favour_credit, migration 0137). */
  weeklyCap: 1_000,
  /** Favour earned for one finished action (same numbers as the SQL functions). */
  points: { scout: 1, cleanse: 2, claim: 3 },
} as const;

export interface VillageFavour {
  /** Monday-anchored UTC week index the points belong to. */
  week: number;
  /** The favoured tribe, or null when no tribe has reached the threshold. */
  leader: TribeId | null;
  /** The leader's points (0 when no tribe is favoured). */
  leaderPoints: number;
  /** Every tribe's points at this village, summed. */
  total: number;
}

/** Monday-anchored UTC week index, the same number migration 0137 stores. */
export function villageWeek(nowMs: number): number {
  const day = Math.floor(nowMs / 86_400_000);
  // 1970-01-01 was a Thursday, so 1970-01-05 (day 4) is the first Monday.
  return Math.floor((day - 4) / 7);
}

function isTribeId(value: unknown): value is TribeId {
  return typeof value === "string" && (TRIBE_IDS as readonly string[]).includes(value);
}

/** Strict parser for the Worker answer; unknown fields are dropped. */
export function parseVillageFavour(raw: unknown): VillageFavour | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return null;
  }
  const record = raw as Record<string, unknown>;
  const week = Number(record.week);
  const leaderPoints = Number(record.leaderPoints ?? 0);
  const total = Number(record.total ?? 0);
  if (!Number.isFinite(week) || !Number.isFinite(leaderPoints) || !Number.isFinite(total)) {
    return null;
  }
  const leader = isTribeId(record.leader) ? record.leader : null;
  return {
    week: Math.trunc(week),
    leader,
    leaderPoints: leader === null ? 0 : Math.max(0, Math.round(leaderPoints)),
    total: Math.max(0, Math.round(total)),
  };
}

/**
 * Territory points favour adds for one tribe: 0.25 per favoured village,
 * never more than 20% of its territory score (decision 11, ADR-0548).
 */
export function tribeFavourBonus(favouredVillages: number, baseScore: number): number {
  const base = Number.isFinite(baseScore) ? Math.max(0, baseScore) : 0;
  const count = Number.isFinite(favouredVillages) ? Math.max(0, Math.floor(favouredVillages)) : 0;
  return Math.min(VILLAGE_FAVOUR.perVillage * count, VILLAGE_FAVOUR.seasonCap * base);
}

/** Plain-words den card line: "Mossborn is this village's favourite (34 favour this week)". */
export function villageFavourLine(favour: VillageFavour): string {
  if (favour.leader === null) {
    return "No tribe is favoured here yet. Help the village to win it for yours.";
  }
  return `${TRIBES[favour.leader].name} is this village's favourite (${favour.leaderPoints} favour this week)`;
}
