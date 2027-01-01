import {
  ACTION_COSTS,
  BATTLE_CONTENT_VERSION,
  type BattleFieldV2,
  type BattleInput,
  type BattleInputV2,
  type BattleLog,
  type BattleLogV2,
  BIOMES,
  BOND_AWARDS,
  baseTypes,
  battleFieldFromWorld,
  battleLogV2For,
  battleSummaryV2,
  bridgeBattleStats,
  CHALLENGE,
  type Combatant,
  type CombatantV2,
  computeStats,
  DEN_HELD_AWARD,
  denChallengeLevel,
  effectiveOrders,
  hasHomeAdvantage,
  isItemId,
  isTraitId,
  isValidRequestId,
  KO_RECOVERY_MS,
  koUntilFrom,
  loadoutFor,
  maxOrderSlots,
  type ProgressAward,
  phaseAt,
  postStrengthAt,
  progressAward,
  readProgress,
  resolveFormation,
  type SideInputV2,
  STATS_BRIDGE,
  type StatBlock,
  type StoredBattleInput,
  type StoredBattleInputV2,
  simulateBattle,
  simulateBattleV2,
  TRIBES,
  toBattleLog,
  toStoredBattleInput,
  toStoredBattleInputV2,
} from "@wildweb/shared";
import type { Context, Hono, MiddlewareHandler } from "hono";
import type { AppEnv } from "./app";
import { awardBondSafely } from "./bond";
import { battleV2Enabled } from "./config";
import { errorResponse } from "./errors";
import type { Logger } from "./logging";
import { awardSafely } from "./progress";
import type {
  BattleRecord,
  ChallengeAttacker,
  ChallengeDefender,
  ChallengeRefusal,
  ChallengeRules,
  CreatureRecord,
  DenRecord,
  GameRepository,
} from "./repository";
import { noteRenown } from "./seasons";
import type { ControlSource } from "./tribes";
import { type DenTargets, denTargetError } from "./wild-sites";
import type { PulseSource } from "./world";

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
  /** World pulse source for the den's ambient weather (ADR-0118); absent reads clear. */
  pulses?: PulseSource | undefined;
  /** Weekly biome control (ADR-0160); absent means no home advantage. */
  control?: ControlSource | undefined;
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

/**
 * A failed challenge honours the guards (ADR-0155): each defending creature's
 * owner earns den-held XP for every creature that held, and a little Shells.
 * Best effort: a failed bonus never undoes or fails the battle.
 */
export async function awardBattleBond(
  repository: Pick<GameRepository, "awardBond">,
  attackerId: string,
  attackerCreatureIds: readonly string[],
  defenders: readonly ChallengeDefender[],
  winner: "attacker" | "defender",
  nowMs: number,
  onError: () => void,
): Promise<void> {
  const attackerAmount = winner === "attacker" ? BOND_AWARDS.battleWin : BOND_AWARDS.battleLoss;
  await awardBondSafely(
    repository,
    {
      userId: attackerId,
      now: nowMs,
      source: winner === "attacker" ? "battleWin" : "battleLoss",
      amount: attackerAmount,
      targets: attackerCreatureIds,
    },
    onError,
  );
  const defenderAmount = winner === "defender" ? BOND_AWARDS.battleWin : BOND_AWARDS.battleLoss;
  const byOwner = new Map<string, string[]>();
  for (const defender of defenders) {
    if (!defender.playerId) {
      continue;
    }
    const list = byOwner.get(defender.playerId) ?? [];
    list.push(defender.creatureId);
    byOwner.set(defender.playerId, list);
  }
  for (const [ownerId, creatureIds] of byOwner) {
    await awardBondSafely(
      repository,
      {
        userId: ownerId,
        now: nowMs,
        source: winner === "defender" ? "battleWin" : "battleLoss",
        amount: defenderAmount,
        targets: creatureIds,
      },
      onError,
    );
  }
}

export async function awardHeldDefenders(
  repository: Pick<GameRepository, "awardProgress" | "grantShells">,
  defenders: readonly ChallengeDefender[],
  nowMs: number,
  onError: () => void,
): Promise<void> {
  const byOwner = new Map<string, string[]>();
  for (const defender of defenders) {
    if (!defender.playerId) {
      continue;
    }
    const list = byOwner.get(defender.playerId) ?? [];
    list.push(defender.creatureId);
    byOwner.set(defender.playerId, list);
  }
  for (const [ownerId, creatureIds] of byOwner) {
    await awardSafely(
      repository,
      ownerId,
      creatureIds.map((creatureId) => progressAward({ creatureId }, "denHeld")),
      onError,
    );
    try {
      await repository.grantShells(ownerId, DEN_HELD_AWARD.shells, nowMs);
    } catch {
      onError();
    }
  }
}

export const CHALLENGE_RULES: ChallengeRules = {
  maxAttackers: CHALLENGE.maxAttackers,
  cooldownMs: CHALLENGE.denCooldownMs,
  minIntervalMs: CHALLENGE.minIntervalMs,
};

/**
 * Rebuilds the replay log from a stored battle (seed + combatant snapshot).
 * v1 stays frozen: every stored version-1 battle replays exactly as it did.
 * Version-2 battles replay with the v2 engine from their stored input snapshot
 * (ADR-0118); any other version is refused rather than mis-replayed.
 */
export function battleLogFor(battle: BattleRecord): BattleLog | BattleLogV2 {
  const version = battle.version ?? 1;
  if (version === 1) {
    const stored = battle.input as StoredBattleInput;
    const input: BattleInput = {
      denBiome: stored.denBiome,
      attackers: stored.attackers,
      defenders: stored.defenders,
      seed: battle.seed,
    };
    return toBattleLog(input, simulateBattle(input));
  }
  if (version === 2) {
    return battleLogV2For(battle.seed, battle.input as StoredBattleInputV2);
  }
  throw new Error(`battleLogFor: battle version ${String(version)} is unknown`);
}

// ------------------------------------------------------- engine v2 (B4)

function accountAgeMs(nowMs: number, createdAt: string | undefined): number {
  if (!createdAt) {
    return Number.POSITIVE_INFINITY;
  }
  const created = Date.parse(createdAt);
  return Number.isFinite(created) ? Math.max(0, nowMs - created) : Number.POSITIVE_INFINITY;
}

/**
 * A stored creature as a challenge attacker (ADR-0118, ADR-0195): the one
 * place that maps a creature row to the combatant input, so a heart strike and
 * a den challenge both hand the battle the same genome, taught moves and
 * loadout. A path that forgets one of them silently strips scroll and part
 * techniques from the loadout.
 */
export function challengeAttackerOf(creature: CreatureRecord): ChallengeAttacker {
  return {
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
    genome: creature.genome ?? null,
    knownTechniques: creature.knownTechniques ?? [],
    ...(creature.loadout ? { loadout: creature.loadout } : {}),
    ...(creature.heldItem !== undefined ? { heldItem: creature.heldItem } : {}),
    ...(creature.orders ? { orders: creature.orders } : {}),
  };
}

/**
 * Builds one v2 combatant from a prepared challenge row (ADR-0118): D2 stats
 * at the den-challenge effective level (soft sync + newcomer floor), effective
 * loadout, held item and effective orders. Traits, quirks and bond are not
 * stored yet (B5/B6), so they are absent/zero.
 */
export function buildChallengeV2Combatant(
  c: ChallengeAttacker,
  options: { nowMs: number; ownerCreatedAt?: string | undefined; postStrength?: number },
): CombatantV2 {
  const progress = readProgress(c.progress ?? {});
  const speciesId = c.speciesId;
  const types = baseTypes(speciesId) ?? (["mire"] as const);
  const level = denChallengeLevel(
    progress.level,
    accountAgeMs(options.nowMs, options.ownerCreatedAt),
  );
  const stats = computeStats({
    speciesId,
    genes: progress.genes,
    temperament: progress.temperament,
    tp: progress.tp,
    level,
    size: progress.size,
  });
  if (!stats) {
    throw new Error(`battle v2: unknown species ${speciesId}`);
  }
  const loadout = loadoutFor(
    {
      speciesId,
      level: progress.level,
      genome: c.genome ?? null,
      taught: c.knownTechniques ?? [],
    },
    c.loadout ?? null,
  );
  const orders = effectiveOrders(c.orders, loadout, {
    maxRules: maxOrderSlots({ level: progress.level, bond: c.bond ?? 0 }),
  });
  const combatant: CombatantV2 = {
    id: c.creatureId,
    speciesId,
    types: [...types],
    level,
    stats,
    techniques: loadout,
    orders,
  };
  if (c.heldItem && isItemId(c.heldItem)) {
    combatant.item = c.heldItem;
  }
  if (typeof c.bond === "number") {
    combatant.bond = Math.min(100, Math.max(0, Math.floor(c.bond)));
  }
  if (isTraitId(c.trait)) {
    combatant.trait = c.trait;
  }
  if (options.postStrength !== undefined) {
    combatant.postStrength = options.postStrength;
  }
  return combatant;
}

function sideFor(
  creatures: CombatantV2[],
  active: string[],
  reserve: string[],
  defending: boolean,
  home: boolean,
): SideInputV2 {
  const side: SideInputV2 = { creatures, active, defending };
  if (reserve.length > 0) {
    side.reserve = reserve;
  }
  if (home) {
    side.home = true;
  }
  return side;
}

export interface ChallengeV2Setup {
  attackers: readonly ChallengeAttacker[];
  defenders: readonly ChallengeDefender[];
  accountCreatedAt?: string | undefined;
  nowMs: number;
  seed: string;
  field: BattleFieldV2;
  /** Optional attacker active pair from POST /challenge. */
  active?: readonly string[] | null | undefined;
  /** Home advantage in the den's biome (ADR-0160): only one side can hold it. */
  home?: { attacker: boolean; defender: boolean } | undefined;
}

/** Builds the v2 doubles battle input for a prepared challenge (ADR-0118). */
export function buildChallengeV2Input(setup: ChallengeV2Setup): BattleInputV2 {
  const attackerIds = setup.attackers.map((a) => a.creatureId);
  const attackerFormation = resolveFormation(attackerIds, setup.active ?? undefined);
  if (!attackerFormation) {
    throw new RangeError("battle v2: invalid attacker formation");
  }
  const defenderIds = setup.defenders.map((d) => d.creatureId);
  const defenderFormation =
    defenderIds.length > 0
      ? (resolveFormation(defenderIds) ?? { active: [], reserve: [] })
      : { active: [], reserve: [] };
  const attackerCombatants = setup.attackers.map((a) =>
    buildChallengeV2Combatant(a, {
      nowMs: setup.nowMs,
      ownerCreatedAt: setup.accountCreatedAt,
    }),
  );
  const defenderCombatants = setup.defenders.map((d) =>
    buildChallengeV2Combatant(d, {
      nowMs: setup.nowMs,
      ownerCreatedAt: d.ownerCreatedAt ?? setup.accountCreatedAt,
      postStrength: postStrengthAt(Date.parse(d.postedAt), setup.nowMs),
    }),
  );
  return {
    version: 2,
    dataVersion: BATTLE_CONTENT_VERSION,
    mode: "den",
    seed: setup.seed,
    field: setup.field,
    sides: [
      sideFor(
        attackerCombatants,
        attackerFormation.active,
        attackerFormation.reserve,
        false,
        setup.home?.attacker === true,
      ),
      sideFor(
        defenderCombatants,
        defenderFormation.active,
        defenderFormation.reserve,
        true,
        setup.home?.defender === true,
      ),
    ],
  };
}

/** The den's v2 battle field: ambient weather from the pulse, den biome as homeground. */
export async function denBattleField(
  repository: GameRepository,
  pulses: PulseSource | undefined,
  biome: BattleFieldV2["biome"],
  nowMs: number,
): Promise<BattleFieldV2> {
  if (pulses) {
    try {
      const pulse = await pulses.current(repository, nowMs);
      if (pulse) {
        return battleFieldFromWorld(pulse, biome, nowMs);
      }
    } catch {
      // A missing pulse never blocks a challenge: fall back to a clear day.
    }
  }
  return { biome, weather: "clear", phase: phaseAt(biome, nowMs).phase, homeground: biome };
}

function battleBody(
  battle: BattleRecord,
  extra: {
    den: DenRecord | null;
    energy: number | null;
    energyUpdatedAt: string | null;
    stayedHome?: string[];
  },
) {
  const log = battleLogFor(battle);
  const createdAt = Date.parse(battle.createdAt);
  return {
    battleId: battle.id,
    denKey: battle.denDomain,
    biome: extra.den?.biome ?? null,
    winner: battle.winner,
    flipped: battle.flipped,
    attackerTribe: battle.attackerTribe,
    defenderTribe: battle.defenderTribe,
    ownerTribe:
      extra.den?.ownerTribe ?? (battle.flipped ? battle.attackerTribe : battle.defenderTribe),
    strength: extra.den?.strength ?? null,
    flipCount: extra.den?.flipCount ?? null,
    knockedOut: battle.knockedOut,
    /** The creature excused from a first loss (ADR-0142); empty otherwise. */
    stayedHome: extra.stayedHome ?? [],
    koUntil:
      battle.knockedOut.length > 0 ? new Date(createdAt + KO_RECOVERY_MS).toISOString() : null,
    cooldownUntil: battle.flipped
      ? new Date(createdAt + CHALLENGE.denCooldownMs).toISOString()
      : null,
    log,
    summary: "combatants" in log ? battleSummaryV2(log).lines : null,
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
    // Same den targets as scout/guard (ADR-0043): `site`, or a curated `denKey`.
    const target = await ctx.denTargets.resolve(c.env, repository, body);
    if (!target.ok) {
      return denTargetError(c, target);
    }
    const { key: domain, biome } = target.den;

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

      const seed = (ctx.battleSeed ?? randomBattleSeed)();
      const useV2 = battleV2Enabled(c.env as { BATTLE_RULES?: string });
      let winner: BattleRecord["winner"];
      let knockedOut: string[];
      let storedInput: StoredBattleInput | StoredBattleInputV2;
      if (useV2) {
        const field = await denBattleField(repository, ctx.pulses, prepared.den.biome, nowMs);
        // Home advantage in a biome a side's tribe controls (ADR-0160).
        let home = { attacker: false, defender: false };
        if (ctx.control) {
          const control = await ctx.control.current(repository, nowMs);
          const profile = await repository.getProfile(userId);
          home = {
            attacker: hasHomeAdvantage(control, profile?.tribeId ?? null, prepared.den.biome),
            defender: hasHomeAdvantage(control, ownerTribe, prepared.den.biome),
          };
        }
        const input = buildChallengeV2Input({
          attackers: prepared.attackers,
          defenders: prepared.defenders,
          accountCreatedAt: prepared.accountCreatedAt,
          nowMs,
          seed,
          field,
          active,
          home,
        });
        const result = simulateBattleV2(input);
        winner = result.winner;
        knockedOut = result.knockedOut;
        storedInput = toStoredBattleInputV2(input);
      } else {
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
        const input: BattleInput = { denBiome: biome, attackers, defenders, seed };
        const result = simulateBattle(input);
        winner = result.winner;
        knockedOut = result.knockedOut;
        storedInput = { ...toStoredBattleInput(input), bridge: STATS_BRIDGE.version };
      }

      const applied = await repository.applyChallenge({
        ...base,
        expectedOwner: ownerTribe,
        expectedGuards: prepared.defenders.map((d) => ({
          creatureId: d.creatureId,
          postedAt: d.postedAt,
        })),
        winner,
        knockedOut,
        seed,
        input: storedInput,
        cost: ACTION_COSTS.challenge,
        koUntil: koUntilFrom(nowMs),
      });
      if (applied.outcome === "stale") {
        continue;
      }
      if (applied.outcome === "resolved") {
        await noteRenown(
          repository,
          userId,
          nowMs,
          applied.battle.winner === "attacker" ? "challengeWin" : "challengeLoss",
          ctx.control,
        );
        // Best effort: a failed award never undoes or fails the battle.
        await awardSafely(
          repository,
          userId,
          battleAwards(prepared.attackers, prepared.defenders, winner),
          () => ctx.logger.error("award_progress_failed", { requestId: c.get("requestId") }),
        );
        if (winner === "attacker" && applied.battle.flipped) {
          const biome = applied.den?.biome ?? prepared.den.biome;
          try {
            await repository.chronicleAdd({
              kind: "den_flip",
              text: `${TRIBES[applied.battle.attackerTribe].name} took a ${BIOMES[biome].name} den from ${TRIBES[applied.battle.defenderTribe].name}.`,
              biome,
              tribe: applied.battle.attackerTribe,
              now: nowMs,
            });
          } catch {
            // Best effort: a missing Chronicle line never fails the battle.
          }
        }
        if (winner === "defender") {
          await awardHeldDefenders(repository, prepared.defenders, nowMs, () =>
            ctx.logger.error("award_held_failed", { requestId: c.get("requestId") }),
          );
        }
        // Fighting side by side builds bond (ADR-0175): every creature that took
        // part on both sides earns some, more for the side that won; best effort.
        await awardBattleBond(
          repository,
          userId,
          prepared.attackers.map((a) => a.creatureId),
          prepared.defenders,
          winner,
          nowMs,
          () => ctx.logger.error("award_bond_failed", { requestId: c.get("requestId") }),
        );
        return c.json({
          ...battleBody(applied.battle, {
            den: applied.den,
            energy: applied.energy,
            energyUpdatedAt: applied.energyUpdatedAt,
            stayedHome: applied.stayedHome ?? [],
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
