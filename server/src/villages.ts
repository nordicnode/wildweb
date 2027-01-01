import { isWildDenKey, RENOWN_AWARDS, utcDay } from "@wildweb/shared";
import {
  requestFor,
  type VillageRequest,
  type VillageRequestKind,
} from "@wildweb/shared/village-requests";
import type { Context, Hono, MiddlewareHandler } from "hono";
import type { AppEnv } from "./app";
import { errorResponse } from "./errors";
import type { GameRepository } from "./repository";
import { noteRenown } from "./seasons";
import { attemptBucketKey, type DenTargets, denTargetError } from "./wild-sites";
import type { PulseSource } from "./world";

// Village requests and donations (living villages C9, ADR-0537/0538). The
// client names the site it is standing at (ADR-0043: verified, keyed and
// dropped here). The Worker derives the village and today's request from the
// pulse day seed and the den key alone, and sends Postgres only a 16-bit
// bucket of the peppered key for the daily caps. No domain, URL or rank is
// ever stored, returned or logged.

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface VillageClaimInput {
  userId: string;
  /** UTC day, YYYY-MM-DD. */
  day: string;
  /** 16-bit bucket of the peppered den key (ADR-0043), never the den key. */
  bucket16: string;
  kind: VillageRequestKind;
  shells: number;
  material: string | null;
  materialCount: number;
  bonusMaterial: string | null;
  speciesId: string | null;
  creatureId: string | null;
  now: number;
}

export type VillageClaimResult =
  | {
      outcome: "claimed";
      shells: number;
      rewardShells: number;
      villageHelps: number;
      claimsToday: number;
    }
  | {
      outcome: "already_helped" | "daily_limit" | "invalid" | "profile_missing";
    }
  | {
      outcome: "materials_missing";
      material: string;
      have: number;
      need: number;
    }
  | { outcome: "condition_not_met" };

export interface VillageDonateInput {
  userId: string;
  day: string;
  bucket16: string;
  shells: number;
  now: number;
  /** Chartered village key (a curated site key), null for a hashed wild den. */
  villageKey: string | null;
}

export type VillageDonateResult =
  | {
      outcome: "donated";
      spentShells: number;
      donatedToday: number;
      remaining: number;
      shells: number;
      /** True when the donation was added to the village's pending prosperity. */
      pendingCredited: boolean;
    }
  | { outcome: "daily_cap"; donatedToday: number; remaining: number }
  | { outcome: "insufficient_shells"; shells: number; remaining: number }
  | { outcome: "invalid" | "profile_missing" };

export interface VillageRepository {
  /** One paid request claim: caps, material spend and payout in one call. */
  villageClaim(input: VillageClaimInput): Promise<VillageClaimResult>;
  /** Donate Shells to a village, capped at 50 per player per UTC day. */
  villageDonate(input: VillageDonateInput): Promise<VillageDonateResult>;
}

export interface VillageRouteContext {
  requireAuth: MiddlewareHandler<AppEnv>;
  enforceRateLimit: MiddlewareHandler<AppEnv>;
  resolveRepository: (env: AppEnv["Bindings"]) => GameRepository | null;
  resolveGameSeed: (env: AppEnv["Bindings"]) => string;
  denTargets: DenTargets;
  pulses: PulseSource;
  now: () => number;
}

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

function requestBody(request: VillageRequest): Record<string, unknown> {
  const base = {
    id: request.id,
    kind: request.kind,
    line: request.line,
    shells: request.shells,
    renown: request.renown,
  };
  if (request.kind === "delivery") {
    return {
      ...base,
      material: request.material,
      materialCount: request.materialCount,
      bonusMaterial: request.bonusMaterial,
    };
  }
  return { ...base, speciesId: request.speciesId };
}

export function registerVillageRoutes(app: Hono<AppEnv>, ctx: VillageRouteContext): void {
  app.post("/village/claim", ctx.requireAuth, ctx.enforceRateLimit, async (c) => {
    const userId = c.get("userId") as string;
    const body = await readBody(c);
    const repository = ctx.resolveRepository(c.env);
    if (!repository) {
      return errorResponse(c, 500, "internal_error", "Repository unavailable");
    }
    const target = await ctx.denTargets.resolve(c.env, repository, body);
    if (!target.ok) {
      return denTargetError(c, target);
    }
    const den = target.den;
    const nowMs = ctx.now();
    const pulse = await ctx.pulses.current(repository, nowMs);
    if (!pulse) {
      return errorResponse(c, 503, "world_unavailable", "The world is not ready yet");
    }
    const request = requestFor(pulse.state.day.seed, den.key, den.biome);
    const requestId = body?.requestId;
    if (typeof requestId !== "string" || requestId !== request.id) {
      return errorResponse(c, 409, "request_changed", "This village has a different request today");
    }
    const rawCreature = body?.creatureId;
    const creatureId =
      request.kind === "show" && typeof rawCreature === "string" && UUID_RE.test(rawCreature)
        ? rawCreature
        : null;
    const bucket16 = await attemptBucketKey(ctx.resolveGameSeed(c.env), den.key, den.biome);
    const result = await repository.villageClaim({
      userId,
      day: utcDay(nowMs),
      bucket16,
      kind: request.kind,
      shells: request.shells,
      material: request.kind === "delivery" ? request.material : null,
      materialCount: request.kind === "delivery" ? request.materialCount : 0,
      bonusMaterial: request.kind === "delivery" ? request.bonusMaterial : null,
      speciesId: request.kind === "delivery" ? null : request.speciesId,
      creatureId,
      now: nowMs,
    });
    switch (result.outcome) {
      case "claimed": {
        await noteRenown(repository, userId, nowMs, "villageHelp");
        return c.json({
          outcome: "claimed",
          request: requestBody(request),
          reward: { shells: result.rewardShells, renown: RENOWN_AWARDS.villageHelp },
          shells: result.shells,
          villageHelps: result.villageHelps,
          claimsToday: result.claimsToday,
        });
      }
      case "already_helped":
        return errorResponse(c, 409, "already_helped", "This village already has your help today");
      case "daily_limit":
        return errorResponse(c, 409, "daily_limit", "You have helped five villages today");
      case "materials_missing":
        return errorResponse(
          c,
          409,
          "materials_missing",
          "You do not hold the materials this village asked for",
        );
      case "condition_not_met":
        return errorResponse(c, 409, "condition_not_met", "The village's request is not met yet");
      case "profile_missing":
        return errorResponse(c, 409, "profile_required", "Complete signup first");
      default:
        return errorResponse(c, 400, "bad_request", "That request cannot be claimed");
    }
  });

  app.post("/village/donate", ctx.requireAuth, ctx.enforceRateLimit, async (c) => {
    const userId = c.get("userId") as string;
    const body = await readBody(c);
    const repository = ctx.resolveRepository(c.env);
    if (!repository) {
      return errorResponse(c, 500, "internal_error", "Repository unavailable");
    }
    const shells = body?.shells;
    if (typeof shells !== "number" || !Number.isInteger(shells) || shells < 1 || shells > 50) {
      return errorResponse(c, 400, "bad_request", "shells must be a whole number from 1 to 50");
    }
    const target = await ctx.denTargets.resolve(c.env, repository, body);
    if (!target.ok) {
      return denTargetError(c, target);
    }
    const den = target.den;
    const nowMs = ctx.now();
    const bucket16 = await attemptBucketKey(ctx.resolveGameSeed(c.env), den.key, den.biome);
    const result = await repository.villageDonate({
      userId,
      day: utcDay(nowMs),
      bucket16,
      shells,
      now: nowMs,
      villageKey: isWildDenKey(den.key) ? null : den.key,
    });
    switch (result.outcome) {
      case "donated":
        return c.json({
          outcome: "donated",
          spentShells: result.spentShells,
          donatedToday: result.donatedToday,
          remaining: result.remaining,
          shells: result.shells,
          pendingCredited: result.pendingCredited,
        });
      case "daily_cap":
        return errorResponse(c, 409, "daily_limit", "You have already given 50 Shells today");
      case "insufficient_shells":
        return errorResponse(c, 409, "insufficient_shells", "Not enough Shells");
      case "profile_missing":
        return errorResponse(c, 409, "profile_required", "Complete signup first");
      default:
        return errorResponse(c, 400, "bad_request", "That donation cannot be made");
    }
  });
}
