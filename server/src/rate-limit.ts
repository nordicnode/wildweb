import type { Logger } from "./logging";
import type { SupabaseRpc } from "./supabase-rpc";

export interface RateLimitDecision {
  allowed: boolean;
  retryAfterSeconds: number;
}

export interface RateLimiter {
  consume(accountId: string): Promise<RateLimitDecision>;
}

/** 60 actions per account per fixed 60-second window (ADR-0014, ADR-0025). */
export const DEFAULT_RATE_LIMIT = 60;
export const DEFAULT_RATE_WINDOW_MS = 60_000;
/** Actions per account per window this isolate may still allow while the
 * database counter is failing (ADR-0025). Small on purpose: enough to keep
 * play going through a blip, far below the normal limit. */
export const DEFAULT_FALLBACK_LIMIT = 10;
/** Give up on the database counter after this long and use the fallback. */
export const DEFAULT_RATE_LIMIT_TIMEOUT_MS = 1_500;
/** How long the hourly cron keeps finished windows before deleting them. */
export const RATE_LIMIT_RETENTION_MS = 60 * 60_000;

interface WindowInfo {
  windowStart: number;
  retryAfterSeconds: number;
}

function windowFor(nowMs: number, windowMs: number): WindowInfo {
  const windowStart = Math.floor(nowMs / windowMs) * windowMs;
  return {
    windowStart,
    retryAfterSeconds: Math.max(1, Math.ceil((windowStart + windowMs - nowMs) / 1000)),
  };
}

export interface MemoryRateLimiterOptions {
  limit?: number;
  windowMs?: number;
  now?: () => number;
}

/** Fixed-window limiter held in this isolate's memory. Used by tests and as
 * the bounded fallback when the database counter is unavailable. Counts are
 * per isolate, so it is never the primary limiter in production. */
export function createMemoryRateLimiter(options: MemoryRateLimiterOptions = {}): RateLimiter {
  const limit = options.limit ?? DEFAULT_RATE_LIMIT;
  const windowMs = options.windowMs ?? DEFAULT_RATE_WINDOW_MS;
  const now = options.now ?? Date.now;
  let currentWindow = Number.NaN;
  const counts = new Map<string, number>();

  return {
    async consume(accountId) {
      const { windowStart, retryAfterSeconds } = windowFor(now(), windowMs);
      if (windowStart !== currentWindow) {
        // Only the current window matters, so a rollover drops every count.
        currentWindow = windowStart;
        counts.clear();
      }
      const used = counts.get(accountId) ?? 0;
      if (used >= limit) {
        return { allowed: false, retryAfterSeconds };
      }
      counts.set(accountId, used + 1);
      return { allowed: true, retryAfterSeconds: 0 };
    },
  };
}

export interface SupabaseRateLimiterOptions {
  limit?: number;
  windowMs?: number;
  fallbackLimit?: number;
  timeoutMs?: number;
  now?: () => number;
  logger?: Logger;
}

/** Fixed-window limiter backed by the `rate_limit_hit` Postgres function
 * (supabase/migrations/0004_rate_limit.sql): one atomic upsert per action.
 * If the call fails or times out, the request is judged by a small
 * in-isolate budget instead, so a database blip neither blocks all play nor
 * lifts the limit. */
export function createSupabaseRateLimiter(
  rpc: SupabaseRpc,
  options: SupabaseRateLimiterOptions = {},
): RateLimiter {
  const limit = options.limit ?? DEFAULT_RATE_LIMIT;
  const windowMs = options.windowMs ?? DEFAULT_RATE_WINDOW_MS;
  const timeoutMs = options.timeoutMs ?? DEFAULT_RATE_LIMIT_TIMEOUT_MS;
  const now = options.now ?? Date.now;
  const logger = options.logger;
  const fallback = createMemoryRateLimiter({
    limit: Math.min(options.fallbackLimit ?? DEFAULT_FALLBACK_LIMIT, limit),
    windowMs,
    now,
  });

  return {
    async consume(accountId) {
      const { windowStart, retryAfterSeconds } = windowFor(now(), windowMs);
      let allowed: unknown;
      try {
        allowed = await rpc<unknown>(
          "rate_limit_hit",
          {
            p_key: `acct:${accountId}`,
            p_window_start: new Date(windowStart).toISOString(),
            p_limit: limit,
          },
          { timeoutMs },
        );
      } catch (error) {
        const decision = await fallback.consume(accountId);
        logger?.warn("rate_limit_fallback", {
          reason: error instanceof Error ? error.name : "UnknownError",
          allowed: decision.allowed,
        });
        return decision;
      }
      if (allowed === true) {
        return { allowed: true, retryAfterSeconds: 0 };
      }
      if (allowed === false) {
        return { allowed: false, retryAfterSeconds };
      }
      // An unexpected body is treated like an error: bounded fallback.
      const decision = await fallback.consume(accountId);
      logger?.warn("rate_limit_fallback", {
        reason: "unexpected_response",
        allowed: decision.allowed,
      });
      return decision;
    },
  };
}
