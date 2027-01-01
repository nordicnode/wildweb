import { ACTION_COSTS, ENERGY } from "../constants";
import { SCOUT_EGG } from "../den";
import { CATCH_CHANCE, ENCOUNTER, type RarityTier, TIER_WEIGHTS } from "../encounter";
import {
  generateQuests,
  isQuestComplete,
  type Quest,
  type QuestEvent,
  questProgress,
  questTags,
} from "../quests";
import { createRng, type Rng } from "../rng";
import { TYPE_IDS } from "../type-chart";
import type { BiomeId } from "../types";

// Fresh-player pacing model (ADR-0295). It answers the onboarding question
// "where does a brand-new player stall in the first three days?" with the
// real numbers: the energy tank, the per-site encounter roll, the catch
// chances, scout eggs, and the actual daily quest set drawn by
// `generateQuests` for that player and day.
//
// Deterministic per seed, like the economy simulator next to it. Nothing in
// the game imports this module.

const MINUTE_MS = 60 * 1000;
const DAY_MINUTES = 24 * 60;
const ENERGY_REGEN_MINUTES = ENERGY.regenMs / MINUTE_MS;

export type PacingReason = "claimed" | "system-locked" | "other-biome" | "energy" | "luck";

export interface PacingOptions {
  seed?: string;
  /** The account the quests are drawn for. */
  playerId?: string;
  /** UTC day index for the first simulated day (sets the quest seed). */
  dayIndex?: number;
  /** Days to simulate (the brief asks for 1-3). */
  days?: number;
  /** The biome the first sites belong to. */
  biome?: BiomeId;
  /** Minute of the day the first session starts. */
  firstSessionMinute?: number;
  /** Length of a session (minutes of browsing). */
  sessionMinutes?: number;
  /** Sessions per day after the first day (one at 09:00, one at 21:00). */
  sessionsPerDay?: number;
  /** Wild creatures seen per site visit (`ENCOUNTER.spawnChance`). */
  /** Whether the onboarding guaranteed first wild catch (ADR-0127) is live. */
  firstCatchGuaranteed?: boolean;
}

export interface PacingMilestones {
  firstActionMinute: number | null;
  firstScoutMinute: number | null;
  firstCatchMinute: number | null;
  firstEggMinute: number | null;
  firstQuestClaimedMinute: number | null;
  firstShellsMinute: number | null;
}

export interface PacingQuestResult {
  id: string;
  family: string;
  title: string;
  goal: number;
  progress: number;
  claimedMinute: number | null;
  reason: PacingReason;
}

export interface PacingDay {
  day: number;
  visits: number;
  spawns: number;
  catches: number;
  escapes: number;
  scouts: number;
  eggs: number;
  energySpent: number;
  energyEnd: number;
  questsClaimed: number;
  shellsEarned: number;
  /** Minutes inside a session where the player wanted to act but had under 1 energy. */
  stallMinutes: number;
  /** Longest single wait for the tank to refill to one action inside a session. */
  longestStallMinutes: number;
  /** Sessions that showed no wild creature at all. */
  drySessions: number;
  quests: PacingQuestResult[];
}

export interface PacingSummary {
  seed: string;
  playerId: string;
  days: number;
  firstCatchGuaranteed: boolean;
  milestones: PacingMilestones;
  perDay: PacingDay[];
  /** Daily quests left unclaimed at the end of day one, with the reason. */
  day1Unclaimed: PacingQuestResult[];
  totalStallMinutes: number;
}

const LOCKED_FAMILIES: ReadonlySet<string> = new Set(["cleanse", "battle", "guard", "care"]);

function rollRarity(rng: Rng): RarityTier {
  const weights = TIER_WEIGHTS.curated;
  const total = weights.common + weights.uncommon + weights.rare;
  const roll = rng.nextFloat() * total;
  if (roll < weights.common) {
    return "common";
  }
  if (roll < weights.common + weights.uncommon) {
    return "uncommon";
  }
  return "rare";
}

function addTags(counters: Record<string, number>, tags: readonly string[]): void {
  for (const tag of tags) {
    counters[tag] = (counters[tag] ?? 0) + 1;
  }
}

function classifyQuest(
  quest: Quest,
  claimed: boolean,
  progress: number,
  biome: BiomeId,
  energyShort: boolean,
): PacingReason {
  if (claimed) {
    return "claimed";
  }
  if (LOCKED_FAMILIES.has(quest.family)) {
    return "system-locked";
  }
  if (quest.param === "biome" && quest.metric.includes(".biome.")) {
    const wanted = quest.metric.split(".biome.")[1];
    if (wanted !== biome) {
      return "other-biome";
    }
  }
  if (progress > 0 || energyShort) {
    return "energy";
  }
  return "luck";
}

/** Runs the first days of a brand-new player. Same seed + options, same result. */
export function simulateFreshPlayer(options: PacingOptions = {}): PacingSummary {
  const seed = options.seed ?? "sim:pacing:v1";
  const playerId = options.playerId ?? "fresh-player";
  const dayIndex = options.dayIndex ?? 20_715;
  const days = Math.max(1, Math.floor(options.days ?? 3));
  const biome = options.biome ?? "swamp";
  const firstSessionMinute = options.firstSessionMinute ?? 0;
  const sessionMinutes = Math.max(1, Math.floor(options.sessionMinutes ?? 10));
  const sessionsPerDay = Math.max(1, Math.floor(options.sessionsPerDay ?? 2));
  const firstCatchGuaranteed = options.firstCatchGuaranteed ?? false;
  const cap = ENERGY.cap;

  const rng = createRng(seed);
  const milestones: PacingMilestones = {
    firstActionMinute: null,
    firstScoutMinute: null,
    firstCatchMinute: null,
    firstEggMinute: null,
    firstQuestClaimedMinute: null,
    firstShellsMinute: null,
  };

  let energy: number = cap;
  let energyAtMinute = 0;
  let caughtEver = 0;
  let shells = 0;
  const out: PacingDay[] = [];

  const sessionsFor = (day: number): { start: number; end: number }[] => {
    const list: { start: number; end: number }[] = [];
    if (day === 0) {
      list.push({ start: firstSessionMinute, end: firstSessionMinute + sessionMinutes });
      if (sessionsPerDay > 1) {
        list.push({ start: 21 * 60, end: 21 * 60 + sessionMinutes });
      }
    } else {
      for (let s = 0; s < sessionsPerDay; s++) {
        const start = Math.floor((s * (DAY_MINUTES - 120)) / Math.max(1, sessionsPerDay)) + 9 * 60;
        const minute = start % DAY_MINUTES;
        list.push({ start: minute, end: minute + sessionMinutes });
      }
    }
    return list;
  };

  for (let day = 0; day < days; day++) {
    const quests = generateQuests({
      period: "daily",
      seed: `pacing:${seed}:${dayIndex + day}`,
      playerId,
      periodIndex: dayIndex + day,
    });
    const counters: Record<string, number> = {};
    const claimedAt = new Map<string, number>();
    const record: PacingDay = {
      day,
      visits: 0,
      spawns: 0,
      catches: 0,
      escapes: 0,
      scouts: 0,
      eggs: 0,
      energySpent: 0,
      energyEnd: 0,
      questsClaimed: 0,
      shellsEarned: 0,
      stallMinutes: 0,
      longestStallMinutes: 0,
      drySessions: 0,
      quests: [],
    };
    let eggsToday = 0;
    let dry = false;

    const advanceEnergy = (minuteOfRun: number): void => {
      const elapsed = Math.max(0, minuteOfRun - energyAtMinute);
      const gained = Math.floor(elapsed / ENERGY_REGEN_MINUTES);
      if (gained > 0) {
        energy = Math.min(cap, energy + gained);
        energyAtMinute += gained * ENERGY_REGEN_MINUTES;
      }
    };

    const claimReady = (minuteOfRun: number): void => {
      for (const quest of quests) {
        if (claimedAt.has(quest.id)) {
          continue;
        }
        if (!isQuestComplete(quest, counters)) {
          continue;
        }
        claimedAt.set(quest.id, minuteOfRun);
        record.questsClaimed += 1;
        record.shellsEarned += quest.reward.shells;
        shells += quest.reward.shells;
        if (minuteOfRun < 0) {
          continue;
        }
        if (milestones.firstQuestClaimedMinute === null) {
          milestones.firstQuestClaimedMinute = minuteOfRun;
        }
        if (milestones.firstShellsMinute === null && quest.reward.shells > 0) {
          milestones.firstShellsMinute = minuteOfRun;
        }
        if (quest.reward.energy > 0) {
          energy = Math.min(cap, energy + quest.reward.energy);
        }
      }
    };

    for (const { start, end } of sessionsFor(day)) {
      dry = true;
      for (let minute = start; minute < end; minute++) {
        const runMinute = day * DAY_MINUTES + minute;
        advanceEnergy(runMinute);
        if (energy < 1) {
          // Nothing affordable: the tank is empty until the next point regenerates.
          const wait = ENERGY_REGEN_MINUTES - ((runMinute - energyAtMinute) % ENERGY_REGEN_MINUTES);
          const stalled = Math.min(wait, end - minute);
          record.stallMinutes += stalled;
          record.longestStallMinutes = Math.max(record.longestStallMinutes, stalled);
          minute += stalled - 1;
          continue;
        }
        record.visits += 1;
        const spawn = rng.nextFloat() < ENCOUNTER.spawnChance;
        let acted = false;
        if (spawn) {
          dry = false;
          record.spawns += 1;
          if (energy >= ENCOUNTER.catchCost) {
            energy -= ENCOUNTER.catchCost;
            record.energySpent += ENCOUNTER.catchCost;
            const rarity = rollRarity(rng);
            const type = TYPE_IDS[rng.nextInt(0, TYPE_IDS.length)] as QuestEventType;
            let caught = rng.nextFloat() < CATCH_CHANCE[rarity];
            if (firstCatchGuaranteed && caughtEver === 0) {
              caught = true;
            }
            const event: QuestEvent = {
              kind: "catch",
              caught,
              biome,
              wilds: false,
              phase: "day",
              weather: null,
              types: [type],
              rarity,
              shiny: false,
              blighted: false,
            };
            addTags(counters, questTags(event));
            if (caught) {
              caughtEver += 1;
              record.catches += 1;
              if (milestones.firstCatchMinute === null) {
                milestones.firstCatchMinute = runMinute;
              }
            } else {
              record.escapes += 1;
            }
            if (milestones.firstActionMinute === null) {
              milestones.firstActionMinute = runMinute;
            }
            acted = true;
          }
        }
        if (!acted && energy >= ACTION_COSTS.scout) {
          energy -= ACTION_COSTS.scout;
          record.energySpent += ACTION_COSTS.scout;
          addTags(counters, questTags({ kind: "scout", biome, wilds: false }));
          record.scouts += 1;
          if (milestones.firstScoutMinute === null) {
            milestones.firstScoutMinute = runMinute;
          }
          if (milestones.firstActionMinute === null) {
            milestones.firstActionMinute = runMinute;
          }
          if (eggsToday < SCOUT_EGG.dailyCapPerPlayer && rng.nextFloat() < SCOUT_EGG.chance) {
            eggsToday += 1;
            record.eggs += 1;
            if (milestones.firstEggMinute === null) {
              milestones.firstEggMinute = runMinute;
            }
          }
        }
        claimReady(runMinute);
      }
      if (dry && record.visits > 0) {
        record.drySessions += 1;
      }
    }
    record.energyEnd = energy;
    record.quests = quests.map((quest) => {
      const claimedMinute = claimedAt.get(quest.id) ?? null;
      const progress = questProgress(quest, counters);
      return {
        id: quest.id,
        family: quest.family,
        title: quest.title,
        goal: quest.goal,
        progress,
        claimedMinute,
        reason: classifyQuest(
          quest,
          claimedMinute !== null,
          progress,
          biome,
          record.stallMinutes > 0,
        ),
      };
    });
    out.push(record);
  }

  const day1 = out[0] as PacingDay;
  return {
    seed,
    playerId,
    days,
    firstCatchGuaranteed,
    milestones,
    perDay: out,
    day1Unclaimed: day1.quests.filter((q) => q.claimedMinute === null),
    totalStallMinutes: out.reduce((sum, d) => sum + d.stallMinutes, 0),
  };
}

type QuestEventType = Extract<QuestEvent, { kind: "catch" }>["types"][number];

/** The daily quest set the model will play on its first day (for reports and tests). */
export function pacingDayOneQuests(seed: string, playerId: string, dayIndex: number): Quest[] {
  return generateQuests({
    period: "daily",
    seed: `pacing:${seed}:${dayIndex}`,
    playerId,
    periodIndex: dayIndex,
  });
}

/** Plain-words summary of one day (for the report script; no UI here). */
export function pacingDayLine(day: PacingDay): string {
  const left = day.quests.filter((q) => q.claimedMinute === null);
  const leftText =
    left.length === 0
      ? "all daily quests claimed"
      : `unclaimed: ${left.map((q) => `${q.id} (${q.reason})`).join(", ")}`;
  return `day ${day.day + 1}: visits ${day.visits}, spawns ${day.spawns}, catches ${day.catches}, scouts ${day.scouts}, energy ${day.energySpent} spent, shells ${day.shellsEarned}, stall ${day.stallMinutes} min, dry sessions ${day.drySessions}; ${leftText}`;
}

/** Turns a minute offset into "day D HH:MM" for the report. */
export function pacingClock(minute: number | null): string {
  if (minute === null) {
    return "never";
  }
  const day = Math.floor(minute / DAY_MINUTES) + 1;
  const rest = minute % DAY_MINUTES;
  const hh = String(Math.floor(rest / 60)).padStart(2, "0");
  const mm = String(rest % 60).padStart(2, "0");
  return `day ${day} ${hh}:${mm}`;
}

/** How many daily slots a fresh player could even reach (for the onboarding data). */
export function reachableDailyQuests(summary: PacingSummary): number {
  return (summary.perDay[0] as PacingDay).quests.filter(
    (q) => q.reason !== "system-locked" && q.reason !== "other-biome",
  ).length;
}

export interface PacingSweepRow {
  players: number;
  firstCatchGuaranteed: boolean;
  sessionMinutes: number;
  /** Share of players who caught a creature inside the first session. */
  caughtInFirstSessionPct: number;
  /** Share of players who caught a creature on day one. */
  caughtOnDayOnePct: number;
  /** Share of players who claimed at least one daily quest on day one. */
  claimedDayOnePct: number;
  /** Share who claimed all three. */
  claimedAllDayOnePct: number;
  medianFirstCatchMinute: number | null;
  medianFirstQuestMinute: number | null;
  medianFirstShellsMinute: number | null;
  /** Average daily quests on day one that a new player's actions cannot complete. */
  averageLockedDayOne: number;
}

function median(values: number[]): number | null {
  if (values.length === 0) {
    return null;
  }
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] as number;
}

/**
 * Runs the first days for `players` synthetic new accounts (each with its own
 * quest draw) and summarises where they get to. This is the onboarding data:
 * how often a fresh player reaches a first catch, a first quest and a first
 * Shell inside the first session and on day one.
 */
export function sweepFreshPlayers(
  options: {
    players?: number;
    seed?: string;
    dayIndex?: number;
    days?: number;
    sessionMinutes?: number;
    firstCatchGuaranteed?: boolean;
  } = {},
): PacingSweepRow {
  const players = Math.max(1, Math.floor(options.players ?? 50));
  const seed = options.seed ?? "sim:pacing:sweep";
  const dayIndex = options.dayIndex ?? 20_715;
  const days = options.days ?? 1;
  const sessionMinutes = options.sessionMinutes ?? 10;
  const firstCatchGuaranteed = options.firstCatchGuaranteed ?? false;
  let caughtInFirstSession = 0;
  let caughtOnDayOne = 0;
  let claimedDayOne = 0;
  let claimedAllDayOne = 0;
  let lockedSum = 0;
  const firstCatch: number[] = [];
  const firstQuest: number[] = [];
  const firstShells: number[] = [];
  for (let i = 0; i < players; i++) {
    const summary = simulateFreshPlayer({
      seed: `${seed}:${i}`,
      playerId: `fresh-${i}`,
      dayIndex,
      days,
      sessionMinutes,
      firstCatchGuaranteed,
    });
    const day1 = summary.perDay[0] as PacingDay;
    if (summary.milestones.firstCatchMinute !== null) {
      firstCatch.push(summary.milestones.firstCatchMinute);
      if (summary.milestones.firstCatchMinute < sessionMinutes) {
        caughtInFirstSession += 1;
      }
      if (summary.milestones.firstCatchMinute < 24 * 60) {
        caughtOnDayOne += 1;
      }
    }
    if (day1.questsClaimed > 0) {
      claimedDayOne += 1;
      if (summary.milestones.firstQuestClaimedMinute !== null) {
        firstQuest.push(summary.milestones.firstQuestClaimedMinute);
      }
    }
    if (day1.questsClaimed === QUEST_SLOTS) {
      claimedAllDayOne += 1;
    }
    if (summary.milestones.firstShellsMinute !== null) {
      firstShells.push(summary.milestones.firstShellsMinute);
    }
    lockedSum += day1.quests.filter(
      (q) => q.reason === "system-locked" || q.reason === "other-biome",
    ).length;
  }
  const pct = (n: number): number => n / players;
  return {
    players,
    firstCatchGuaranteed,
    sessionMinutes,
    caughtInFirstSessionPct: pct(caughtInFirstSession),
    caughtOnDayOnePct: pct(caughtOnDayOne),
    claimedDayOnePct: pct(claimedDayOne),
    claimedAllDayOnePct: pct(claimedAllDayOne),
    medianFirstCatchMinute: median(firstCatch),
    medianFirstQuestMinute: median(firstQuest),
    medianFirstShellsMinute: median(firstShells),
    averageLockedDayOne: lockedSum / players,
  };
}

const QUEST_SLOTS = 3;
