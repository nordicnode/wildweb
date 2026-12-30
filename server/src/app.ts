import { GAME_VERSION } from "@wildweb/shared";
import { Hono } from "hono";
import { createSupabaseVerifier, type TokenVerifier } from "./auth";
import { configuredExtensionOrigin, type ServerEnv } from "./config";
import { errorResponse } from "./errors";
import { createJsonLogger, type Logger } from "./logging";
import { createKvRateLimiter, DEFAULT_RATE_LIMIT, type RateLimiter } from "./rate-limit";

export interface AppVariables {
  requestId: string;
  userId: string | undefined;
}

export type AppEnv = {
  Bindings: ServerEnv;
  Variables: AppVariables;
};

export interface AppDeps {
  tokenVerifier?: TokenVerifier;
  logger?: Logger;
  rateLimiter?: RateLimiter;
  now?: () => number;
  rateLimit?: number;
  extend?: (app: Hono<AppEnv>) => void;
}

export const ALLOWED_METHODS = "GET,POST,OPTIONS";
export const ALLOWED_HEADERS = "Authorization,Content-Type";

function bearerToken(header: string | undefined): string | null {
  if (!header) {
    return null;
  }
  const match = /^Bearer\s+(\S+)$/i.exec(header.trim());
  return match?.[1] ?? null;
}

export function createApp(deps: AppDeps = {}) {
  const app = new Hono<AppEnv>();
  const logger = deps.logger ?? createJsonLogger();
  const now = deps.now ?? Date.now;
  const verifierCache = new Map<string, TokenVerifier>();

  const resolveVerifier = (env: ServerEnv): TokenVerifier => {
    if (deps.tokenVerifier) {
      return deps.tokenVerifier;
    }
    const key = env.SUPABASE_JWT_SECRET
      ? `hs256:${env.SUPABASE_JWT_SECRET}`
      : `jwks:${env.SUPABASE_URL ?? "none"}`;
    let verifier = verifierCache.get(key);
    if (!verifier) {
      verifier = createSupabaseVerifier(env, now);
      verifierCache.set(key, verifier);
    }
    return verifier;
  };

  const resolveRateLimiter = (env: ServerEnv): RateLimiter | null => {
    if (deps.rateLimiter) {
      return deps.rateLimiter;
    }
    if (!env.RATE_LIMIT_KV) {
      return null;
    }
    return createKvRateLimiter(env.RATE_LIMIT_KV, {
      limit: deps.rateLimit ?? DEFAULT_RATE_LIMIT,
      now,
    });
  };

  app.use("*", async (c, next) => {
    const requestId = crypto.randomUUID();
    c.set("requestId", requestId);
    const startedAt = now();
    let failed = false;
    try {
      await next();
    } catch (error) {
      failed = true;
      throw error;
    } finally {
      c.header("X-Request-Id", requestId);
      const userId = c.get("userId");
      const fields: Record<string, string | number | boolean> = {
        requestId,
        method: c.req.method,
        status: failed ? 500 : c.res.status,
        durationMs: Math.max(0, now() - startedAt),
      };
      if (userId) {
        fields.userId = userId;
      }
      if (failed) {
        logger.error("request_failed", fields);
      } else {
        logger.info("request_completed", fields);
      }
    }
  });

  app.use("*", async (c, next) => {
    const origin = c.req.header("Origin");
    if (!origin) {
      await next();
      return;
    }
    c.header("Vary", "Origin");
    const allowedOrigin = configuredExtensionOrigin(c.env);
    if (allowedOrigin && origin === allowedOrigin) {
      c.header("Access-Control-Allow-Origin", origin);
      c.header("Access-Control-Allow-Methods", ALLOWED_METHODS);
      c.header("Access-Control-Allow-Headers", ALLOWED_HEADERS);
      if (c.req.method === "OPTIONS") {
        c.header("Access-Control-Max-Age", "600");
        return c.body(null, 204);
      }
      await next();
      return;
    }
    if (c.req.method === "OPTIONS") {
      return errorResponse(c, 403, "cors_forbidden", "Origin not allowed");
    }
    await next();
  });

  app.get("/health", (c) => c.json({ ok: true, version: GAME_VERSION }));

  app.get(
    "/me",
    async (c, next) => {
      const token = bearerToken(c.req.header("authorization"));
      if (!token) {
        return errorResponse(c, 401, "unauthorized", "Missing bearer token");
      }
      let userId: string | null = null;
      try {
        userId = await resolveVerifier(c.env)(token);
      } catch {
        userId = null;
      }
      if (!userId) {
        return errorResponse(c, 401, "unauthorized", "Invalid or expired token");
      }
      c.set("userId", userId);
      await next();
    },
    async (c, next) => {
      const userId = c.get("userId");
      const limiter = resolveRateLimiter(c.env);
      if (!userId) {
        return errorResponse(c, 401, "unauthorized", "Missing bearer token");
      }
      if (!limiter) {
        return errorResponse(c, 500, "internal_error", "Rate limiter unavailable");
      }
      const decision = await limiter.consume(userId);
      if (!decision.allowed) {
        c.header("Retry-After", String(decision.retryAfterSeconds));
        return errorResponse(c, 429, "rate_limited", "Too many requests");
      }
      await next();
    },
    (c) => c.json({ userId: c.get("userId") }),
  );

  deps.extend?.(app);

  app.notFound((c) => errorResponse(c, 404, "not_found", "Route not found"));

  app.onError((error, c) => {
    logger.error("unhandled_error", {
      requestId: c.get("requestId"),
      name: error instanceof Error ? error.name : "UnknownError",
    });
    return errorResponse(c, 500, "internal_error", "Internal server error");
  });

  return app;
}
