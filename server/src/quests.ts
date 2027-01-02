import {
  ALL_QUEST_SYSTEMS,
  BIOMES,
  type CreatureSpeciesId,
  DAY_MS,
  dailyResetAt,
  ENERGY,
  eventConditionTags,
  generateQuests,
  type ProgressUpdate,
  type PulseAbundance,
  pickScrollReward,
  QUEST,
  type Quest,
  type QuestCounters,
  type QuestEvent,
  type QuestPeriod,
  type QuestStreak,
  questDay,
  questProgress,
  questSystemNames,
  questTags,
  questUnlocks,
  questWeek,
  speciesTypes,
  streakView,
  type TrailRecord,
  WORLD_BIOMES,
  type WorldPulse,
  weeklyResetAt,
  weekStartDay,
} from "@wildweb/shared";
import type { Context, Hono, MiddlewareHandler } from "hono";
import type { AppEnv } from "./app";
import { errorResponse } from "./errors";
import { grantSquadXpSafely } from "./progress";
import type { GameRepository } from "./repository";
import { noteRenown } from "./seasons";
import type { PulseSource } from "./world";

// Daily and weekly quests on the Worker (living world L4, ADR-0100).
//
// Nothing about a quest is stored: GET /quests regenerates the player's sets
// with the shared generator from the current pulse's day seed (and the week
// seed Postgres recorded) and reads progress from counters only the server
// writes. Trust model: every quest is server-trusted. The Worker adds counter
// tags after an action the database already accepted (`noteQuest`, below), and
// Postgres derives dex, challenge and guard-hold readings from its own tables.
// A claim is checked against those counters; a client cannot raise them. There
// are no browsing quests: the device never uploads what the player visited.
// Every grant is idempotent per (player, period, slot) in Postgres; XP goes to
// the player's partner through grantXp (best effort, never undoes a claim).

export interface QuestMaterialReward {
  id: string;
  count: number;
}

export interface ClaimRewardRecord {
  shells: number;
  energy: number;
  xp: number;
  tp: number;
  eggSpecies: string | null;
  /** Material paid with the claim (ADR-0255); null or absent when the quest pays none. */
  material?: QuestMaterialReward | null;
  /** Scroll id paid with the claim (ADR-0705); null when none or the fallback paid. */
  scroll?: string | null;
  /** 20 when every candidate scroll was already owned (ADR-0705), else 0. */
  scrollShells?: number;
}

export interface QuestClaimRecord {
  periodKind: QuestPeriod;
  period: number;
  slot: number;
  templateId: string;
  reward: ClaimRewardRecord;
  claimedAt: string;
}

/**
 * What migration 0061 adds to quest_state (onboarding O4, ADR-0128): the
 * player's hatch time and trail record, and the quest systems pinned for this
 * day and week while they were new. Absent on a database before 0061, which
 * means no limit.
 */
export interface QuestOnboardingState {
  hatchedAt: string | null;
  trail: TrailRecord;
  dailySystems: number | null;
  weeklySystems: number | null;
}

export interface QuestStateRecord {
  onboarding?: QuestOnboardingState;
  weekSeed: string | null;
  shells: number;
  rerollSlot: number | null;
  dayCounters: Record<string, number>;
  weekCounters: Record<string, number>;
  claims: QuestClaimRecord[];
  streak: QuestStreak | null;
}

export interface QuestStateInput {
  userId: string;
  day: number;
  week: number;
  weekStartDay: number;
  /** Recorded as the week seed when the week has none yet (the current pulse day seed). */
  weekSeed: string;
  now: number;
}

export interface ClaimQuestInput {
  userId: string;
  periodKind: QuestPeriod;
  period: number;
  slot: number;
  templateId: string;
  shells: number;
  energy: number;
  xp: number;
  /** Training points the quest pays the partner on claim (ADR-0141). */
  tp: number;
  eggSpecies: CreatureSpeciesId | null;
  /** Material paid with the claim (ADR-0255): id and count, or null when none. */
  material?: string | null;
  materialCount?: number;
  /** Scroll id the Worker chose for this claim (ADR-0705), or null when none. */
  scrollId?: string | null;
  /** 20 when the scroll reward fell back to Shells (ADR-0705), else 0. */
  scrollShells?: number;
  day: number;
  now: number;
  bonusShells: number;
  bonusEggSpecies: CreatureSpeciesId | null;
}

export type ClaimQuestResult =
  | {
      outcome: "claimed" | "already_claimed";
      reward: ClaimRewardRecord;
      bonus: { days: number; shells: number; eggSpecies: string | null } | null;
      shells: number;
      energy: number;
      energyUpdatedAt: string;
      streak: QuestStreak | null;
    }
  | { outcome: "profile_missing" | "invalid" };

export type RerollQuestResult = "rerolled" | "already_rerolled" | "claimed" | "profile_missing";

export interface PinQuestSystemsInput {
  userId: string;
  day: number;
  week: number;
  /** Systems to pin for the day, or null to leave the day unpinned. */
  daily: number | null;
  weekly: number | null;
  now: number;
}

export interface QuestRepository {
  /** +1 on each tag for the player's UTC day (quest_note, migration 0017). */
  noteQuestActivity(
    userId: string,
    day: number,
    tags: readonly string[],
    now: number,
  ): Promise<void>;
  /** Null when the player has no profile. */
  questState(input: QuestStateInput): Promise<QuestStateRecord | null>;
  rerollQuest(userId: string, day: number, slot: number, now: number): Promise<RerollQuestResult>;
  claimQuest(input: ClaimQuestInput): Promise<ClaimQuestResult>;
  /**
   * Pins a new player's quest systems for the day and the week, first writer
   * wins (quest_pin_systems, migration 0061), and answers what is pinned now.
   */
  pinQuestSystems(
    input: PinQuestSystemsInput,
  ): Promise<{ daily: number | null; weekly: number | null } | null>;
}

/**
 * Records a verified action's quest tags. Best effort: the action already
 * happened, so a failure here is logged and never fails the request.
 */
export async function noteQuest(
  repository: Pick<QuestRepository, "noteQuestActivity">,
  userId: string,
  nowMs: number,
  event: QuestEvent,
): Promise<void> {
  const tags = questTags(event);
  if (tags.length === 0) {
    return;
  }
  try {
    await repository.noteQuestActivity(userId, questDay(nowMs), tags, nowMs);
  } catch (error) {
    console.error(
      JSON.stringify({
        level: "error",
        event: "quest_note_failed",
        name: error instanceof Error ? error.name : "UnknownError",
      }),
    );
  }
}

export interface QuestRouteContext {
  requireAuth: MiddlewareHandler<AppEnv>;
  enforceRateLimit: MiddlewareHandler<AppEnv>;
  resolveRepository: (env: AppEnv["Bindings"]) => GameRepository | null;
  pulses: PulseSource;
  now: () => number;
}

export interface QuestView extends Quest {
  /** Server-verified progress toward the goal. */
  progress: number;
  complete: boolean;
  claimed: boolean;
}

/** The streak bonus egg: a native of a biome chosen by the day (everyone's varies daily). */
export function streakBonusEgg(day: number): CreatureSpeciesId {
  const n = WORLD_BIOMES.length;
  const biome = WORLD_BIOMES[((day % n) + n) % n] ?? "swamp";
  return BIOMES[biome].nativeSpecies as CreatureSpeciesId;
}

interface Periods {
  day: number;
  week: number;
  weekStart: number;
  daySeed: string;
  /** Active real-world event condition tags (E1, ADR-0122). */
  events: readonly string[];
  /**
   * Species abundance from the day's first pulse (ADR-0598), steering daily
   * catch quests to Abundant biomes. Absent when that pulse is not stored
   * (a missed midnight tick): catch quests then keep their old picks, and
   * either way the table cannot move under the player during the day.
   */
  abundance?: PulseAbundance | undefined;
}

function periodsFor(pulse: WorldPulse | null, nowMs: number): Periods | null {
  const day = questDay(nowMs);
  if (!pulse || pulse.state.day.index !== day) {
    return null;
  }
  const week = questWeek(day);
  return {
    day,
    week,
    weekStart: weekStartDay(week),
    daySeed: pulse.state.day.seed,
    events: eventConditionTags(pulse.state.events),
  };
}

/** Quest systems the player's daily and weekly sets may use (ALL_QUEST_SYSTEMS: no limit). */
export interface QuestSystems {
  daily: number;
  weekly: number;
}

const NO_LIMIT: QuestSystems = { daily: ALL_QUEST_SYSTEMS, weekly: ALL_QUEST_SYSTEMS };

/**
 * A new player's quests come only from systems they have unlocked (onboarding
 * O4, ADR-0128). Inside the starter window the value is pinned in Postgres the
 * first time a day's or week's set is drawn, so finishing a trail or pressing
 * Skip mid-day changes nothing until the next set: a quest never swaps under
 * the player, and claims stay on the quest they were made for. A pin made
 * earlier always wins, including a week pinned while the player was new.
 * Before migration 0061 (no onboarding state) nothing is limited. A failed
 * pin falls back to the unpinned value for this request (logged).
 */
async function resolveQuestSystems(
  repository: GameRepository,
  userId: string,
  periods: Pick<Periods, "day" | "week">,
  state: QuestStateRecord,
  nowMs: number,
): Promise<QuestSystems> {
  const onboarding = state.onboarding;
  if (!onboarding) {
    return NO_LIMIT;
  }
  const wanted = questUnlocks({
    hatchedAt: onboarding.hatchedAt,
    trail: onboarding.trail,
    day: periods.day,
  });
  let daily = onboarding.dailySystems;
  let weekly = onboarding.weeklySystems;
  if (wanted.pin && (daily === null || weekly === null)) {
    try {
      const pinned = await repository.pinQuestSystems({
        userId,
        day: periods.day,
        week: periods.week,
        daily: daily === null ? wanted.systems : null,
        weekly: weekly === null ? wanted.systems : null,
        now: nowMs,
      });
      daily = pinned?.daily ?? daily;
      weekly = pinned?.weekly ?? weekly;
    } catch (error) {
      console.error(
        JSON.stringify({
          level: "error",
          event: "quest_pin_failed",
          name: error instanceof Error ? error.name : "UnknownError",
        }),
      );
    }
  }
  return {
    daily: daily ?? wanted.systems,
    weekly: weekly ?? wanted.systems,
  };
}

function buildSets(
  userId: string,
  periods: Periods,
  state: QuestStateRecord,
  systems: QuestSystems,
): { daily: Quest[]; weekly: Quest[] } {
  const daily = generateQuests({
    period: "daily",
    seed: periods.daySeed,
    playerId: userId,
    periodIndex: periods.day,
    rerolledSlot: state.rerollSlot,
    activeEvents: periods.events,
    systems: systems.daily,
    abundance: periods.abundance,
  });
  const weekly = generateQuests({
    period: "weekly",
    seed: state.weekSeed ?? periods.daySeed,
    playerId: userId,
    periodIndex: periods.week,
    activeEvents: periods.events,
    systems: systems.weekly,
  });
  return { daily, weekly };
}

/**
 * What the panel can say about the limit: the systems today's quests draw on,
 * and whether more kinds of quests are still to come (null: no limit today).
 */
function unlocksView(systems: QuestSystems) {
  if (systems.daily === ALL_QUEST_SYSTEMS && systems.weekly === ALL_QUEST_SYSTEMS) {
    return null;
  }
  return {
    daily: questSystemNames(systems.daily),
    weekly: questSystemNames(systems.weekly),
  };
}

function claimFor(
  state: QuestStateRecord,
  quest: Pick<Quest, "period" | "periodIndex" | "slot">,
): QuestClaimRecord | undefined {
  return state.claims.find(
    (c) => c.periodKind === quest.period && c.period === quest.periodIndex && c.slot === quest.slot,
  );
}

function viewOf(quest: Quest, counters: QuestCounters, state: QuestStateRecord): QuestView {
  const claimed = claimFor(state, quest) !== undefined;
  const progress = questProgress(quest, counters);
  return { ...quest, progress, complete: progress >= quest.goal, claimed };
}

async function readBody(c: Context<AppEnv>): Promise<Record<string, unknown> | null> {
  try {
    const body = await c.req.json();
    return typeof body === "object" && body !== null && !Array.isArray(body)
      ? (body as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function isSlot(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 0 && (value as number) < 3;
}

function logAwardFailure(): void {
  console.error(JSON.stringify({ level: "error", event: "award_progress_failed" }));
}

/**
 * Grants a claimed quest's XP to the partner (and the streak bonus XP on every
 * 7th streak day), with camp XP for the healthy team alongside it (ADR-0140).
 * Best effort: a failed award is logged and never undoes the claim, and
 * answers the latest partner progress update (or null).
 */
async function grantClaimXp(
  repository: GameRepository,
  userId: string,
  quest: Quest,
  bonus: boolean,
  nowMs: number,
): Promise<ProgressUpdate | null> {
  let progress = await grantSquadXpSafely(
    repository,
    userId,
    "quest",
    { amount: { xp: quest.reward.xp, tp: quest.reward.tp }, nowMs },
    logAwardFailure,
  );
  if (bonus) {
    const bonusProgress = await grantSquadXpSafely(
      repository,
      userId,
      "quest",
      { amount: { xp: QUEST.streakBonus.xp, tp: QUEST.streakBonus.tp }, nowMs },
      logAwardFailure,
    );
    if (bonusProgress !== null) {
      progress = bonusProgress;
    }
  }
  return progress;
}

export function registerQuestRoutes(app: Hono<AppEnv>, ctx: QuestRouteContext): void {
  /** Loads the pulse, the periods and the player's quest state, or answers with an error. */
  const load = async (
    c: Context<AppEnv>,
    userId: string,
    nowMs: number,
  ): Promise<
    | {
        ok: true;
        repository: GameRepository;
        periods: Periods;
        state: QuestStateRecord;
        systems: QuestSystems;
      }
    | { ok: false; response: Response }
  > => {
    const repository = ctx.resolveRepository(c.env);
    if (!repository) {
      return {
        ok: false,
        response: errorResponse(c, 500, "internal_error", "Repository unavailable"),
      };
    }
    const periods = periodsFor(await ctx.pulses.current(repository, nowMs), nowMs);
    if (!periods) {
      return {
        ok: false,
        response: errorResponse(c, 503, "world_unavailable", "Today's World Pulse is not ready"),
      };
    }
    // Catch quests read abundance as it stood in the day's first pulse
    // (ADR-0598), never the current hour's: the set is regenerated on every
    // read, so an hourly table would swap a quest's biome mid-day and strand
    // the progress already counted toward it. A missing day-start pulse (or
    // a failed read) leaves the old picks in place for the day.
    const dayStart = await ctx.pulses
      .forHour(repository, periods.day * 24, nowMs)
      .catch(() => null);
    if (dayStart && dayStart.state.day.index === periods.day) {
      periods.abundance = dayStart.state.abundance;
    }
    const state = await repository.questState({
      userId,
      day: periods.day,
      week: periods.week,
      weekStartDay: periods.weekStart,
      weekSeed: periods.daySeed,
      now: nowMs,
    });
    if (!state) {
      return {
        ok: false,
        response: errorResponse(c, 409, "profile_required", "Complete signup first"),
      };
    }
    const systems = await resolveQuestSystems(repository, userId, periods, state, nowMs);
    return { ok: true, repository, periods, state, systems };
  };

  const listing = (
    userId: string,
    nowMs: number,
    periods: Periods,
    state: QuestStateRecord,
    systems: QuestSystems,
  ) => {
    const sets = buildSets(userId, periods, state, systems);
    const daily = sets.daily.map((q) => viewOf(q, state.dayCounters, state));
    const weekly = sets.weekly.map((q) => viewOf(q, state.weekCounters, state));
    return {
      day: periods.day,
      week: periods.week,
      now: nowMs,
      resetsAt: dailyResetAt(nowMs),
      weekResetsAt: weeklyResetAt(nowMs),
      daily,
      weekly,
      rerolledSlot: state.rerollSlot,
      rerollAvailable:
        state.rerollSlot === null && daily.some((q) => !q.claimed) && QUEST.rerollsPerDay > 0,
      shells: state.shells,
      streak: { ...streakView(state.streak, periods.day), lastDay: state.streak?.lastDay ?? null },
      unlocks: unlocksView(systems),
      rules: {
        streakDays: QUEST.streakDays,
        streakBonusShells: QUEST.streakBonus.shells,
        streakBonusXp: QUEST.streakBonus.xp,
      },
    };
  };

  app.get("/quests", ctx.requireAuth, ctx.enforceRateLimit, async (c) => {
    const userId = c.get("userId") as string;
    const nowMs = ctx.now();
    const loaded = await load(c, userId, nowMs);
    if (!loaded.ok) {
      return loaded.response;
    }
    c.header("Cache-Control", "no-store");
    return c.json(listing(userId, nowMs, loaded.periods, loaded.state, loaded.systems));
  });

  app.post("/quests/claim", ctx.requireAuth, ctx.enforceRateLimit, async (c) => {
    const userId = c.get("userId") as string;
    const body = await readBody(c);
    const period = body?.period;
    const slot = body?.slot;
    if ((period !== "daily" && period !== "weekly") || !isSlot(slot)) {
      return errorResponse(c, 400, "bad_request", "Send period (daily or weekly) and slot (0-2)");
    }
    const nowMs = ctx.now();
    const loaded = await load(c, userId, nowMs);
    if (!loaded.ok) {
      return loaded.response;
    }
    const { repository, periods, state, systems } = loaded;
    const sets = buildSets(userId, periods, state, systems);
    const quest = (period === "daily" ? sets.daily : sets.weekly)[slot];
    if (!quest) {
      return errorResponse(c, 404, "quest_not_found", "No such quest");
    }
    // A client may only claim the quest of the period it is in (`period` is
    // checked against the server's own day/week, never taken from the body).
    const counters = period === "daily" ? state.dayCounters : state.weekCounters;
    const alreadyClaimed = claimFor(state, quest) !== undefined;
    if (!alreadyClaimed) {
      const progress = questProgress(quest, counters);
      if (progress < quest.goal) {
        return c.json(
          {
            error: { code: "quest_incomplete", message: "That quest is not done yet" },
            progress,
            goal: quest.goal,
          },
          409,
        );
      }
    }

    // Scroll reward (ADR-0705): the Worker names the concrete scroll,
    // seeded by the quest id so a retry names the same one, matching the
    // partner's types (starter, else oldest -- the award_progress partner),
    // re-rolling ids already on the shelf; 20 Shells when all are owned.
    // quest_claim grants it through grant_scroll in the claim transaction,
    // so an already-claimed retry grants nothing.
    let scrollId: string | null = null;
    let scrollShells = 0;
    if (quest.reward.scroll && !alreadyClaimed) {
      const [profile, creatures] = await Promise.all([
        repository.getProfile(userId),
        repository.listCreatures(userId),
      ]);
      const partner =
        creatures.find((creature) => creature.isStarter) ??
        [...creatures].sort((a, b) => a.createdAt.localeCompare(b.createdAt))[0];
      const pick = pickScrollReward({
        seed: `quest:${quest.id}:${quest.templateId}:${userId}`,
        kind: quest.reward.scroll,
        types: partner ? speciesTypes(partner.speciesId) : [],
        owned: profile?.scrolls ?? [],
      });
      scrollId = pick.scrollId;
      scrollShells = pick.shells;
    }

    const result = await repository.claimQuest({
      userId,
      periodKind: period,
      period: quest.periodIndex,
      slot,
      templateId: quest.templateId,
      shells: quest.reward.shells,
      energy: Math.min(quest.reward.energy, ENERGY.cap),
      xp: quest.reward.xp,
      tp: quest.reward.tp,
      eggSpecies: quest.reward.eggSpecies,
      material: quest.reward.material?.id ?? null,
      materialCount: quest.reward.material?.count ?? 0,
      scrollId,
      scrollShells,
      day: periods.day,
      now: nowMs,
      bonusShells: QUEST.streakBonus.shells,
      bonusEggSpecies: QUEST.streakBonus.egg ? streakBonusEgg(periods.day) : null,
    });
    switch (result.outcome) {
      case "claimed":
      case "already_claimed": {
        if (result.outcome === "claimed") {
          await noteRenown(repository, userId, nowMs, "quest");
        }
        // XP is granted only when this request actually wrote the claim; a
        // retry of a claimed quest answers the original reward and grants nothing.
        const progress =
          result.outcome === "claimed"
            ? await grantClaimXp(repository, userId, quest, result.bonus !== null, nowMs)
            : null;
        return c.json({
          outcome: result.outcome,
          alreadyClaimed: result.outcome === "already_claimed",
          quest: viewOf(quest, counters, {
            ...state,
            claims: [
              ...state.claims,
              {
                periodKind: period,
                period: quest.periodIndex,
                slot,
                templateId: quest.templateId,
                reward: result.reward,
                claimedAt: new Date(nowMs).toISOString(),
              },
            ],
          }),
          reward: result.reward,
          bonus: result.bonus,
          progress,
          shells: result.shells,
          energy: result.energy,
          energyUpdatedAt: result.energyUpdatedAt,
          streak: {
            ...streakView(result.streak, periods.day),
            lastDay: result.streak?.lastDay ?? null,
          },
        });
      }
      case "profile_missing":
        return errorResponse(c, 409, "profile_required", "Complete signup first");
      case "invalid":
        return errorResponse(c, 400, "bad_request", "Invalid quest claim");
    }
  });

  app.post("/quests/reroll", ctx.requireAuth, ctx.enforceRateLimit, async (c) => {
    const userId = c.get("userId") as string;
    const body = await readBody(c);
    const slot = body?.slot;
    if (!isSlot(slot)) {
      return errorResponse(c, 400, "bad_request", "slot must be 0, 1 or 2");
    }
    const nowMs = ctx.now();
    const loaded = await load(c, userId, nowMs);
    if (!loaded.ok) {
      return loaded.response;
    }
    const outcome = await loaded.repository.rerollQuest(userId, loaded.periods.day, slot, nowMs);
    switch (outcome) {
      case "already_rerolled":
        return errorResponse(c, 409, "quest_reroll_used", "You already rerolled a quest today");
      case "claimed":
        return errorResponse(c, 409, "quest_claimed", "That quest is already claimed");
      case "profile_missing":
        return errorResponse(c, 409, "profile_required", "Complete signup first");
      case "rerolled": {
        c.header("Cache-Control", "no-store");
        return c.json(
          listing(
            userId,
            nowMs,
            loaded.periods,
            { ...loaded.state, rerollSlot: slot },
            loaded.systems,
          ),
        );
      }
    }
  });
}

/** Days of quest counters the hourly cleanup keeps. */
export function questCleanupBeforeDay(nowMs: number): number {
  return Math.floor(nowMs / DAY_MS) - QUEST.activityRetentionDays;
}
