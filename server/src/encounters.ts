import {
  BLIGHT,
  buildDex,
  catchSeed,
  claimableSlot,
  ENCOUNTER,
  encodeGenes,
  isCreatureSpeciesId,
  progressAward,
  rollCatch,
  rollCaughtStats,
  rollWorldSpawn,
  slotStartMs,
  validateGenome,
  wildGenomeSeed,
  wildTraining,
} from "@wildweb/shared";
import type { Context, Hono, MiddlewareHandler } from "hono";
import type { AppEnv } from "./app";
import { resolveDenKey } from "./domains";
import { errorResponse } from "./errors";
import type { GameRepository } from "./repository";
import type { PulseSource } from "./world";

// Wild encounters (M3-3, ADR-0030). The extension shows a spawn it computed on the
// device; a catch sends only the den key (and optionally the slot it saw). The
// Worker recomputes the spawn from the authenticated player id, the key, its own
// clock and the stored World Pulse of that hour (ADR-0034: the pulse seed and the
// biome's phase and weather), so a client cannot conjure a creature that did not
// spawn for it. The catch itself is rolled from GAME_SEED, which the client never has.

export interface EncounterRouteContext {
  requireAuth: MiddlewareHandler<AppEnv>;
  enforceRateLimit: MiddlewareHandler<AppEnv>;
  resolveRepository: (env: AppEnv["Bindings"]) => GameRepository | null;
  resolveGameSeed: (env: AppEnv["Bindings"]) => string;
  pulses: PulseSource;
  now: () => number;
}

/** Attempt rows only serve the one-attempt rule and today's cap (ADR-0030). */
export const ENCOUNTER_ATTEMPT_RETENTION_MS = 48 * 60 * 60 * 1000;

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

export function registerEncounterRoutes(app: Hono<AppEnv>, ctx: EncounterRouteContext): void {
  app.post("/encounter/catch", ctx.requireAuth, ctx.enforceRateLimit, async (c) => {
    const userId = c.get("userId") as string;
    const body = await readBody(c);
    const den = resolveDenKey(body?.denKey);
    if (!den) {
      return errorResponse(c, 400, "invalid_domain", "Unknown den key");
    }
    const requestedSlot = body?.slot;
    if (requestedSlot !== undefined && !Number.isSafeInteger(requestedSlot)) {
      return errorResponse(c, 400, "bad_request", "slot must be an integer");
    }

    const nowMs = ctx.now();
    const slot = claimableSlot(nowMs, requestedSlot as number | undefined);
    if (slot === null) {
      return errorResponse(c, 404, "no_spawn", "That encounter has moved on");
    }

    const repository = ctx.resolveRepository(c.env);
    if (!repository) {
      return errorResponse(c, 500, "internal_error", "Repository unavailable");
    }

    // Only pulses from the stored window count; without the slot's pulse nobody
    // (client included) can have computed its spawn.
    const pulse = await ctx.pulses.forHour(repository, slot, nowMs);
    if (!pulse) {
      return errorResponse(c, 404, "no_spawn", "The wilds are still stirring");
    }
    const spawn = rollWorldSpawn({ playerId: userId, denKey: den.key, biome: den.biome, pulse });
    if (!spawn) {
      return errorResponse(c, 404, "no_spawn", "No creature here right now");
    }
    // The genome is the Worker's own computation (ADR-0038), never the client's.
    // It is checked with the shared validator before it can be stored.
    const problems = validateGenome(spawn.genome);
    if (problems.length > 0 || spawn.genome.body !== spawn.speciesId) {
      console.error(
        JSON.stringify({
          level: "error",
          event: "invalid_wild_genome",
          problems: problems.join("; "),
        }),
      );
      return errorResponse(c, 500, "internal_error", "That creature could not be created");
    }

    const seed = catchSeed(ctx.resolveGameSeed(c.env), userId, den.key, slot);
    // Genes, temperament and level come from the same seed as the genome
    // (ADR-0040), so everyone who meets this animal meets the same one.
    const training = wildTraining(wildGenomeSeed(pulse.seed, den.key, spawn.slot), spawn.rarity);
    const result = await repository.attemptCatch({
      userId,
      denKey: den.key,
      slotStart: slotStartMs(slot),
      speciesId: spawn.speciesId,
      rarity: spawn.rarity,
      genome: spawn.genome,
      caught: rollCatch(seed, spawn.rarity, spawn.blighted ? BLIGHT.catchChanceFactor : 1),
      stats: rollCaughtStats(seed, spawn.speciesId),
      training: {
        genes: encodeGenes(training.genes),
        temperament: training.temperament,
        xp: training.xp,
      },
      cost: ENCOUNTER.catchCost,
      now: nowMs,
      dailyCap: ENCOUNTER.dailyAttemptCap,
      rosterCap: ENCOUNTER.rosterCap,
    });

    switch (result.outcome) {
      case "profile_missing":
        return errorResponse(c, 409, "profile_required", "Complete signup first");
      case "already_attempted":
        return errorResponse(c, 409, "already_attempted", "You already tried to catch this one");
      case "daily_cap":
        return errorResponse(c, 409, "catch_cap", "Daily catch attempts used up");
      case "roster_full":
        return errorResponse(c, 409, "roster_full", "Your roster is full");
      case "insufficient_energy":
        return errorResponse(c, 409, "insufficient_energy", "Not enough energy");
      default:
        // The partner earns XP for every attempt (ADR-0040); best effort.
        try {
          await repository.awardProgress(userId, [
            progressAward(
              { partner: true },
              result.outcome === "caught" ? "catchCaught" : "catchEscaped",
            ),
          ]);
        } catch {
          console.error(JSON.stringify({ level: "error", event: "award_progress_failed" }));
        }
        return c.json({
          outcome: result.outcome,
          speciesId: spawn.speciesId,
          rarity: spawn.rarity,
          genome: spawn.genome,
          blighted: spawn.blighted === true,
          slot,
          creature: result.creature,
          energy: result.energy,
          energyUpdatedAt: result.energyUpdatedAt,
        });
    }
  });

  app.get("/me/dex", ctx.requireAuth, ctx.enforceRateLimit, async (c) => {
    const userId = c.get("userId") as string;
    const repository = ctx.resolveRepository(c.env);
    if (!repository) {
      return errorResponse(c, 500, "internal_error", "Repository unavailable");
    }
    const rows = await repository.listDex(userId);
    // Founders and every base species (ADR-0038); ids this build does not know are ignored.
    const known = rows.filter((row) => isCreatureSpeciesId(row.speciesId));
    const byId = new Map(known.map((row) => [row.speciesId, row]));
    const entries = buildDex(
      known.filter((row) => row.timesSeen > 0).map((row) => row.speciesId),
      known.filter((row) => row.timesCaught > 0 || row.owned > 0).map((row) => row.speciesId),
    ).map((entry) => {
      const row = byId.get(entry.speciesId);
      return {
        ...entry,
        timesSeen: row?.timesSeen ?? 0,
        timesCaught: row?.timesCaught ?? 0,
        owned: row?.owned ?? 0,
      };
    });
    return c.json({
      species: entries,
      seen: entries.filter((entry) => entry.seen).length,
      caught: entries.filter((entry) => entry.caught).length,
      total: entries.length,
    });
  });
}
