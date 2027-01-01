import {
  breed,
  encodeGenes,
  founderGenome,
  inheritTraining,
  isCreatureGenome,
  isValidRequestId,
  koStateAt,
  readProgress,
  validateGenome,
} from "@wildweb/shared";
import type { Context, Hono, MiddlewareHandler } from "hono";
import type { AppEnv } from "./app";
import { noteDexTierSafely } from "./dex";
import { errorResponse } from "./errors";
import { noteQuest } from "./quests";
import type { Logger } from "./logging";
import type { CreatureRecord, GameRepository } from "./repository";

// Breeding (ADR-0103): POST /breed turns two of the caller's creatures into an
// egg. The Worker computes the child genome and training from the parents'
// stored genomes (founder genomes for old creatures) with the shared breed()
// and inheritTraining() and a server seed; Postgres enforces ownership, the
// 72 h parent cooldown, the 2-eggs-a-day cap and request idempotency under
// locks. Parents are never consumed or changed apart from bred_at.

export const BREED_RULES = { dailyCap: 2, cooldownHours: 72 } as const;

export interface BreedRouteContext {
  requireAuth: MiddlewareHandler<AppEnv>;
  enforceRateLimit: MiddlewareHandler<AppEnv>;
  resolveRepository: (env: AppEnv["Bindings"]) => GameRepository | null;
  resolveGameSeed: (env: AppEnv["Bindings"]) => string;
  now: () => number;
  logger: Logger;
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

/** The server seed for one breed attempt: same requestId, same child. */
export function breedSeed(gameSeed: string, userId: string, requestId: string): string {
  return `breed:v1:${gameSeed}:${userId}:${requestId}`;
}

/** The parent's stored genome, else its founder genome (ADR-0038). */
function parentGenome(creature: CreatureRecord) {
  return creature.genome && isCreatureGenome(creature.genome)
    ? creature.genome
    : founderGenome(creature.speciesId);
}

export function registerBreedRoutes(app: Hono<AppEnv>, ctx: BreedRouteContext): void {
  app.post("/breed", ctx.requireAuth, ctx.enforceRateLimit, async (c) => {
    const userId = c.get("userId") as string;
    const body = await readBody(c);
    const parentA = body?.parentA;
    const parentB = body?.parentB;
    const requestId = body?.requestId;
    if (
      typeof parentA !== "string" ||
      !UUID_RE.test(parentA) ||
      typeof parentB !== "string" ||
      !UUID_RE.test(parentB)
    ) {
      return errorResponse(c, 400, "bad_request", "parentA and parentB must be creature ids");
    }
    if (!isValidRequestId(requestId)) {
      return errorResponse(c, 400, "bad_request", "requestId must be 8-64 letters, digits, - or _");
    }
    if (parentA.toLowerCase() === parentB.toLowerCase()) {
      return errorResponse(c, 400, "same_parent", "Pick two different creatures");
    }
    const repository = ctx.resolveRepository(c.env);
    if (!repository) {
      return errorResponse(c, 500, "internal_error", "Repository unavailable");
    }
    const nowMs = ctx.now();
    const [a, b] = await Promise.all([
      repository.getCreature(userId, parentA.toLowerCase()),
      repository.getCreature(userId, parentB.toLowerCase()),
    ]);
    if (!a || !b) {
      return errorResponse(c, 404, "creature_not_found", "Creature not found");
    }
    for (const parent of [a, b]) {
      if (koStateAt(parent.status, parent.koUntil, nowMs).status === "ko") {
        return errorResponse(
          c,
          409,
          "creature_ko",
          "That creature is resting after a knockout and cannot breed yet",
        );
      }
    }
    const seed = breedSeed(ctx.resolveGameSeed(c.env), userId, requestId);
    const child = breed(parentGenome(a), parentGenome(b), seed).child;
    const problems = validateGenome(child);
    if (problems.length > 0) {
      ctx.logger.error("invalid_breed_genome", { problems: problems.join("; ") });
      return errorResponse(c, 500, "internal_error", "That egg could not be created");
    }
    const pa = readProgress(a);
    const pb = readProgress(b);
    const inherited = inheritTraining(
      { genes: pa.genes, temperament: pa.temperament },
      { genes: pb.genes, temperament: pb.temperament },
      seed,
    );
    const result = await repository.breedCreatures({
      userId,
      parentA: parentA.toLowerCase(),
      parentB: parentB.toLowerCase(),
      requestId,
      genome: child,
      training: { genes: encodeGenes(inherited.genes), temperament: inherited.temperament },
      now: nowMs,
      dailyCap: BREED_RULES.dailyCap,
      cooldownHours: BREED_RULES.cooldownHours,
    });
    switch (result.outcome) {
      case "bred":
      case "already_bred":
        if (result.outcome === "bred") {
          await noteDexTierSafely(repository, {
            userId,
            speciesId: result.egg.speciesId,
            bred: true,
            now: nowMs,
          });
          await noteQuest(repository, userId, nowMs, { kind: "breed" });
        }
        return c.json({
          egg: { ...result.egg, bred: true },
          replayed: result.outcome === "already_bred",
        });
      case "profile_missing":
        return errorResponse(c, 409, "profile_required", "Complete signup first");
      case "creature_not_found":
        return errorResponse(c, 404, "creature_not_found", "Creature not found");
      case "same_parent":
        return errorResponse(c, 400, "same_parent", "Pick two different creatures");
      case "parent_ko":
        return errorResponse(
          c,
          409,
          "creature_ko",
          "That creature is resting after a knockout and cannot breed yet",
        );
      case "parent_cooldown": {
        const waitMs = Math.max(0, Date.parse(result.retryAt) - nowMs);
        c.header("Retry-After", String(Math.max(1, Math.ceil(waitMs / 1000))));
        return errorResponse(
          c,
          409,
          "breed_cooldown",
          "Those creatures need rest before breeding again",
        );
      }
      case "daily_cap":
        return errorResponse(c, 409, "breed_cap", "You can breed 2 eggs a day");
      case "invalid":
        return errorResponse(c, 400, "bad_request", "Invalid breed request");
    }
  });
}
