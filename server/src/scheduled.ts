import { CHALLENGE, denCell, mapBits, utcDay } from "@wildweb/shared";
import { type BustleRepository, runBustleBatch, runBustleDaily } from "./bustle";
import { ENCOUNTER_ATTEMPT_RETENTION_MS } from "./encounters";
import type { Logger } from "./logging";
import { questCleanupBeforeDay } from "./quests";
import { RATE_LIMIT_RETENTION_MS } from "./rate-limit";
import type { GameRepository, MapRepository, WorldEventsRepository } from "./repository";
import { noteRenown } from "./seasons";
import type { SupabaseRpc } from "./supabase-rpc";
import { runWorldEventsSync } from "./world-events";

export const CRON_SCHEDULES = {
  energy: "*/20 * * * *",
  decay: "0 * * * *",
  koRecovery: "*/5 * * * *",
  season: "0 0 * * *",
} as const;

export type CronTask = keyof typeof CRON_SCHEDULES;

export function cronTaskFor(expression: string): CronTask | null {
  for (const [task, cron] of Object.entries(CRON_SCHEDULES)) {
    if (cron === expression) {
      return task as CronTask;
    }
  }
  return null;
}

export function runScheduled(
  controller: Pick<ScheduledController, "cron" | "scheduledTime">,
  logger: Logger,
): CronTask | null {
  const task = cronTaskFor(controller.cron);
  logger.info("cron_tick", {
    task: task ?? "unknown",
    cron: controller.cron,
    scheduledTime: controller.scheduledTime,
  });
  return task;
}

/** Hourly den decay: expired posts return their creature home (the creature
 * is never deleted), den strength is recomputed, and a den at zero strength
 * becomes unowned. Unowned, unguarded wild dens are deleted (ADR-0027). */
export async function runDecayTick(
  repository: Pick<GameRepository, "decayDens">,
  nowMs: number,
  logger: Logger,
): Promise<void> {
  const result = await repository.decayDens(nowMs);
  logger.info("den_decay", {
    expiredGuards: result.expiredGuards,
    densUpdated: result.densUpdated,
    densCleared: result.densCleared,
    densPruned: result.densPruned,
  });
}

/** Hourly, before den decay: position up to 1,000 existing dens that predate
 * the map cell columns (ADR-0132). Positions come from shared placeDen. */
export async function runMapBackfill(
  repository: Pick<MapRepository, "listUnpositionedDens" | "mapBackfill">,
  nowMs: number,
  logger: Logger,
): Promise<void> {
  const rows = await repository.listUnpositionedDens(1000);
  if (rows.length === 0) {
    logger.info("map_backfill", { seen: 0, updated: 0, cells: 0 });
    return;
  }
  const positioned = rows.flatMap((row) => {
    const cell = denCell(row.domain, row.biome);
    return cell === null ? [] : [{ domain: row.domain, cell, mapBits: mapBits(row.domain) }];
  });
  const result = await repository.mapBackfill(positioned, nowMs);
  logger.info("map_backfill", {
    seen: rows.length,
    updated: result.updated,
    cells: result.cells,
  });
}

/** Hourly, after den decay: recompute map cells and versions (ADR-0132). */
export async function runMapReconcile(
  repository: Pick<MapRepository, "mapReconcile">,
  nowMs: number,
  logger: Logger,
): Promise<void> {
  const result = await repository.mapReconcile(nowMs);
  logger.info("map_reconcile", { cells: result.cells });
}

/** Hourly, between the pulse and den decay: guards in Blighted dens fade 1.5x
 * faster (ADR-0110). */
export async function runBlightGuardDecay(
  repository: Pick<GameRepository, "ageBlightedGuards">,
  nowMs: number,
  logger: Logger,
): Promise<void> {
  const aged = await repository.ageBlightedGuards(nowMs);
  logger.info("blight_guard_decay", { aged });
}

/** Hourly, first: write this hour's World Pulse (idempotent; ADR-0034). */
export async function runWorldTick(
  repository: Pick<GameRepository, "worldTick">,
  nowMs: number,
  logger: Logger,
): Promise<void> {
  const pulse = await repository.worldTick(nowMs);
  logger.info("world_tick", { hour: pulse?.hour ?? -1, written: pulse !== null });
}

/** Hourly: delete rate-limit windows older than the retention period so the
 * counter table stays a few thousand rows at most (ADR-0025). */
export async function runRateLimitCleanup(
  rpc: SupabaseRpc,
  nowMs: number,
  logger: Logger,
): Promise<void> {
  const before = new Date(nowMs - RATE_LIMIT_RETENTION_MS).toISOString();
  const deleted = await rpc<number>("rate_limit_cleanup", { p_before: before });
  logger.info("rate_limit_cleanup", { deleted: Number(deleted) || 0 });
}

/** Hourly: delete encounter attempts older than 48h. They only back the
 * one-attempt-per-spawn rule and the daily cap; the dex keeps the lasting record
 * (ADR-0030). */
export async function runEncounterCleanup(
  rpc: SupabaseRpc,
  nowMs: number,
  logger: Logger,
): Promise<void> {
  const before = new Date(nowMs - ENCOUNTER_ATTEMPT_RETENTION_MS).toISOString();
  const deleted = await rpc<number>("encounter_attempts_cleanup", { p_before: before });
  logger.info("encounter_attempts_cleanup", { deleted: Number(deleted) || 0 });
}

/** Hourly: delete battle records older than the 28-day retention so the
 * table stays small on the free plan (ADR-0031). */
export async function runBattleCleanup(
  rpc: SupabaseRpc,
  nowMs: number,
  logger: Logger,
): Promise<void> {
  const before = new Date(nowMs - CHALLENGE.battleRetentionMs).toISOString();
  const deleted = await rpc<number>("battle_cleanup", { p_before: before });
  logger.info("battle_cleanup", { deleted: Number(deleted) || 0 });
}

/** Hourly: quest counters older than 14 days, old rerolls and claims (ADR-0100). */
export async function runQuestCleanup(
  rpc: SupabaseRpc,
  nowMs: number,
  logger: Logger,
): Promise<void> {
  const deleted = await rpc<number>("quest_cleanup", {
    p_before_day: questCleanupBeforeDay(nowMs),
  });
  logger.info("quest_cleanup", { deleted: Number(deleted) || 0 });
}

/** Hourly: delete soft-daily-cap counts older than yesterday (ADR-0043). They
 * are one number per player per UTC day and only today's is ever read. */
export async function runWildActionCleanup(
  rpc: SupabaseRpc,
  nowMs: number,
  logger: Logger,
): Promise<void> {
  const before = utcDay(nowMs - 86_400_000);
  const deleted = await rpc<number>("wild_action_cleanup", { p_before: before });
  logger.info("wild_action_cleanup", { deleted: Number(deleted) || 0 });
}

/** Hourly: activity Log rows older than 14 days (ADR-0156, ADR-0185). */
export async function runActivityCleanup(
  rpc: SupabaseRpc,
  nowMs: number,
  logger: Logger,
): Promise<void> {
  const before = new Date(nowMs - 14 * 24 * 60 * 60 * 1000).toISOString();
  const deleted = await rpc<number>("activity_events_prune", { p_before: before });
  logger.info("activity_cleanup", { deleted: Number(deleted) || 0 });
}

/** Hourly: village claim and donation rows older than 48 h (ADR-0537/0538). */
export async function runVillageCleanup(
  rpc: SupabaseRpc,
  nowMs: number,
  logger: Logger,
): Promise<void> {
  const before = new Date(nowMs - 48 * 60 * 60 * 1000).toISOString();
  const deleted = await rpc<number>("village_cleanup", { p_before: before });
  logger.info("village_cleanup", { deleted: Number(deleted) || 0 });
}

/** Daily: on Sunday UTC the weekly tally writes next week's biome control
 * from the standings at that moment (ADR-0160); no-op on other days. */
export async function runBiomeControlTally(
  rpc: SupabaseRpc,
  nowMs: number,
  logger: Logger,
): Promise<void> {
  const result = await rpc<{ weekStart?: string; written?: number }>("biome_control_tally", {
    p_now: new Date(nowMs).toISOString(),
  });
  logger.info("biome_control_tally", {
    weekStart: String(result?.weekStart ?? ""),
    written: Number(result?.written) || 0,
  });
}

/** Daily: archive finished seasons and open the next with the land-rush
 * reset (ADR-0161); idempotent. */
export async function runSeasonTick(
  rpc: SupabaseRpc,
  nowMs: number,
  logger: Logger,
): Promise<void> {
  const result = await rpc<{ season?: number; started?: boolean; archived?: number[] }>(
    "season_apply_tick",
    { p_now: new Date(nowMs).toISOString() },
  );
  logger.info("season_tick", {
    season: Number(result?.season) || 0,
    started: result?.started === true,
    archived: Array.isArray(result?.archived) ? result.archived.length : 0,
  });
}

/** Hourly: end expired caravan escort posts (trade S4, ADR-0582). XP pays in
 * settle_escorts exactly once; guard Renown (under the daily cap) pays here. */
export async function runEscortSettle(
  repository: Pick<GameRepository, "settleEscorts"> &
    Partial<Pick<GameRepository, "seasonAddRenown" | "getProfile" | "biomeControl">>,
  nowMs: number,
  logger: Logger,
): Promise<void> {
  const settled = await repository.settleEscorts(nowMs);
  if (repository.seasonAddRenown && repository.getProfile && repository.biomeControl) {
    for (const row of settled) {
      await noteRenown(repository as GameRepository, row.userId, nowMs, "guard");
    }
  }
  logger.info("escort_settle", { settled: settled.length });
}

/** Daily: one real write so the free Supabase project never pauses for
 * inactivity, independent of whether any player or other cron touched it
 * (ADR-0025). */
export async function runKeepAlive(rpc: SupabaseRpc, logger: Logger): Promise<void> {
  const beatAt = await rpc<string>("keep_alive", { p_source: "worker-cron" });
  logger.info("supabase_keep_alive", { beatAt: String(beatAt) });
}

export interface ScheduledDeps {
  repository: Pick<GameRepository, "decayDens" | "worldTick" | "ageBlightedGuards"> &
    Partial<
      Pick<GameRepository, "settleEscorts" | "seasonAddRenown" | "getProfile" | "biomeControl">
    > &
    Partial<Pick<MapRepository, "listUnpositionedDens" | "mapBackfill" | "mapReconcile">>;
  rpc: SupabaseRpc;
  /** Bustle pipeline storage (migration 0029); omitted by older tests that only exercise maintenance. */
  bustle?: Pick<
    BustleRepository,
    | "bustleStoreFetch"
    | "bustleNextBatch"
    | "bustleApplyBatch"
    | "bustleRegionBases"
    | "bustleHistory"
    | "bustlePublishDay"
  >;
  /** Injectable fetch for source tests; production uses the Worker's global fetch. */
  fetchImpl?: typeof fetch;
  /** Optional Cloudflare Radar token; unset until Mikey adds RADAR_API_TOKEN. */
  radarToken?: string;
  /** Real-world event storage (E1, ADR-0122); omitted by older tests. */
  events?: Pick<WorldEventsRepository, "worldEventsReplaceSource">;
  /** Raw EVENT_SOURCES_OFF value for the event sync. */
  eventSourcesOff?: string | undefined;
}

/** Runs the database work for a cron task. Each step is isolated so one
 * failing step (logged) does not skip the others. */
export async function runScheduledTask(
  task: CronTask | null,
  deps: ScheduledDeps,
  nowMs: number,
  logger: Logger,
): Promise<void> {
  const steps: Array<[string, () => Promise<void>]> = [];
  const bustle = deps.bustle;
  if (task === "decay") {
    const events = deps.events;
    if (events) {
      steps.push([
        "world_events_sync",
        async () => {
          await runWorldEventsSync(events, nowMs, logger, {
            fetchImpl: deps.fetchImpl,
            sourcesOff: deps.eventSourcesOff,
          });
        },
      ]);
    }
    steps.push(["world_tick", () => runWorldTick(deps.repository, nowMs, logger)]);
    steps.push(["blight_guard_decay", () => runBlightGuardDecay(deps.repository, nowMs, logger)]);
    const backfill = deps.repository.listUnpositionedDens;
    const mapBackfill = deps.repository.mapBackfill;
    if (backfill && mapBackfill) {
      steps.push([
        "map_backfill",
        () =>
          runMapBackfill(
            {
              listUnpositionedDens: backfill.bind(deps.repository),
              mapBackfill: mapBackfill.bind(deps.repository),
            },
            nowMs,
            logger,
          ),
      ]);
    }
    steps.push(["den_decay", () => runDecayTick(deps.repository, nowMs, logger)]);
    const settleEscorts = deps.repository.settleEscorts;
    if (settleEscorts) {
      steps.push([
        "escort_settle",
        () =>
          runEscortSettle(
            { ...deps.repository, settleEscorts: settleEscorts.bind(deps.repository) },
            nowMs,
            logger,
          ),
      ]);
    }
    const reconcile = deps.repository.mapReconcile;
    if (reconcile) {
      steps.push([
        "map_reconcile",
        () => runMapReconcile({ mapReconcile: reconcile.bind(deps.repository) }, nowMs, logger),
      ]);
    }
    steps.push(["rate_limit_cleanup", () => runRateLimitCleanup(deps.rpc, nowMs, logger)]);
    steps.push(["encounter_cleanup", () => runEncounterCleanup(deps.rpc, nowMs, logger)]);
    steps.push(["battle_cleanup", () => runBattleCleanup(deps.rpc, nowMs, logger)]);
    steps.push(["wild_action_cleanup", () => runWildActionCleanup(deps.rpc, nowMs, logger)]);
    steps.push(["quest_cleanup", () => runQuestCleanup(deps.rpc, nowMs, logger)]);
    steps.push(["activity_cleanup", () => runActivityCleanup(deps.rpc, nowMs, logger)]);
    steps.push(["village_cleanup", () => runVillageCleanup(deps.rpc, nowMs, logger)]);
    if (bustle) {
      steps.push([
        "bustle_batch",
        async () => {
          await runBustleBatch(bustle, nowMs, logger);
        },
      ]);
    }
  }
  if (task === "season") {
    steps.push(["supabase_keep_alive", () => runKeepAlive(deps.rpc, logger)]);
    steps.push(["biome_control_tally", () => runBiomeControlTally(deps.rpc, nowMs, logger)]);
    steps.push(["season_tick", () => runSeasonTick(deps.rpc, nowMs, logger)]);
    if (bustle) {
      steps.push([
        "bustle_fetch",
        async () => {
          await runBustleDaily(bustle, nowMs, logger, deps.fetchImpl, deps.radarToken);
        },
      ]);
    }
  }
  for (const [step, run] of steps) {
    try {
      await run();
    } catch (error) {
      logger.error("cron_step_failed", {
        step,
        name: error instanceof Error ? error.name : "UnknownError",
      });
    }
  }
}
