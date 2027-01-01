import {
  isUnderdog,
  parseSeasonState,
  type RenownSource,
  renownFor,
  type SeasonState,
  seasonAt,
} from "@wildweb/shared";
import type { Hono } from "hono";
import type { AppEnv } from "./app";
import { errorResponse } from "./errors";
import type { GameRepository, SeasonRepository } from "./repository";
import type { ControlSource } from "./tribes";

// Seasons v1 on the Worker (ADR-0161): the public season feed, the daily tick
// (archive + land-rush reset, in Postgres) and the Renown hook every action
// calls. Renown is server-decided: the Worker takes the base award, multiplies
// it by x1.25 while the player's tribe is the underdog (x1.5 in the final 72
// hours) and Postgres applies the 60-a-day cap.

export const SEASON_MAX_AGE_SECONDS = 300;

export interface SeasonRouteContext {
  resolveRepository: (env: AppEnv["Bindings"]) => SeasonRepository | null;
  now: () => number;
}

export function registerSeasonRoutes(app: Hono<AppEnv>, ctx: SeasonRouteContext): void {
  // Public and unauthenticated: game state only, never player ids or domains.
  app.get("/season", async (c) => {
    const repository = ctx.resolveRepository(c.env);
    if (!repository) {
      return errorResponse(c, 500, "internal_error", "Repository unavailable");
    }
    const nowMs = ctx.now();
    let state: SeasonState;
    try {
      state = await repository.seasonState(nowMs);
    } catch {
      return errorResponse(c, 503, "season_unavailable", "The season is not ready yet");
    }
    c.header("Cache-Control", `public, max-age=${SEASON_MAX_AGE_SECONDS}`);
    return c.json(state);
  });
}

/** Parses the stored season answer, or null on bad data (tests and adapters). */
export function parseSeason(raw: unknown): SeasonState | null {
  return parseSeasonState(raw);
}

/**
 * Renown for one action (ADR-0161), best effort: never fails or undoes the
 * action. Returns the amount granted (0 when capped or unavailable).
 */
export async function noteRenown(
  repository: GameRepository,
  userId: string,
  nowMs: number,
  source: RenownSource,
  sourceState?: ControlSource,
): Promise<number> {
  try {
    const profile = await repository.getProfile(userId);
    let control = null;
    try {
      control = sourceState
        ? await sourceState.current(repository, nowMs)
        : await repository.biomeControl(nowMs);
    } catch {
      control = null;
    }
    const clock = seasonAt(nowMs);
    const amount = renownFor(source, {
      underdog: isUnderdog(control, profile?.tribeId ?? null),
      phase: clock.phase,
    });
    if (amount <= 0) {
      return 0;
    }
    return await repository.seasonAddRenown(userId, amount, nowMs);
  } catch {
    return 0;
  }
}
