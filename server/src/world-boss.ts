import {
  BATTLE_CONTENT_VERSION,
  type BattleFieldV2,
  type BattleInputV2,
  type BiomeId,
  baseTypes,
  battleLogV2For,
  type CombatantV2,
  type CreatureSpeciesId,
  computeStats,
  effectiveLoadout,
  effectiveOrders,
  HOUR_MS,
  isValidRequestId,
  koStateAt,
  koUntilFrom,
  maxOrderSlots,
  progressAward,
  resolveFormation,
  type SideInputV2,
  type StoredBattleInputV2,
  simulateBattleV2,
  TITAN,
  type TitanLootTier,
  type TitanPhase,
  type TitanPreviousOutcome,
  type TrainingPoints,
  titanPhase,
  titanPhaseLine,
  toBattleLogV2,
  toStoredBattleInputV2,
  WORLD_BOSS,
  type WorldBossRecord,
  worldBossDamage,
  worldBossDefenders,
  worldBossFor,
  worldBossHpMax,
  worldBossLine,
  worldBossRewardLine,
  worldBossRewards,
  worldBossStatus,
  worldBossStrikeLine,
  worldBossWeekAt,
} from "@wildweb/shared";
import type { Context, Hono, MiddlewareHandler } from "hono";
import type { AppEnv } from "./app";
import { buildChallengeV2Combatant, denBattleField, randomBattleSeed } from "./challenge";
import { errorResponse } from "./errors";
import type { Logger } from "./logging";
import { awardSafely } from "./progress";
import type { GameRepository } from "./repository";
import type { PulseSource } from "./world";

// World boss v1, the Titan Hunt core (ADR-0573, titans.md act 2): one boss
// rises for the last three days of every Blight week. `GET /world-boss` answers the
// week's boss, its Titan phase and its window; `POST /world-boss/strike` is
// the one intent: the player names a squad of healthy creatures at home,
// the Worker builds the boss's defenders from the shared pure module, fights
// the battle on the v2 engine with a server seed, and turns the result into
// Titan contribution. Postgres (`world_boss_strike_apply`, 0143) applies it
// to the one shared HP pool under the profile lock, writes KO-only recovery
// (8 h, nothing is ever lost) for the player's knocked-out creatures, and
// when the boss falls pays each striker once on their own action tier in
// existing economies only (Blightshards — a full bag never eats the
// payout — Shells, a full energy bar). The pool is turnout-scaled
// (titanHpMax from 7-day actives, last week's median and outcome). The
// client sends creature ids and a request id only — never a site or URL.

export interface WorldBossRecordState {
  week: number;
  biome: BiomeId;
  speciesId: string;
  name: string;
  hp: number;
  maxHp: number;
  opensAt: string;
  closesAt: string;
  defeatedAt: string | null;
}

export interface WorldBossStrikeOutcome {
  outcome: "struck";
  week: number;
  biome: BiomeId;
  speciesId: string;
  name: string;
  damage: number;
  hpBefore: number;
  hp: number;
  maxHp: number;
  defeated: boolean;
  defeatedAt: string | null;
  /** Strikers paid when this strike brought the boss down, else 0. */
  rewarded: number;
  /** The striker's total damage this week. */
  yourDamage: number;
  /** The striker's actions against this boss (their loot tier counts these). */
  yourActions: number;
  /** The striker's personal loot tier (titans.md 3.5). */
  tier: TitanLootTier;
  /** Paid to this striker when this strike brought the boss down, else null. */
  reward: {
    blightshards: number;
    shells: number;
    egg: boolean;
    /** --- scroll sources (ADR-0705) --- T3 scroll id paid, else null. */
    scroll?: string | null;
    scrollShells?: number;
  } | null;
  energy: number;
  energyUpdatedAt: string;
}

export interface WorldBossStrikeStoredRecord {
  week: number;
  seed: string;
  input: StoredBattleInputV2;
  result: WorldBossStrikeOutcome;
}

export type ApplyWorldBossStrikeResult =
  | WorldBossStrikeOutcome
  | { outcome: "duplicate"; stored: WorldBossStrikeStoredRecord }
  | {
      outcome:
        | "boss_missing"
        | "boss_closed"
        | "boss_gone"
        | "profile_missing"
        | "daily_cap"
        | "creature_not_found"
        | "creature_posted"
        | "creature_ko";
    }
  | { outcome: "throttled"; retryAt: string }
  | { outcome: "insufficient_energy"; energy: number; energyUpdatedAt: string };

export interface ApplyWorldBossStrikeInput {
  userId: string;
  week: number;
  requestId: string;
  damage: number;
  seed: string;
  input: StoredBattleInputV2;
  cost: number;
  now: number;
  intervalMs: number;
  dailyCap: number;
  /** The striking squad: SQL locks these rows and re-checks ko/posted (ADR-0707). */
  squadCreatureIds: string[];
  /** The player's own creatures knocked out in the bout: KO-only recovery. */
  knockedOutCreatureIds: string[];
  /** When those creatures are healthy again (koUntilFrom). */
  koUntil: number;
  /** Personal loot: the chest per tier and the tier rules (titans.md 3.5). */
  rewards: {
    tiers: Array<{
      blightshards: number;
      shells: number;
      egg: boolean;
      scroll?: "any" | null;
    }>;
    tier2Actions: number;
    tier3Actions: number;
    newAccountDays: number;
  };
}

export interface WorldBossEnsureInput {
  week: number;
  biome: string;
  speciesId: string;
  name: string;
  maxHp: number;
  opensAt: string;
  closesAt: string;
  now: number;
}

/** Real turnout the pool is sized from (titans.md 3.4); read from Postgres. */
export interface WorldBossTurnout {
  /** Players who spent energy in the last 7 days (the Blight-heart definition). */
  activePlayers7d: number;
  /** Median strike damage last week, or null before the first hunt. */
  medianBoutDamage: number | null;
  /** How last week's boss ended, for the +/-15% adjustment. */
  previousOutcome: TitanPreviousOutcome | null;
}

export interface WorldBossRepository {
  /** The week's boss as stored, or null before anyone opened it. */
  worldBossForWeek(week: number): Promise<WorldBossRecordState | null>;
  /** Opens the week's boss; first caller wins and every later call answers the stored one. */
  worldBossEnsure(input: WorldBossEnsureInput): Promise<WorldBossRecordState>;
  /** Turnout for sizing this week's pool; never writes. */
  worldBossTurnout(week: number, now: number): Promise<WorldBossTurnout>;
  /** The stored strike for (player, requestId), so a retry answers it even after the fall. */
  worldBossStrikeFor(
    userId: string,
    requestId: string,
  ): Promise<WorldBossStrikeStoredRecord | null>;
  applyWorldBossStrike(input: ApplyWorldBossStrikeInput): Promise<ApplyWorldBossStrikeResult>;
}

export interface WorldBossRouteContext {
  requireAuth: MiddlewareHandler<AppEnv>;
  enforceRateLimit: MiddlewareHandler<AppEnv>;
  resolveRepository: (env: AppEnv["Bindings"]) => GameRepository | null;
  pulses?: PulseSource | undefined;
  /** Battle seed source; defaults to 128 random bits. Tests inject a fixed one. */
  battleSeed?: (() => string) | undefined;
  logger: Logger;
  now: () => number;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const ZERO_TP: TrainingPoints = {
  vigor: 0,
  stamina: 0,
  bite: 0,
  guard: 0,
  spark: 0,
  ward: 0,
  wits: 0,
};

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

function sideFor(
  creatures: CombatantV2[],
  active: string[],
  reserve: string[],
  defending: boolean,
): SideInputV2 {
  const side: SideInputV2 = { creatures, active, defending };
  if (reserve.length > 0) {
    side.reserve = reserve;
  }
  return side;
}

/** The boss's defender squad as v2 combatants, from the shared pure squad. */
export function worldBossDefenderCombatants(
  boss: Pick<WorldBossRecordState, "week" | "biome">,
  phase: TitanPhase,
): CombatantV2[] {
  return worldBossDefenders({
    week: boss.week,
    biome: boss.biome,
    phase,
  }).map((defender): CombatantV2 => {
    const stats = computeStats({
      speciesId: defender.speciesId,
      genes: defender.genes,
      temperament: defender.temperament,
      tp: ZERO_TP,
      level: defender.level,
      size: 2,
    });
    if (!stats) {
      throw new Error(`world boss: unknown species ${defender.speciesId}`);
    }
    const loadout = effectiveLoadout(undefined, defender.speciesId);
    const orders = effectiveOrders(undefined, loadout, {
      maxRules: maxOrderSlots({ level: defender.level, bond: 0 }),
    });
    const types = baseTypes(defender.speciesId) ?? (["mire"] as const);
    return {
      id: defender.id,
      speciesId: defender.speciesId,
      types: [...types],
      level: defender.level,
      stats,
      techniques: loadout,
      orders,
    };
  });
}

/** The shared pure record of a stored boss (name, window and HP as Postgres holds them). */
function bossRecord(boss: WorldBossRecordState): WorldBossRecord {
  const opensAt = Date.parse(boss.opensAt);
  const closesAt = Date.parse(boss.closesAt);
  return {
    week: boss.week,
    biome: boss.biome,
    speciesId: boss.speciesId as CreatureSpeciesId,
    name: boss.name,
    maxHp: boss.maxHp,
    opensAtHour: Math.floor(opensAt / HOUR_MS),
    closesAtHour: Math.floor(closesAt / HOUR_MS),
    opensAt,
    closesAt,
  };
}

function bossBody(boss: WorldBossRecordState, nowMs: number) {
  const record = bossRecord(boss);
  const defeatedAt = boss.defeatedAt === null ? null : Date.parse(boss.defeatedAt);
  return {
    week: boss.week,
    biome: boss.biome,
    speciesId: boss.speciesId,
    name: boss.name,
    hp: boss.hp,
    maxHp: boss.maxHp,
    opensAt: boss.opensAt,
    closesAt: boss.closesAt,
    defeatedAt: boss.defeatedAt,
    status: worldBossStatus(record, nowMs, defeatedAt),
    // Unsized (maxHp 0) is not defeated: turnout is unknown, it has not spawned.
    phase: boss.maxHp > 0 ? titanPhase(boss.hp, boss.maxHp) : "awakening",
    phaseLine:
      boss.maxHp > 0
        ? titanPhaseLine(titanPhase(boss.hp, boss.maxHp))
        : "It has not gathered yet. Check back when more trainers are about.",
    line: worldBossLine(record, nowMs, boss.hp, defeatedAt),
    // Personal loot preview: T1/T2/T3 chests, earned on your own actions.
    rewards: worldBossRewards(1),
    rewardTiers: [worldBossRewards(1), worldBossRewards(2), worldBossRewards(3)],
  };
}

export function registerWorldBossRoutes(app: Hono<AppEnv>, ctx: WorldBossRouteContext): void {
  app.get("/world-boss", ctx.requireAuth, ctx.enforceRateLimit, async (c) => {
    const repository = ctx.resolveRepository(c.env);
    if (!repository) {
      return errorResponse(c, 500, "internal_error", "Repository unavailable");
    }
    const nowMs = ctx.now();
    const week = worldBossWeekAt(nowMs);
    const stored = await repository.worldBossForWeek(week);
    // Before anyone opens it, preview the turnout-sized pool (read-only;
    // the first strike locks the size in Postgres). Turnout unknown sizes
    // to 0: the card says it has not gathered, and nothing spawns.
    const previewHp = stored
      ? stored.maxHp
      : worldBossHpMax(await repository.worldBossTurnout(week, nowMs));
    const planned = worldBossFor(week, previewHp);
    const boss: WorldBossRecordState = stored ?? {
      week,
      biome: planned.biome,
      speciesId: planned.speciesId,
      name: planned.name,
      hp: planned.maxHp,
      maxHp: planned.maxHp,
      opensAt: new Date(planned.opensAt).toISOString(),
      closesAt: new Date(planned.closesAt).toISOString(),
      defeatedAt: null,
    };
    return c.json({ boss: bossBody(boss, nowMs) });
  });

  app.post("/world-boss/strike", ctx.requireAuth, ctx.enforceRateLimit, async (c) => {
    const userId = c.get("userId") as string;
    const body = await readBody(c);
    const rawIds = body?.creatureIds;
    if (
      !Array.isArray(rawIds) ||
      rawIds.length < 1 ||
      rawIds.length > WORLD_BOSS.maxSquad ||
      !rawIds.every((id) => typeof id === "string" && UUID_RE.test(id))
    ) {
      return errorResponse(c, 400, "bad_request", "creatureIds must list 1 to 3 creature ids");
    }
    const creatureIds = (rawIds as string[]).map((id) => id.toLowerCase());
    if (new Set(creatureIds).size !== creatureIds.length) {
      return errorResponse(c, 400, "bad_request", "creatureIds must not repeat");
    }
    let active: string[] | undefined;
    if (body?.active !== undefined) {
      if (
        !Array.isArray(body.active) ||
        !body.active.every((id) => typeof id === "string" && UUID_RE.test(id))
      ) {
        return errorResponse(c, 400, "bad_request", "active must list creature ids");
      }
      active = (body.active as string[]).map((id) => id.toLowerCase());
    }
    if (active !== undefined && resolveFormation(creatureIds, active) === null) {
      return errorResponse(
        c,
        400,
        "bad_request",
        "active must name exactly the 1-2 creatures taking the field",
      );
    }
    const requestId = body?.requestId;
    if (!isValidRequestId(requestId)) {
      return errorResponse(c, 400, "bad_request", "requestId must be 8-64 letters, digits, - or _");
    }
    const repository = ctx.resolveRepository(c.env);
    if (!repository) {
      return errorResponse(c, 500, "internal_error", "Repository unavailable");
    }
    const nowMs = ctx.now();
    // A retry answers the stored strike first: after the fall (or with the
    // squad now resting from KO) it must not read as boss_gone/creature_ko.
    const storedStrike = await repository.worldBossStrikeFor(userId, requestId);
    if (storedStrike) {
      return c.json(
        strikeBody(storedStrike.result, {
          winner: "attacker",
          turns: 0,
          knockedOut: [],
          log: battleLogV2For(storedStrike.seed, storedStrike.input),
          replayed: true,
          reward: storedStrike.result.reward,
        }),
      );
    }
    const week = worldBossWeekAt(nowMs);
    const planned = worldBossFor(week);
    const existing = await repository.worldBossForWeek(week);
    const plannedState: WorldBossRecordState = {
      week,
      biome: planned.biome,
      speciesId: planned.speciesId,
      name: planned.name,
      hp: planned.maxHp,
      maxHp: planned.maxHp,
      opensAt: new Date(planned.opensAt).toISOString(),
      closesAt: new Date(planned.closesAt).toISOString(),
      defeatedAt: null,
    };
    const seen = existing ?? plannedState;
    // Only a stored boss can be down; an unopened one is unsized (hp 0)
    // until turnout sizes it below.
    if (existing && (existing.defeatedAt !== null || existing.hp <= 0)) {
      return errorResponse(c, 409, "boss_gone", "That boss is already down");
    }
    if (nowMs < Date.parse(seen.opensAt)) {
      return errorResponse(c, 409, "boss_closed", "That boss has not arrived yet");
    }
    if (nowMs >= Date.parse(seen.closesAt)) {
      return errorResponse(c, 409, "boss_gone", "That boss has gone back to the Blight");
    }
    // Size the pool from real turnout via titanHpMax (server computes,
    // SQL clamps 500..2,000,000). Unknown turnout sizes to 0: do not spawn.
    let boss = existing;
    if (!boss) {
      const maxHp = worldBossHpMax(await repository.worldBossTurnout(week, nowMs));
      if (maxHp === 0) {
        return errorResponse(
          c,
          409,
          "boss_closed",
          "That boss has not gathered yet — not enough trainers about",
        );
      }
      boss = await repository.worldBossEnsure({
        week,
        biome: planned.biome,
        speciesId: planned.speciesId,
        name: planned.name,
        maxHp,
        opensAt: plannedState.opensAt,
        closesAt: plannedState.closesAt,
        now: nowMs,
      });
    }
    const phase = titanPhase(boss.hp, boss.maxHp);
    const creatures = await repository.listCreatures(userId);
    const byId = new Map(creatures.map((creature) => [creature.id, creature]));
    const squad = [];
    for (const id of creatureIds) {
      const creature = byId.get(id);
      if (!creature) {
        return errorResponse(c, 404, "creature_not_found", "Creature not found");
      }
      if (koStateAt(creature.status, creature.koUntil ?? null, nowMs).status === "ko") {
        return errorResponse(c, 409, "creature_ko", "Creature is recovering from KO");
      }
      if (creature.status === "posted") {
        return errorResponse(c, 409, "creature_posted", "Creature is guarding a den");
      }
      squad.push(creature);
    }
    const profile = await repository.getProfile(userId);
    const formation = resolveFormation(creatureIds, active);
    if (!formation) {
      return errorResponse(
        c,
        400,
        "bad_request",
        "active must name exactly the 1-2 creatures taking the field",
      );
    }
    const attackerCombatants = squad.map((creature) =>
      buildChallengeV2Combatant(
        {
          creatureId: creature.id,
          speciesId: creature.speciesId,
          stats: creature.stats,
          progress: {
            genes: creature.genes ?? null,
            temperament: creature.temperament ?? null,
            xp: creature.xp ?? null,
            tp: creature.tp,
            tpUnspent: creature.tpUnspent ?? null,
            size: creature.genome?.size ?? null,
          },
          ...(creature.loadout ? { loadout: creature.loadout } : {}),
          ...(creature.heldItem !== undefined ? { heldItem: creature.heldItem } : {}),
          ...(creature.orders ? { orders: creature.orders } : {}),
        },
        { nowMs, ownerCreatedAt: profile?.createdAt },
      ),
    );
    const defenderCombatants = worldBossDefenderCombatants(boss, phase);
    const defenderIds = defenderCombatants.map((d) => d.id);
    const defenderFormation = resolveFormation(defenderIds) ?? { active: [], reserve: [] };
    const field: BattleFieldV2 = await denBattleField(repository, ctx.pulses, boss.biome, nowMs);
    const seed = (ctx.battleSeed ?? randomBattleSeed)();
    const input: BattleInputV2 = {
      version: 2,
      dataVersion: BATTLE_CONTENT_VERSION,
      mode: "den",
      seed,
      field,
      sides: [
        sideFor(attackerCombatants, formation.active, formation.reserve, false),
        sideFor(defenderCombatants, defenderFormation.active, defenderFormation.reserve, true),
      ],
    };
    const result = simulateBattleV2(input);
    const damage = worldBossDamage({
      winner: result.winner,
      knockedOut: result.knockedOut,
      defenderIds,
      phase,
    });
    const storedInput = toStoredBattleInputV2(input);
    const applied = await repository.applyWorldBossStrike({
      userId,
      week,
      requestId,
      damage,
      seed,
      input: storedInput,
      cost: WORLD_BOSS.energyCost,
      now: nowMs,
      intervalMs: WORLD_BOSS.intervalMs,
      dailyCap: WORLD_BOSS.dailyCap,
      squadCreatureIds: creatureIds,
      knockedOutCreatureIds: result.knockedOut.filter((id) => creatureIds.includes(id)),
      koUntil: koUntilFrom(nowMs),
      rewards: {
        tiers: [worldBossRewards(1), worldBossRewards(2), worldBossRewards(3)],
        tier2Actions: TITAN.tier2Actions,
        tier3Actions: TITAN.tier3Actions,
        newAccountDays: TITAN.newAccountDays,
      },
    });
    if (applied.outcome === "duplicate") {
      const stored = applied.stored;
      return c.json(
        strikeBody(stored.result, {
          winner: "attacker",
          turns: 0,
          knockedOut: [],
          log: battleLogV2For(stored.seed, stored.input),
          replayed: true,
          reward: stored.result.reward,
        }),
      );
    }
    if (applied.outcome !== "struck") {
      switch (applied.outcome) {
        case "profile_missing":
          return errorResponse(c, 409, "profile_required", "Complete signup first");
        case "insufficient_energy":
          return errorResponse(c, 409, "insufficient_energy", "Not enough energy");
        case "throttled":
          c.header(
            "Retry-After",
            String(Math.max(1, Math.ceil((Date.parse(applied.retryAt) - nowMs) / 1000))),
          );
          return errorResponse(c, 429, "strike_throttled", "Striking again in a moment");
        case "daily_cap":
          return errorResponse(c, 409, "strike_cap", "Daily strikes used up");
        case "creature_not_found":
          return errorResponse(c, 404, "creature_not_found", "Creature not found");
        case "creature_ko":
          return errorResponse(c, 409, "creature_ko", "Creature is recovering from KO");
        case "creature_posted":
          return errorResponse(c, 409, "creature_posted", "Creature is guarding a den");
        case "boss_missing":
        case "boss_closed":
        case "boss_gone":
          return errorResponse(c, 409, "boss_gone", "That boss is gone");
      }
    }
    // Best effort: a failed award never undoes or fails the strike.
    await awardSafely(
      repository,
      userId,
      attackerCombatants.map((creature) =>
        progressAward(
          { creatureId: creature.id },
          result.winner === "attacker" ? "battleWin" : "battleLoss",
        ),
      ),
      () => ctx.logger.error("award_progress_failed", { requestId: c.get("requestId") }),
    );
    const reward = applied.reward;
    return c.json(
      strikeBody(applied, {
        winner: result.winner,
        turns: result.turns,
        knockedOut: result.knockedOut,
        log: toBattleLogV2(input, result),
        replayed: false,
        reward,
      }),
    );
  });
}

function strikeBody(
  applied: WorldBossStrikeOutcome,
  extra: {
    winner: string;
    turns: number;
    knockedOut: string[];
    log: unknown;
    replayed: boolean;
    reward: {
      blightshards: number;
      shells: number;
      egg: boolean;
      scroll?: string | null;
      scrollShells?: number;
    } | null;
  },
) {
  return {
    outcome: "struck" as const,
    week: applied.week,
    biome: applied.biome,
    speciesId: applied.speciesId,
    name: applied.name,
    damage: applied.damage,
    hpBefore: applied.hpBefore,
    hp: applied.hp,
    maxHp: applied.maxHp,
    phaseBefore: titanPhase(applied.hpBefore, applied.maxHp),
    phaseAfter: titanPhase(applied.hp, applied.maxHp),
    phaseLine: titanPhaseLine(titanPhase(applied.hp, applied.maxHp)),
    defeated: applied.defeated,
    defeatedAt: applied.defeatedAt,
    rewarded: applied.rewarded,
    yourDamage: applied.yourDamage,
    yourActions: applied.yourActions,
    tier: applied.tier,
    reward: extra.reward,
    rewardLine: extra.reward ? worldBossRewardLine(extra.reward) : null,
    line: worldBossStrikeLine(applied.damage, applied.defeated, {
      week: applied.week,
      biome: applied.biome,
      speciesId: applied.speciesId as CreatureSpeciesId,
      name: applied.name,
      maxHp: applied.maxHp,
      opensAtHour: 0,
      closesAtHour: 0,
      opensAt: 0,
      closesAt: 0,
    }),
    winner: extra.winner,
    turns: extra.turns,
    knockedOut: extra.knockedOut,
    log: extra.log,
    energy: applied.energy,
    energyUpdatedAt: applied.energyUpdatedAt,
    replayed: extra.replayed,
  };
}
