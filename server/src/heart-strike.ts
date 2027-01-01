import {
  BATTLE_CONTENT_VERSION,
  type BattleFieldV2,
  type BattleInputV2,
  baseTypes,
  battleLogV2For,
  type CombatantV2,
  computeStats,
  effectiveLoadout,
  effectiveOrders,
  HEART_STRIKE,
  type HeartPhase,
  heartDefenders,
  heartPhase,
  heartStrikeDamage,
  isValidRequestId,
  koStateAt,
  maxOrderSlots,
  progressAward,
  resolveFormation,
  type SideInputV2,
  type StoredBattleInputV2,
  simulateBattleV2,
  type TrainingPoints,
  toBattleLogV2,
  toStoredBattleInputV2,
} from "@wildweb/shared";
import type { Context, Hono, MiddlewareHandler } from "hono";
import type { AppEnv } from "./app";
import {
  type BlightClanCredit,
  HEART_REWARD_SPECIES,
  type HeartRecord,
  type NamedRegion,
} from "./blight";
import { buildChallengeV2Combatant, denBattleField, randomBattleSeed } from "./challenge";
import { noteClan } from "./clans";
import { errorResponse } from "./errors";
import type { Logger } from "./logging";
import { awardSafely } from "./progress";
import { noteQuest } from "./quests";
import type { GameRepository } from "./repository";
import { noteRenown } from "./seasons";
import type { PulseSource } from "./world";

// Blight Heart strikes (ADR-0215, cohesion audit #14): the Blight Heart as a
// shared raid. `POST /hearts/strike` is the one intent: the player names a
// Heart and a squad. The Worker builds the Heart's defender squad from the
// shared pure module, fights the battle on the v2 engine with a server seed,
// and turns the result into damage. Postgres (`heart_strike_apply`, 0072)
// applies that damage to the shared HP under the profile lock, moves the
// Heart's phase, and on the break pays every striker their Blightshards once.

export interface HeartForStrike extends HeartRecord {
  week: number;
}

export interface HeartStrikeOutcome {
  outcome: "struck";
  heart: HeartRecord;
  damage: number;
  hpBefore: number;
  phaseBefore: HeartPhase;
  phaseAfter: HeartPhase;
  broke: boolean;
  /** Contributors paid when this strike broke the Heart, else 0. */
  rewarded: number;
  /** How many Hearts have broken this season (the story chapter). */
  chapter: number;
  clanCredit: BlightClanCredit[];
  namedRegion: NamedRegion | null;
  energy: number;
  energyUpdatedAt: string;
}

export interface HeartStrikeStoredRecord {
  heartId: number;
  seed: string;
  input: StoredBattleInputV2;
  result: HeartStrikeOutcome;
}

export type ApplyHeartStrikeResult =
  | HeartStrikeOutcome
  | { outcome: "duplicate"; stored: HeartStrikeStoredRecord }
  | { outcome: "heart_gone" | "profile_missing" | "daily_cap" }
  | { outcome: "throttled"; retryAt: string }
  | { outcome: "insufficient_energy"; energy: number; energyUpdatedAt: string };

export interface ApplyHeartStrikeInput {
  userId: string;
  heartId: number;
  requestId: string;
  damage: number;
  phase: HeartPhase;
  seed: string;
  input: StoredBattleInputV2;
  cost: number;
  now: number;
  intervalMs: number;
  dailyCap: number;
  blightshards: number;
  rewardSpecies: Readonly<Record<string, string>>;
}

export interface HeartStrikeRepository {
  /** One Heart at its current shared HP for the week of `now`, or null. */
  heartForStrike(heartId: number, now: number): Promise<HeartForStrike | null>;
  applyHeartStrike(input: ApplyHeartStrikeInput): Promise<ApplyHeartStrikeResult>;
}

export interface HeartStrikeRouteContext {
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

/** The Heart's defender squad as v2 combatants, from the shared pure squad. */
export function heartDefenderCombatants(
  heart: Pick<HeartForStrike, "id" | "week" | "biome">,
  phase: HeartPhase,
): CombatantV2[] {
  return heartDefenders({
    heartId: heart.id,
    week: heart.week,
    biome: heart.biome,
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
      throw new Error(`heart strike: unknown species ${defender.speciesId}`);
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

function strikeBody(
  applied: HeartStrikeOutcome,
  extra: {
    winner: string;
    turns: number;
    knockedOut: string[];
    log: unknown;
    replayed: boolean;
    reward: { eggSpeciesId: string; energyRefill: boolean } | null;
    blightshards: number;
  },
) {
  const phaseChanged = applied.phaseBefore !== applied.phaseAfter;
  return {
    outcome: "struck" as const,
    heartId: applied.heart.id,
    biome: applied.heart.biome,
    damage: applied.damage,
    hpBefore: applied.hpBefore,
    heart: applied.heart,
    phaseBefore: applied.phaseBefore,
    phaseAfter: applied.phaseAfter,
    phaseChanged,
    broke: applied.broke,
    rewarded: applied.rewarded,
    blightshards: extra.blightshards,
    chapter: applied.chapter,
    clanCredit: applied.clanCredit,
    namedRegion: applied.namedRegion,
    reward: extra.reward,
    winner: extra.winner,
    turns: extra.turns,
    knockedOut: extra.knockedOut,
    log: extra.log,
    energy: applied.energy,
    energyUpdatedAt: applied.energyUpdatedAt,
    replayed: extra.replayed,
  };
}

export function registerHeartStrikeRoutes(app: Hono<AppEnv>, ctx: HeartStrikeRouteContext): void {
  app.post("/hearts/strike", ctx.requireAuth, ctx.enforceRateLimit, async (c) => {
    const userId = c.get("userId") as string;
    const body = await readBody(c);
    const rawHeart = body?.heartId;
    if (!Number.isSafeInteger(rawHeart) || (rawHeart as number) <= 0) {
      return errorResponse(c, 400, "bad_request", "heartId must be a heart id");
    }
    const heartId = rawHeart as number;
    const rawIds = body?.creatureIds;
    if (
      !Array.isArray(rawIds) ||
      rawIds.length < 1 ||
      rawIds.length > HEART_STRIKE.maxSquad ||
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
    const heart = await repository.heartForStrike(heartId, nowMs);
    if (!heart || heart.defeatedAt !== null || heart.hp <= 0) {
      return errorResponse(c, 409, "heart_gone", "That heart is gone");
    }
    const phase = heartPhase(heart.hp, heart.maxHp);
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
    const defenderCombatants = heartDefenderCombatants(heart, phase);
    const defenderIds = defenderCombatants.map((d) => d.id);
    const defenderFormation = resolveFormation(defenderIds) ?? { active: [], reserve: [] };
    const field: BattleFieldV2 = await denBattleField(repository, ctx.pulses, heart.biome, nowMs);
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
    const damage = heartStrikeDamage({
      winner: result.winner,
      knockedOut: result.knockedOut,
      defenderIds,
      phase,
    });
    const storedInput = toStoredBattleInputV2(input);
    const applied = await repository.applyHeartStrike({
      userId,
      heartId,
      requestId,
      damage,
      phase,
      seed,
      input: storedInput,
      cost: HEART_STRIKE.energyCost,
      now: nowMs,
      intervalMs: HEART_STRIKE.intervalMs,
      dailyCap: HEART_STRIKE.dailyCap,
      blightshards: HEART_STRIKE.blightshards,
      rewardSpecies: HEART_REWARD_SPECIES,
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
          reward:
            stored.result.broke && stored.result.rewarded > 0
              ? {
                  eggSpeciesId: HEART_REWARD_SPECIES[stored.result.heart.biome],
                  energyRefill: true,
                }
              : null,
          blightshards: stored.result.broke ? HEART_STRIKE.blightshards : 0,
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
        case "heart_gone":
          return errorResponse(c, 409, "heart_gone", "That heart is gone");
      }
    }
    // Best effort: the strike feeds the quest counters, the clan goal and Renown
    // (ADR-0282), exactly as the old flat Heart strike did.
    await noteQuest(repository, userId, nowMs, {
      kind: "cleanse",
      biome: applied.heart.biome,
      heart: true,
    });
    await noteClan(repository, userId, nowMs, "heart");
    await noteRenown(repository, userId, nowMs, "heartStrike");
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
    if (applied.broke) {
      try {
        await repository.activityEventAdd({
          playerId: null,
          kind: "heart_broken",
          tribe: null,
          data: { biome: applied.heart.biome },
          now: nowMs,
        });
        await repository.activityEventAdd({
          playerId: null,
          kind: "heart_ceremony",
          tribe: null,
          data: {
            biome: applied.heart.biome,
            region: applied.namedRegion?.name ?? null,
            clan: applied.namedRegion?.clanName ?? null,
            chapter: applied.chapter,
          },
          now: nowMs,
        });
      } catch {
        // Best effort: a missing Log line never fails the strike.
      }
    }
    const reward =
      applied.broke && applied.rewarded > 0
        ? { eggSpeciesId: HEART_REWARD_SPECIES[applied.heart.biome], energyRefill: true }
        : null;
    return c.json(
      strikeBody(applied, {
        winner: result.winner,
        turns: result.turns,
        knockedOut: result.knockedOut,
        log: toBattleLogV2(input, result),
        replayed: false,
        reward,
        blightshards: applied.broke ? HEART_STRIKE.blightshards : 0,
      }),
    );
  });
}
