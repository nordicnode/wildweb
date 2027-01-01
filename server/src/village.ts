import { parseVillageFavour, type VillageFavour } from "@wildweb/shared";
import type { Context, Hono, MiddlewareHandler } from "hono";
import type { AppEnv } from "./app";
import { errorResponse } from "./errors";
import type { GameRepository } from "./repository";
import { type DenTargets, denTargetError } from "./wild-sites";

// Living villages C12: tribe favour per village (ADR-0546, migration 0137;
// docs/design/living-villages.md decision 11, reasons.md §4.6).
//
// `POST /village/favour` is a read intent for the den card: it names the site
// the player is on the same way every den action does (`site`, or a curated
// `denKey`), verified under ADR-0043 and dropped, and answers the village's
// public favour this week — the favoured tribe and its points, or nobody, plus
// the village's total. Favour itself is credited by the actions that already
// touch the den row (Scout +1, Cleanse +2, a paid request +3), never here. A
// POST keeps the site out of the URL.

export interface VillageFavourRouteContext {
  requireAuth: MiddlewareHandler<AppEnv>;
  enforceRateLimit: MiddlewareHandler<AppEnv>;
  resolveRepository: (env: AppEnv["Bindings"]) => GameRepository | null;
  denTargets: DenTargets;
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

export function registerVillageFavourRoutes(
  app: Hono<AppEnv>,
  ctx: VillageFavourRouteContext,
): void {
  app.post("/village/favour", ctx.requireAuth, ctx.enforceRateLimit, async (c) => {
    const repository = ctx.resolveRepository(c.env);
    if (!repository) {
      return errorResponse(c, 500, "internal_error", "Repository unavailable");
    }
    const body = await readBody(c);
    const target = await ctx.denTargets.resolve(c.env, repository, body);
    if (!target.ok) {
      return denTargetError(c, target);
    }
    const nowMs = ctx.now();
    const favour: VillageFavour = await repository.villageFavour(target.den.key, nowMs);
    c.header("Cache-Control", "private, max-age=60");
    return c.json({ favour: parseVillageFavour(favour) ?? favour });
  });
}
