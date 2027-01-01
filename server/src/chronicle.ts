import type { Hono, MiddlewareHandler } from "hono";
import type { AppEnv } from "./app";
import { errorResponse } from "./errors";
import type { GameRepository } from "./repository";

// The Chronicle (ADR-0185): the append-only record of great moments. One page
// at a time (20 by default, cursor = the oldest id seen) so the response stays
// small and cacheable. Rows are plain words; never a den key or domain.

export interface ChronicleRouteContext {
  requireAuth: MiddlewareHandler<AppEnv>;
  enforceRateLimit: MiddlewareHandler<AppEnv>;
  resolveRepository: (env: AppEnv["Bindings"]) => GameRepository | null;
}

export const CHRONICLE_PAGE_SIZE = 20;

export function registerChronicleRoutes(app: Hono<AppEnv>, ctx: ChronicleRouteContext): void {
  app.get("/chronicle", ctx.requireAuth, ctx.enforceRateLimit, async (c) => {
    const rawBefore = c.req.query("before");
    const rawLimit = c.req.query("limit");
    let before = 0;
    if (rawBefore !== undefined) {
      if (!/^\d{1,16}$/.test(rawBefore)) {
        return errorResponse(c, 400, "bad_request", "before must be a chronicle id");
      }
      before = Number(rawBefore);
    }
    let limit = CHRONICLE_PAGE_SIZE;
    if (rawLimit !== undefined) {
      if (!/^\d{1,3}$/.test(rawLimit)) {
        return errorResponse(c, 400, "bad_request", "limit must be a number (1-50)");
      }
      limit = Math.max(1, Math.min(50, Number(rawLimit)));
    }
    const repository = ctx.resolveRepository(c.env);
    if (!repository) {
      return errorResponse(c, 500, "internal_error", "Repository unavailable");
    }
    const entries = await repository.chroniclePage({ before, limit });
    const nextBefore = entries.length === limit ? (entries.at(-1)?.id ?? null) : null;
    return c.json({ entries, nextBefore }, 200, { "Cache-Control": "private, max-age=60" });
  });
}
