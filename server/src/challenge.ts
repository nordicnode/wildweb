import {
  ACTION_COSTS,
  type BattleInput,
  type BattleLog,
  bridgeBattleStats,
  CHALLENGE,
  type Combatant,
  isValidRequestId,
  KO_RECOVERY_MS,
  koUntilFrom,
  type ProgressAward,
  postStrengthAt,
  progressAward,
  readProgress,
  STATS_BRIDGE,
  type StatBlock,
  simulateBattle,
  toBattleLog,
  toStoredBattleInput,
} from "@wildweb/shared";
import type { Context, Hono, MiddlewareHandler } from "hono";
import type { AppEnv } from "./app";
import { errorResponse } from "./errors";
import type { Logger } from "./logging";
import { awardSafely } from "./progress";
import type {
  BattleRecord,
  ChallengeAttacker,
  ChallengeRefusal,
  ChallengeRules,
  DenRecord,
  GameRepository,
} from "./repository";
import { type DenTargets, denTargetError } from "./wild-sites";

// Challenges (M4-1, ADR-0031). The battle runs here with a server seed; Postgres
// validates and applies the result in one transaction (challenge_prepare /
// challenge_apply), refusing it ('stale') if the den changed in between.

export interface ChallengeRouteContext {
  requireAuth: MiddlewareHandler<AppEnv>;
  enforceRateLimit: MiddlewareHandler<AppEnv>;
  resolveRepository: (env: AppEnv["Bindings"]) => GameRepository | null;
  denTargets: DenTargets;
  /** Battle seed source; defaults to 128 random bits. Tests inject a fixed one. */
  battleSeed?: (() => string) | undefined;
  logger: Logger;
  now: () => number;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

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

export function randomBattleSeed(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/**
 * v1 battle stats for a combatant (ADR-0040): the shared D2 bridge from its
 * genes, temperament, training and level; the stored 4-stat row only when the
 * row has no D2 fields (impossible after migration 0014) or an unknown species.
 */
export function combatantStats(c: ChallengeAttacker): StatBlock {
  if (!c.progress) {
    return c.stats;
  }
  return bridgeBattleStats(c.speciesId, readProgress(c.progress)) ?? c.stats;
}

/**
 * XP/TP for everyone who fought (ADR-0040): the winning side gets battleWin,
 * the losing side battleLoss (60%), each with 1 TP. Defenders are other
 * players' creatures, awarded by id.
 */
export function battleAwards(
  attackers: readonly ChallengeAttacker[],
  defenders: readonly ChallengeAttacker[],
  winner: "attacker" | "defender",
): ProgressAward[] {
  const award = (c: ChallengeAttacker, won: boolean) =>
    progressAward({ creatureId: c.creatureId }, won ? "battleWin" : "battleLoss");
  return [
    ...attackers.map((a) => award(a, winner === "attacker")),
    ...defenders.map((d) => award(d, winner === "defender")),
  ];
}

export const CHALLENGE_RULES: ChallengeRules = {
  maxAttackers: CHALLENGE.maxAttackers,
  cooldownMs: CHALLENGE.denCooldownMs,
  minIntervalMs: CHALLENGE.minIntervalMs,
};

/**
 * Rebuilds the v1 replay log from a stored battle (seed + combatant snapshot).
 * v1 stays frozen: every stored version-1 battle replays exactly as it did.
 * Version-2 battles are replayed by the v2 engine (wired with the rule flag in
 * B4, ADR-0113); refusing them here is safer than replaying them with v1.
 */
export function battleLogFor(battle: BattleRecord): BattleLog {
  if ((battle.version ?? 1) !== 1) {
    throw new Error(`battleLogFor: battle version ${battle.version} is not v1`);
  }
  const input: BattleInput = {
    denBiome: battle.input.denBiome,
    attackers: battle.input.attackers,
    defenders: battle.input.defenders,
    seed: battle.seed,
  };
  return toBattleLog(input, simulateBattle(input));
}

function battleBody(
  battle: BattleRecord,
  extra: { den: DenRecord | null; energy: number | null; energyUpdatedAt: string | null },
) {
  const log = battleLogFor(battle);
  const createdAt = Date.parse(battle.createdAt);
  return {
    battleId: battle.id,
    denKey: battle.denDomain,
    winner: battle.winner,
    flipped: battle.flipped,
    attackerTribe: battle.attackerTribe,
    defenderTribe: battle.defenderTribe,
    ownerTribe:
      extra.den?.ownerTribe ?? (battle.flipped ? battle.attackerTribe : battle.defenderTribe),
    strength: extra.den?.strength ?? null,
    knockedOut: battle.knockedOut,
    koUntil:
      battle.knockedOut.length > 0 ? new Date(createdAt + KO_RECOVERY_MS).toISOString() : null,
    cooldownUntil: battle.flipped
      ? new Date(createdAt + CHALLENGE.denCooldownMs).toISOString()
      : null,
    log,
    energy: extra.energy,
    energyUpdatedAt: extra.energyUpdatedAt,
    createdAt: battle.createdAt,
  };
}

function retryAfterSeconds(retryAt: string, nowMs: number): number {
  const at = Date.parse(retryAt);
  return Number.isFinite(at) ? Math.max(1, Math.ceil((at - nowMs) / 1000)) : 1;
}

function challengeRefusal(c: Context<AppEnv>, result: ChallengeRefusal, nowMs: number): Response {
  switch (result.outcome) {
    case "profile_missing":
      return errorResponse(c, 409, "profile_required", "Complete signup first");
    case "tribe_required":
      return errorResponse(c, 409, "tribe_required", "Pick a tribe first");
    case "den_unowned":
      return errorResponse(c, 409, "den_unowned", "Nobody holds this den; guard it to claim it");
    case "own_den":
      return errorResponse(c, 409, "own_den", "Your tribe already holds this den");
    case "creature_not_found":
      return errorResponse(c, 404, "creature_not_found", "Creature not found");
    case "creature_posted":
      return errorResponse(c, 409, "creature_posted", "Creature is guarding a den");
    case "post_cap":
      return errorResponse(
        c,
        409,
        "post_cap",
        "Winning would post more than 3 of your creatures; bring fewer",
      );
    case "creature_ko":
      return errorResponse(c, 409, "creature_ko", "Creature is recovering from KO");
    case "den_cooldown":
      c.header("Retry-After", String(retryAfterSeconds(result.retryAt, nowMs)));
      return errorResponse(c, 409, "den_cooldown", "This den just changed hands");
    case "throttled":
      c.header("Retry-After", String(retryAfterSeconds(result.retryAt, nowMs)));
      return errorResponse(c, 429, "rate_limited", "Too many challenges");
  }
}

export function registerChallengeRoutes(app: Hono<AppEnv>, ctx: ChallengeRouteContext): void {
  // Challenge a den held by another tribe (M4-1, ADR-0031). The battle runs here
  // with a server seed; Postgres validates and applies the result in one
  // transaction, refusing it ('stale') if the den changed in between.
  app.post("/challenge", ctx.requireAuth, ctx.enforceRateLimit, async (c) => {
    const userId = c.get("userId") as string;
    const body = await readBody(c);
    const rawIds = body?.creatureIds;
    if (
      !Array.isArray(rawIds) ||
      rawIds.length < CHALLENGE.minAttackers ||
      rawIds.length > CHALLENGE.maxAttackers ||
      !rawIds.every((id) => typeof id === "string" && UUID_RE.test(id))
    ) {
      return errorResponse(c, 400, "bad_request", "creatureIds must list 1 to 3 creature ids");
    }
    const creatureIds = (rawIds as string[]).map((id) => id.toLowerCase());
    if (new Set(creatureIds).size !== creatureIds.length) {
      return errorResponse(c, 400, "bad_request", "creatureIds must not repeat");
    }
    const requestId = body?.requestId;
    if (!isValidRequestId(requestId)) {
      return errorResponse(c, 400, "bad_request", "requestId must be 8-64 letters, digits, - or _");
    }
    // Same den targets as scout/guard (ADR-0043): `site`, or a curated `denKey`.
    const target = await ctx.denTargets.resolve(c.env, body);
    if (!target.ok) {
      return denTargetError(c, target);
    }
    const { key: domain, biome } = target.den;

    const repository = ctx.resolveRepository(c.env);
    if (!repository) {
      return errorResponse(c, 500, "internal_error", "Repository unavailable");
    }

    const nowMs = ctx.now();
    await ctx.denTargets.rewardFactor(repository, userId, target.den, nowMs);
    const base = { userId, domain, creatureIds, requestId, now: nowMs, rules: CHALLENGE_RULES };
    // One retry when the den changed between reading it and applying the result.
    for (let attempt = 0; attempt < 2; attempt++) {
      const prepared = await repository.prepareChallenge(base);
      if (prepared.outcome === "duplicate") {
        return c.json({
          ...battleBody(prepared.battle, { den: null, energy: null, energyUpdatedAt: null }),
          replayed: true,
        });
      }
      if (prepared.outcome !== "ready") {
        return challengeRefusal(c, prepared, nowMs);
      }
      const ownerTribe = prepared.den.ownerTribe;
      if (ownerTribe === null) {
        return errorResponse(c, 409, "den_unowned", "Nobody holds this den; guard it to claim it");
      }

      const attackers: Combatant[] = prepared.attackers.map((a) => ({
        creatureId: a.creatureId,
        speciesId: a.speciesId,
        stats: combatantStats(a),
      }));
      const defenders: Combatant[] = prepared.defenders.map((d) => ({
        creatureId: d.creatureId,
        speciesId: d.speciesId,
        stats: combatantStats(d),
        postStrength: postStrengthAt(Date.parse(d.postedAt), nowMs),
      }));
      const seed = (ctx.battleSeed ?? randomBattleSeed)();
      const input: BattleInput = { denBiome: biome, attackers, defenders, seed };
      const result = simulateBattle(input);

      const applied = await repository.applyChallenge({
        ...base,
        expectedOwner: ownerTribe,
        expectedGuards: prepared.defenders.map((d) => ({
          creatureId: d.creatureId,
          postedAt: d.postedAt,
        })),
        winner: result.winner,
        knockedOut: result.knockedOut,
        seed,
        input: { ...toStoredBattleInput(input), bridge: STATS_BRIDGE.version },
        cost: ACTION_COSTS.challenge,
        koUntil: koUntilFrom(nowMs),
      });
      if (applied.outcome === "stale") {
        continue;
      }
      if (applied.outcome === "resolved") {
        // Best effort: a failed award never undoes or fails the battle.
        await awardSafely(
          repository,
          userId,
          battleAwards(prepared.attackers, prepared.defenders, result.winner),
          () => ctx.logger.error("award_progress_failed", { requestId: c.get("requestId") }),
        );
        return c.json({
          ...battleBody(applied.battle, {
            den: applied.den,
            energy: applied.energy,
            energyUpdatedAt: applied.energyUpdatedAt,
          }),
          replayed: false,
        });
      }
      if (applied.outcome === "duplicate") {
        return c.json({
          ...battleBody(applied.battle, { den: null, energy: null, energyUpdatedAt: null }),
          replayed: true,
        });
      }
      if (applied.outcome === "insufficient_energy") {
        return errorResponse(c, 409, "insufficient_energy", "Not enough energy");
      }
      if (applied.outcome === "invalid_result") {
        ctx.logger.error("challenge_invalid_result", { requestId: c.get("requestId") });
        return errorResponse(c, 500, "internal_error", "Internal server error");
      }
      return challengeRefusal(c, applied, nowMs);
    }
    return errorResponse(c, 409, "conflict", "The den changed during the challenge; try again");
  });
}
