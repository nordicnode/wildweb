import { diffPulses, PULSE_RETENTION_HOURS, worldHour } from "@wildweb/shared";
import type { Hono, MiddlewareHandler } from "hono";
import type { AppEnv } from "./app";
import { errorResponse } from "./errors";
import type { GameRepository } from "./repository";
import type { PulseSource } from "./world";

// What changed since (Backlog B-11, ADR-0188): the pulse diff the Log and the
// site card read. One pulse at a time, so a client asks for `since=<hour>` and
// gets plain-words changes (weather, abundance, herds, Blight, events).

export interface PulseDiffRouteContext {
  requireAuth: MiddlewareHandler<AppEnv>;
  enforceRateLimit: MiddlewareHandler<AppEnv>;
  resolveRepository: (env: AppEnv["Bindings"]) => GameRepository | null;
  pulses: PulseSource;
  now: () => number;
}

export function registerPulseDiffRoutes(app: Hono<AppEnv>, ctx: PulseDiffRouteContext): void {
  app.get("/pulse/diff", ctx.requireAuth, ctx.enforceRateLimit, async (c) => {
    const rawSince = c.req.query("since");
    if (rawSince === undefined || !/^\d{1,16}$/.test(rawSince)) {
      return errorResponse(c, 400, "bad_request", "since must be a pulse hour");
    }
    const repository = ctx.resolveRepository(c.env);
    if (!repository) {
      return errorResponse(c, 500, "internal_error", "Repository unavailable");
    }
    const nowMs = ctx.now();
    const hour = worldHour(nowMs);
    const since = Number(rawSince);
    if (since >= hour || hour - since >= PULSE_RETENTION_HOURS) {
      return errorResponse(c, 400, "bad_request", "since is out of the kept window");
    }
    const current = await ctx.pulses.current(repository as never, nowMs);
    const previous = await ctx.pulses.forHour(repository as never, since, nowMs);
    if (!current || !previous) {
      c.header("Cache-Control", "no-store");
      return errorResponse(c, 503, "world_unavailable", "That pulse is not available yet");
    }
    const changes = diffPulses(previous, current);
    return c.json({ since, hour: current.hour, changes }, 200, {
      "Cache-Control": "private, max-age=60",
    });
  });
}
