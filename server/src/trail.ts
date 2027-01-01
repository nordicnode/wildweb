import { parseTrailUpdate, type TrailRecord } from "@wildweb/shared";
import type { Context, Hono, MiddlewareHandler } from "hono";
import type { AppEnv } from "./app";
import { errorResponse } from "./errors";
import type { GameRepository } from "./repository";

// Tutorial progress on the account (onboarding v2 O4, ADR-0128).
//
// The panel keeps its trail progress on the device (O2, extension/src/trail.ts)
// and sends the account a small summary so it follows the player to another
// browser: which of the nine trails are finished (a 9-bit mask), which First
// Trail steps are done (5 bits), whether they pressed "Skip tutorial" and the
// "Show everything" setting. Bits only ever add and the skip time is set once
// (trail_save, migration 0061), so a stale device or a replay cannot undo
// anything. Nothing here is about browsing: no site, den key, domain or URL
// (ADR-0043). Gating is presentation only; the server still allows every
// action whatever this record says. The record also decides which quest
// systems a player in their first days gets (quests.ts, questUnlocks).

export type SaveTrailResult =
  { outcome: "saved"; trail: TrailRecord } | { outcome: "profile_missing" | "invalid" };

export interface SaveTrailInput {
  userId: string;
  done: number;
  steps: number;
  skipped: boolean;
  /** null leaves the setting as it is. */
  showEverything: boolean | null;
  now: number;
}

export interface TrailRepository {
  saveTrail(input: SaveTrailInput): Promise<SaveTrailResult>;
}

export interface TrailRouteContext {
  requireAuth: MiddlewareHandler<AppEnv>;
  enforceRateLimit: MiddlewareHandler<AppEnv>;
  resolveRepository: (env: AppEnv["Bindings"]) => GameRepository | null;
  now: () => number;
}

async function readBody(c: Context<AppEnv>): Promise<unknown> {
  try {
    return await c.req.json();
  } catch {
    return null;
  }
}

export function registerTrailRoutes(app: Hono<AppEnv>, ctx: TrailRouteContext): void {
  app.post("/me/trail", ctx.requireAuth, ctx.enforceRateLimit, async (c) => {
    const userId = c.get("userId") as string;
    const parsed = parseTrailUpdate(await readBody(c));
    if (!parsed.ok) {
      return errorResponse(c, 400, "bad_request", parsed.message);
    }
    const repository = ctx.resolveRepository(c.env);
    if (!repository) {
      return errorResponse(c, 500, "internal_error", "Repository unavailable");
    }
    const { update } = parsed;
    const result = await repository.saveTrail({
      userId,
      done: update.done ?? 0,
      steps: update.steps ?? 0,
      skipped: update.skipped === true,
      showEverything: update.showEverything ?? null,
      now: ctx.now(),
    });
    switch (result.outcome) {
      case "saved":
        c.header("Cache-Control", "no-store");
        return c.json({ trail: result.trail });
      case "profile_missing":
        return errorResponse(c, 409, "profile_required", "Complete signup first");
      case "invalid":
        return errorResponse(c, 400, "bad_request", "Invalid tutorial progress");
    }
  });
}
