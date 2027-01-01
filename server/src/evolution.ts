import {
  branchPreview,
  findEvolutionBranch,
  isBiomeId,
  isEvolutionKey,
  levelForXp,
  phaseAtHour,
  speciesBiome,
  weatherAt,
  worldHour,
  xpForLevel,
} from "@wildweb/shared";
import type { Context, Hono, MiddlewareHandler } from "hono";
import type { AppEnv } from "./app";
import { errorResponse } from "./errors";
import type { CreatureRecord, GameRepository } from "./repository";
import type { PulseSource } from "./world";

// Evolution on the Worker (creature depth D8 / B6, ADR-0176). The client sends
// the creature, the branch it picked and the biome it is standing in; the Worker
// re-derives the weather and the phase of that biome from the stored World
// Pulse (never from the request), checks every gate with the shared branch
// model and calls evolve_creature (migration 0139), which re-checks the level,
// the bond and the one-way stage under a row lock.

export interface EvolveCreatureInput {
  userId: string;
  creatureId: string;
  branch: string;
  minXp: number;
  minBond: number;
  signature: string;
  now: number;
}

export type EvolveCreatureResult =
  | { outcome: "evolved"; creature: CreatureRecord }
  | { outcome: "already_evolved"; branch: string | null; creature: CreatureRecord }
  | { outcome: "creature_not_found" | "too_early" | "bond_low" | "invalid_branch" };

export interface EvolutionRepository {
  evolveCreature(input: EvolveCreatureInput): Promise<EvolveCreatureResult>;
}

export interface EvolutionRouteContext {
  requireAuth: MiddlewareHandler<AppEnv>;
  enforceRateLimit: MiddlewareHandler<AppEnv>;
  resolveRepository: (env: AppEnv["Bindings"]) => GameRepository | null;
  pulses: PulseSource;
  now: () => number;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function readJson(c: Context<AppEnv>): Promise<Record<string, unknown> | null> {
  try {
    const body = await c.req.json();
    return typeof body === "object" && body !== null && !Array.isArray(body)
      ? (body as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

export function registerEvolutionRoutes(app: Hono<AppEnv>, ctx: EvolutionRouteContext): void {
  app.post("/evolve", ctx.requireAuth, ctx.enforceRateLimit, async (c) => {
    const userId = c.get("userId") as string;
    const body = await readJson(c);
    const creatureId = body?.creatureId;
    if (typeof creatureId !== "string" || !UUID_RE.test(creatureId)) {
      return errorResponse(c, 400, "bad_request", "creatureId must be a creature id");
    }
    const branch = body?.branch;
    if (!isEvolutionKey(branch)) {
      return errorResponse(
        c,
        400,
        "invalid_branch",
        "branch must name one of the creature's paths",
      );
    }
    const repository = ctx.resolveRepository(c.env);
    if (!repository) {
      return errorResponse(c, 500, "internal_error", "Repository unavailable");
    }
    const existing = await repository.getCreature(userId, creatureId.toLowerCase());
    if (!existing) {
      return errorResponse(c, 404, "creature_not_found", "Creature not found");
    }
    const branchDef = findEvolutionBranch(existing.speciesId, branch);
    if (!branchDef) {
      return errorResponse(c, 409, "invalid_branch", "That creature has no such path");
    }

    // Idempotent repeat: an evolved creature answers already_evolved even if
    // the weather/phase gate has since moved on (no second change, ever).
    if ((existing.stage ?? 0) >= 1) {
      if (existing.evolution === branchDef.key) {
        return c.json({ outcome: "already_evolved", creature: existing, branch: branchDef });
      }
      return errorResponse(
        c,
        409,
        "already_evolved",
        "This creature already evolved down another path",
      );
    }

    const nowMs = ctx.now();
    const pulse = await ctx.pulses.current(repository, nowMs);
    if (!pulse) {
      c.header("Cache-Control", "no-store");
      return errorResponse(c, 503, "world_unavailable", "The world pulse is not ready yet");
    }
    const rawBiome = body?.biome;
    const biome = isBiomeId(rawBiome) ? rawBiome : (speciesBiome(existing.speciesId) ?? "swamp");
    const hour = worldHour(nowMs);
    const preview = branchPreview(branchDef, {
      level: levelForXp(existing.xp ?? 0),
      bond: existing.bond ?? 0,
      heldItem: existing.heldItem ?? null,
      biome,
      weather: weatherAt(pulse, biome).id,
      phase: phaseAtHour(biome, hour),
    });
    if (!preview.available) {
      return errorResponse(c, 409, "evolution_unmet", preview.reason);
    }

    const result = await repository.evolveCreature({
      userId,
      creatureId: creatureId.toLowerCase(),
      branch: branchDef.key,
      minXp: xpForLevel(branchDef.minLevel),
      minBond: branchDef.minBond,
      signature: branchDef.signature,
      now: nowMs,
    });
    switch (result.outcome) {
      case "evolved":
        return c.json({
          outcome: "evolved",
          creature: result.creature,
          branch: branchDef,
        });
      case "already_evolved":
        if (result.branch === branchDef.key) {
          return c.json({
            outcome: "already_evolved",
            creature: result.creature,
            branch: branchDef,
          });
        }
        return errorResponse(
          c,
          409,
          "already_evolved",
          "This creature already evolved down another path",
        );
      case "creature_not_found":
        return errorResponse(c, 404, "creature_not_found", "Creature not found");
      case "too_early":
        return errorResponse(
          c,
          409,
          "evolution_unmet",
          `Still needs: reach level ${branchDef.minLevel}.`,
        );
      case "bond_low":
        return errorResponse(c, 409, "bond_low", `Still needs: bond ${branchDef.minBond}.`);
      default:
        return errorResponse(
          c,
          400,
          "invalid_branch",
          "branch must name one of the creature's paths",
        );
    }
  });
}
