import { ENCOUNTER, koStateAt } from "@wildweb/shared";
import type { Context, Hono, MiddlewareHandler } from "hono";
import type { AppEnv } from "./app";
import { genomeHasVariant, noteDexTierSafely } from "./dex";
import { errorResponse } from "./errors";
import type { GameRepository } from "./repository";
import { grantTraitSafely, hatchTraitFor } from "./traits";

// Egg hatching (ADR-0102). Eggs incubate for 24 h (hatch_at, migration 0018);
// Postgres owns readiness, ownership, the one-hatch rule and the roster cap
// under row locks. The Worker only passes the shared roster cap and
// rate-limits the request. Hatching costs no energy and never deletes the egg
// row (hatched_at is set).

export interface EggRouteContext {
  requireAuth: MiddlewareHandler<AppEnv>;
  enforceRateLimit: MiddlewareHandler<AppEnv>;
  resolveRepository: (env: AppEnv["Bindings"]) => GameRepository | null;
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

export function registerEggRoutes(app: Hono<AppEnv>, ctx: EggRouteContext): void {
  app.post("/eggs/hatch", ctx.requireAuth, ctx.enforceRateLimit, async (c) => {
    const userId = c.get("userId") as string;
    const body = await readBody(c);
    const eggId = body?.eggId;
    if (typeof eggId !== "string" || !UUID_RE.test(eggId)) {
      return errorResponse(c, 400, "bad_request", "eggId must be an egg id");
    }
    const repository = ctx.resolveRepository(c.env);
    if (!repository) {
      return errorResponse(c, 500, "internal_error", "Repository unavailable");
    }
    const nowMs = ctx.now();
    // The egg's own bred flag (a bred egg carries a genome or training).
    const eggs = await repository.listEggs(userId);
    const bred = eggs.find((egg) => egg.id === eggId.toLowerCase())?.bred === true;
    const result = await repository.hatchEgg({
      userId,
      eggId: eggId.toLowerCase(),
      now: nowMs,
      rosterCap: ENCOUNTER.rosterCap,
    });
    switch (result.outcome) {
      case "hatched": {
        await noteDexTierSafely(repository, {
          userId,
          speciesId: result.creature.speciesId,
          variant: genomeHasVariant(result.creature.genome),
          bred,
          now: nowMs,
        });
        // Every hatched creature brings a trait (ADR-0290); best effort.
        const trait =
          (await grantTraitSafely(
            repository,
            {
              userId,
              creatureId: result.creature.id,
              trait: hatchTraitFor(result.creature.speciesId, result.creature.id),
            },
            () => console.error(JSON.stringify({ level: "error", event: "grant_trait_failed" })),
          )) ?? null;
        return c.json({
          creature: {
            ...result.creature,
            ...(trait?.trait ? { trait: trait.trait } : {}),
            ...koStateAt(result.creature.status, result.creature.koUntil, nowMs),
          },
        });
      }
      case "profile_missing":
        return errorResponse(c, 409, "profile_required", "Complete signup first");
      case "egg_not_found":
        return errorResponse(c, 404, "egg_not_found", "Egg not found");
      case "already_hatched":
        return errorResponse(c, 409, "egg_hatched", "That egg has already hatched");
      case "not_ready":
        return errorResponse(c, 409, "egg_not_ready", "That egg is not ready to hatch yet");
      case "roster_full":
        return errorResponse(c, 409, "roster_full", "Your roster is full");
    }
  });
}
