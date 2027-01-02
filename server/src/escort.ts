import { ESCORT, escortUnits, isEscortLegId, levelForXp } from "@wildweb/shared";
import type { Context, Hono, MiddlewareHandler } from "hono";
import type { AppEnv } from "./app";
import { errorResponse } from "./errors";
import type { GameRepository } from "./repository";

// Caravan escorts (Living villages trade S4, ADR-0582). POST /escort posts a
// healthy, non-guarding creature to a trade leg for 4 hours. Postgres
// (post_escort / settle_escorts, migration 0142) owns every stored check
// under row locks; the Worker validates shape, passes the shared numbers and
// rate-limits. Pay happens on the hourly settle step, never on a claim.
//
// Bound: the trade graph/tick (S1-S2) is not on main yet, so leg ids are
// range-checked only, escort strength does not yet feed leg safety, cargo
// payout waits for the leg's destination family, and the beset KO risk waits
// for S5. XP and guard Renown settle today.

export interface PostEscortInput {
  userId: string;
  creatureId: string;
  legId: number;
  now: number;
  postMs: number;
  minAccountAgeMs: number;
}

export type PostEscortResult =
  | {
      outcome: "posted";
      creatureId: string;
      legId: number;
      escortUntil: string;
      /** Creature XP at post time, so the Worker can report strength units. */
      xp: number;
    }
  | {
      outcome:
        | "profile_missing"
        | "creature_not_found"
        | "creature_ko"
        | "creature_posted"
        | "escort_cap"
        | "account_too_young";
    };

export interface SettledEscort {
  userId: string;
  creatureId: string;
  legId: number;
  xp: number;
}

export interface EscortRepository {
  postEscort(input: PostEscortInput): Promise<PostEscortResult>;
  /** Ends every expired post exactly once and pays its XP. */
  settleEscorts(now: number): Promise<SettledEscort[]>;
}

export interface EscortRouteContext {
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

export function registerEscortRoutes(app: Hono<AppEnv>, ctx: EscortRouteContext): void {
  app.post("/escort", ctx.requireAuth, ctx.enforceRateLimit, async (c) => {
    const userId = c.get("userId") as string;
    const body = await readBody(c);
    const creatureId = body?.creatureId;
    if (typeof creatureId !== "string" || !UUID_RE.test(creatureId)) {
      return errorResponse(c, 400, "bad_request", "creatureId must be a creature id");
    }
    if (!isEscortLegId(body?.legId)) {
      return errorResponse(c, 400, "bad_request", "legId must be a trade leg id");
    }
    const repository = ctx.resolveRepository(c.env);
    if (!repository) {
      return errorResponse(c, 500, "internal_error", "Repository unavailable");
    }
    const result = await repository.postEscort({
      userId,
      creatureId,
      legId: body.legId,
      now: ctx.now(),
      postMs: ESCORT.postMs,
      minAccountAgeMs: ESCORT.minAccountAgeMs,
    });
    switch (result.outcome) {
      case "posted":
        return c.json({
          escort: {
            creatureId: result.creatureId,
            legId: result.legId,
            escortUntil: result.escortUntil,
            units: escortUnits(levelForXp(result.xp)),
          },
        });
      case "profile_missing":
        return errorResponse(c, 409, "profile_required", "Complete signup first");
      case "creature_not_found":
        return errorResponse(c, 404, "creature_not_found", "Creature not found");
      case "creature_ko":
        return errorResponse(c, 409, "creature_ko", "Creature is recovering from KO");
      case "creature_posted":
        return errorResponse(c, 409, "creature_posted", "Creature is already posted");
      case "escort_cap":
        return errorResponse(c, 409, "escort_cap", "Escort limit reached");
      case "account_too_young":
        return errorResponse(c, 409, "too_new", "Escorting opens after your first 3 days");
    }
  });
}
