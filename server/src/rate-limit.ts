export interface RateLimitDecision {
  allowed: boolean;
  retryAfterSeconds: number;
}

export interface RateLimiter {
  consume(accountId: string): Promise<RateLimitDecision>;
}

export interface RateLimitStore {
  get(key: string, type: "text"): Promise<string | null>;
  put(key: string, value: string, options?: { expirationTtl: number }): Promise<void>;
}

export const DEFAULT_RATE_LIMIT = 60;
export const DEFAULT_RATE_WINDOW_MS = 60_000;

export interface KvRateLimiterOptions {
  limit?: number;
  windowMs?: number;
  now?: () => number;
}

export function createKvRateLimiter(
  store: RateLimitStore,
  options: KvRateLimiterOptions = {},
): RateLimiter {
  const limit = options.limit ?? DEFAULT_RATE_LIMIT;
  const windowMs = options.windowMs ?? DEFAULT_RATE_WINDOW_MS;
  const now = options.now ?? Date.now;

  return {
    async consume(accountId) {
      const nowMs = now();
      const windowStart = Math.floor(nowMs / windowMs) * windowMs;
      const windowEnd = windowStart + windowMs;
      const key = `rate_limit:${accountId}:${windowStart}`;
      const current = Number.parseInt((await store.get(key, "text")) ?? "0", 10) || 0;
      if (current >= limit) {
        return {
          allowed: false,
          retryAfterSeconds: Math.max(1, Math.ceil((windowEnd - nowMs) / 1000)),
        };
      }
      const remainingSeconds = Math.max(1, Math.ceil((windowEnd - nowMs) / 1000));
      const expirationTtl = Math.max(60, remainingSeconds);
      await store.put(key, String(current + 1), { expirationTtl });
      return { allowed: true, retryAfterSeconds: 0 };
    },
  };
}
