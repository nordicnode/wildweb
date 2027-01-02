import {
  HOUR_MS,
  PULSE_RETENTION_HOURS,
  parseTradeState,
  TRADE_STATE_MAX_AGE_HOURS,
  tradeTopology,
  type WorldPulse,
  worldHour,
} from "@wildweb/shared";
import type { Hono } from "hono";
import type { AppEnv } from "./app";
import { type BustleRepository, safeWorldRegions } from "./bustle";
import { errorResponse } from "./errors";
import type { WorldRepository } from "./repository";

// The World Pulse on the Worker (L1, ADR-0034). The hourly cron writes each
// hour's pulse with `world_tick()`; `GET /world` serves the current one, public
// and cached (in this isolate's memory and by HTTP caches until the hour ends),
// so at most one database call per isolate per hour. If the cron is late, the
// first request of the hour writes the pulse itself (world_tick is idempotent).
// Catches re-derive spawns from the pulse of the claimed slot's hour.

export interface PulseSource {
  /** The pulse for the current UTC hour, writing it if the cron has not yet. */
  current(repository: WorldRepository, nowMs: number): Promise<WorldPulse | null>;
  /** The stored pulse for `hour` if it is in the kept window; the current hour may be written. */
  forHour(repository: WorldRepository, hour: number, nowMs: number): Promise<WorldPulse | null>;
}

/** A per-isolate cache of recent pulses (a pulse never changes once written). */
export function createPulseSource(maxEntries = 4): PulseSource {
  const cache = new Map<number, WorldPulse>();

  const remember = (pulse: WorldPulse): void => {
    cache.set(pulse.hour, pulse);
    while (cache.size > maxEntries) {
      const oldest = Math.min(...cache.keys());
      cache.delete(oldest);
    }
  };

  const current: PulseSource["current"] = async (repository, nowMs) => {
    const hour = worldHour(nowMs);
    const cached = cache.get(hour);
    if (cached) {
      return cached;
    }
    const pulse = await repository.worldTick(nowMs);
    if (!pulse || pulse.hour !== hour) {
      return null;
    }
    remember(pulse);
    return pulse;
  };

  return {
    current,
    async forHour(repository, hour, nowMs) {
      const now = worldHour(nowMs);
      if (hour === now) {
        return current(repository, nowMs);
      }
      if (hour > now || now - hour >= PULSE_RETENTION_HOURS) {
        return null;
      }
      const cached = cache.get(hour);
      if (cached) {
        return cached;
      }
      const pulse = await repository.getPulse(hour);
      if (!pulse || pulse.hour !== hour) {
        return null;
      }
      remember(pulse);
      return pulse;
    },
  };
}

/** Seconds until the next UTC hour, at least 1: how long a client may cache the pulse. */
export function pulseMaxAgeSeconds(nowMs: number): number {
  const next = (worldHour(nowMs) + 1) * HOUR_MS;
  return Math.max(1, Math.ceil((next - nowMs) / 1000));
}

export interface WorldTrade {
  hour: number;
  /** Safety, supply and prosperity bytes, in the tick's order. */
  safety: number[];
  supply: number[];
  prosper: number[];
}

export interface WorldRouteContext {
  resolveRepository: (
    env: AppEnv["Bindings"],
  ) => (WorldRepository & Pick<BustleRepository, "bustleRegions">) | null;
  pulses: PulseSource;
  now: () => number;
}

export function registerWorldRoutes(app: Hono<AppEnv>, ctx: WorldRouteContext): void {
  // Public and unauthenticated: the request carries nothing about the player.
  app.get("/world", async (c) => {
    const repository = ctx.resolveRepository(c.env);
    if (!repository) {
      return errorResponse(c, 500, "internal_error", "Repository unavailable");
    }
    const nowMs = ctx.now();
    const pulse = await ctx.pulses.current(repository, nowMs);
    if (!pulse) {
      c.header("Cache-Control", "no-store");
      return errorResponse(c, 503, "world_unavailable", "The world pulse is not ready yet");
    }
    const regions = await safeWorldRegions(repository);
    const trade = await safeWorldTrade(repository, pulse.hour);
    c.header("Cache-Control", `public, max-age=${pulseMaxAgeSeconds(nowMs)}`);
    return c.json({
      now: nowMs,
      pulse,
      nextPulseAt: (pulse.hour + 1) * HOUR_MS,
      regions,
      trade,
    });
  });
}

/** The trade state for the hour, up to 3 h old (ADR-0525); null when stale. */
async function safeWorldTrade(
  repository: WorldRepository,
  hour: number,
): Promise<WorldTrade | null> {
  if (typeof repository.tradeStateLatest !== "function") {
    return null;
  }
  try {
    const row = await repository.tradeStateLatest(hour - TRADE_STATE_MAX_AGE_HOURS);
    if (!row || row.hour > hour || row.hour < hour - TRADE_STATE_MAX_AGE_HOURS) {
      return null;
    }
    const state = parseTradeState(row.state, tradeTopology());
    if (!state) {
      return null;
    }
    return { hour: row.hour, ...state };
  } catch {
    return null;
  }
}
