import { RELEASE, releaseShells } from "@wildweb/shared";
import type { Context, Hono, MiddlewareHandler } from "hono";
import type { AppEnv } from "./app";
import { genomeHasVariant } from "./dex";
import { errorResponse } from "./errors";
import type { GameRepository } from "./repository";
import { type DenTargets, denTargetError } from "./wild-sites";
import type { PulseSource } from "./world";

// Release to the wild (ADR-0167): the non-destructive outlet for duplicates.
// The client names one duplicate creature and the site the player is on; the
// Worker resolves the biome itself (ADR-0043: the site is verified, keyed and
// dropped), computes the Shells and abundance gain, and Postgres enforces
// ownership, the duplicate and starter rules, the daily cap and the deletion.
// Nothing is automatic: a creature is only ever removed by this explicit call.

export interface ReleaseRouteContext {
  requireAuth: MiddlewareHandler<AppEnv>;
  enforceRateLimit: MiddlewareHandler<AppEnv>;
  resolveRepository: (env: AppEnv["Bindings"]) => GameRepository | null;
  denTargets: DenTargets;
  pulses: PulseSource;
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

export function registerReleaseRoutes(app: Hono<AppEnv>, ctx: ReleaseRouteContext): void {
  app.post("/creatures/release", ctx.requireAuth, ctx.enforceRateLimit, async (c) => {
    const userId = c.get("userId") as string;
    const body = await readBody(c);
    const creatureId = body?.creatureId;
    if (typeof creatureId !== "string" || !UUID_RE.test(creatureId)) {
      return errorResponse(c, 400, "bad_request", "creatureId must be a creature id");
    }
    const repository = ctx.resolveRepository(c.env);
    if (!repository) {
      return errorResponse(c, 500, "internal_error", "Repository unavailable");
    }
    const target = await ctx.denTargets.resolve(c.env, repository, body);
    if (!target.ok) {
      return denTargetError(c, target);
    }
    const biome = target.den.biome;
    const creature = await repository.getCreature(userId, creatureId.toLowerCase());
    if (!creature) {
      return errorResponse(c, 404, "creature_not_found", "Creature not found");
    }
    const nowMs = ctx.now();
    // Make sure the hour's pulse exists so the abundance raise has a pulse to land in.
    await ctx.pulses.current(repository, nowMs).catch(() => null);
    const shells = releaseShells(genomeHasVariant(creature.genome));
    const result = await repository.releaseCreature({
      userId,
      creatureId: creatureId.toLowerCase(),
      biome,
      now: nowMs,
      dailyCap: RELEASE.dailyCap,
      shells,
      gain: RELEASE.abundanceGain,
    });
    switch (result.outcome) {
      case "released":
        return c.json({
          outcome: "released",
          speciesId: result.speciesId,
          biome: result.biome,
          shellsAwarded: result.shellsAwarded,
          shells: result.shells,
          abundanceBefore: result.abundanceBefore,
          abundanceAfter: result.abundanceAfter,
        });
      case "release_cap": {
        const waitMs = Math.max(0, Date.parse(result.retryAt) - nowMs);
        c.header("Retry-After", String(Math.max(1, Math.ceil(waitMs / 1000))));
        return errorResponse(
          c,
          409,
          "release_cap",
          "You have released as many creatures as you can today",
        );
      }
      case "profile_missing":
        return errorResponse(c, 409, "profile_required", "Complete signup first");
      case "creature_not_found":
        return errorResponse(c, 404, "creature_not_found", "Creature not found");
      case "starter_protected":
        return errorResponse(c, 409, "starter_protected", "Your first partner stays with you");
      case "creature_posted":
        return errorResponse(c, 409, "creature_posted", "Recall it from its den first");
      case "last_of_species":
        return errorResponse(c, 409, "last_of_species", "Keep at least one of every species");
      case "invalid":
        return errorResponse(c, 400, "bad_request", "Invalid release request");
    }
  });
}
