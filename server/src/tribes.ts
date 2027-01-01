import {
  type BiomeControlState,
  catchChanceFactor,
  EMPTY_CONTROL_STATE,
  parseBiomeControlState,
  TRIBE_CONTROL,
} from "@wildweb/shared";
import type { Hono } from "hono";
import type { AppEnv } from "./app";
import { errorResponse } from "./errors";
import type { TribeControlRepository } from "./repository";

// Weekly biome control (ADR-0160). The tally and standings live in Postgres
// (migration 0052); the Worker reads them through `biome_control_state`,
// caches the answer for a minute per isolate and serves it publicly (game
// data only: no player, no domain). Catches and den challenges use the same
// state to apply the +10% catch chance and home advantage.

export const TRIBE_CONTROL_CACHE_MS = 60_000;
export const TRIBE_CONTROL_MAX_AGE_SECONDS = 300;

export interface ControlSource {
  current(repository: TribeControlRepository, nowMs: number): Promise<BiomeControlState>;
}

export function createControlSource(ttlMs = TRIBE_CONTROL_CACHE_MS): ControlSource {
  let cached: { state: BiomeControlState; at: number } | null = null;
  return {
    async current(repository, nowMs) {
      if (cached && nowMs - cached.at >= 0 && nowMs - cached.at < ttlMs) {
        return cached.state;
      }
      let state: BiomeControlState = EMPTY_CONTROL_STATE;
      try {
        state = await repository.biomeControl(nowMs);
      } catch {
        state = EMPTY_CONTROL_STATE;
      }
      cached = { state, at: nowMs };
      return state;
    },
  };
}

export interface TribeRouteContext {
  resolveRepository: (env: AppEnv["Bindings"]) => TribeControlRepository | null;
  /** Injectable state source; defaults to a fresh uncached read per request. */
  control?: ControlSource;
  now: () => number;
}

export function registerTribeRoutes(app: Hono<AppEnv>, ctx: TribeRouteContext): void {
  // Public and unauthenticated: control is game state, nothing about a player.
  app.get("/tribes/control", async (c) => {
    const repository = ctx.resolveRepository(c.env);
    if (!repository) {
      return errorResponse(c, 500, "internal_error", "Repository unavailable");
    }
    const nowMs = ctx.now();
    const state = ctx.control
      ? await ctx.control.current(repository, nowMs)
      : await repository.biomeControl(nowMs);
    c.header("Cache-Control", `public, max-age=${TRIBE_CONTROL_MAX_AGE_SECONDS}`);
    return c.json(state);
  });
}

/** Parses the stored RPC answer, falling back to an empty state on bad data. */
export function parseControlState(raw: unknown): BiomeControlState {
  return parseBiomeControlState(raw) ?? EMPTY_CONTROL_STATE;
}

export { catchChanceFactor, TRIBE_CONTROL };
