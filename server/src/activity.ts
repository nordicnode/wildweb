import type { Hono, MiddlewareHandler } from "hono";
import type { AppEnv } from "./app";
import { errorResponse } from "./errors";
import type { GameRepository } from "./repository";

// The activity Log feed (ADR-0156): the player's own events plus world events
// (Heart broke, control changed, event starting), newest first. Rows hold
// only a kind, a tribe, a biome and small numbers - never a den key or domain.

export interface ActivityRouteContext {
  requireAuth: MiddlewareHandler<AppEnv>;
  enforceRateLimit: MiddlewareHandler<AppEnv>;
  resolveRepository: (env: AppEnv["Bindings"]) => GameRepository | null;
}

export function registerActivityRoutes(app: Hono<AppEnv>, ctx: ActivityRouteContext): void {
  app.get("/activity", ctx.requireAuth, ctx.enforceRateLimit, async (c) => {
    const userId = c.get("userId") as string;
    const rawLimit = c.req.query("limit");
    const rawSince = c.req.query("since");
    let limit = 30;
    if (rawLimit !== undefined) {
      if (!/^\d{1,3}$/.test(rawLimit)) {
        return errorResponse(c, 400, "bad_request", "limit must be a number (1-50)");
      }
      limit = Math.max(1, Math.min(50, Number(rawLimit)));
    }
    let sinceId = 0;
    if (rawSince !== undefined) {
      if (!/^\d{1,16}$/.test(rawSince)) {
        return errorResponse(c, 400, "bad_request", "since must be an event id");
      }
      sinceId = Number(rawSince);
    }
    const repository = ctx.resolveRepository(c.env);
    if (!repository) {
      return errorResponse(c, 500, "internal_error", "Repository unavailable");
    }
    const events = await repository.activityFeed(userId, { limit, sinceId });
    return c.json({ events });
  });
}
