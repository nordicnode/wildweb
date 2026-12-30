import {
  GAME_VERSION,
  rollStarter,
  SMALLEST_TRIBE_BONUS,
  starterSeed,
  TRIBE_IDS,
  TRIBES,
  type TribeId,
} from "@wildweb/shared";
import { Hono, type MiddlewareHandler } from "hono";
import { createSupabaseVerifier, type TokenVerifier } from "./auth";
import { configuredExtensionOrigin, type ServerEnv } from "./config";
import { errorResponse } from "./errors";
import { createJsonLogger, type Logger } from "./logging";
import { createKvRateLimiter, DEFAULT_RATE_LIMIT, type RateLimiter } from "./rate-limit";
import type { GameRepository, TribeCounts } from "./repository";
import { createSupabaseRepository } from "./supabase-repository";
import { createTurnstileVerifier, type TurnstileVerifier } from "./turnstile";

export interface AppVariables {
  requestId: string;
  userId: string | undefined;
  displayName: string | null | undefined;
}

export type AppEnv = {
  Bindings: ServerEnv;
  Variables: AppVariables;
};

export interface AppDeps {
  tokenVerifier?: TokenVerifier;
  logger?: Logger;
  rateLimiter?: RateLimiter;
  repository?: GameRepository;
  turnstileVerifier?: TurnstileVerifier;
  gameSeed?: string;
  now?: () => number;
  rateLimit?: number;
  extend?: (app: Hono<AppEnv>) => void;
}

export const ALLOWED_METHODS = "GET,POST,OPTIONS";
export const ALLOWED_HEADERS = "Authorization,Content-Type";

const DEFAULT_DISPLAY_NAME = "Trainer";
const DEFAULT_GAME_SEED = "wildweb-dev-seed";

function bearerToken(header: string | undefined): string | null {
  if (!header) {
    return null;
  }
  const match = /^Bearer\s+(\S+)$/i.exec(header.trim());
  return match?.[1] ?? null;
}

async function readJsonObject(c: {
  req: { json: () => Promise<unknown> };
}): Promise<Record<string, unknown> | null> {
  try {
    const body = await c.req.json();
    if (typeof body !== "object" || body === null || Array.isArray(body)) {
      return null;
    }
    return body as Record<string, unknown>;
  } catch {
    return null;
  }
}

export function smallestTribe(counts: TribeCounts): TribeId {
  let best: TribeId = "mossborn";
  for (const id of TRIBE_IDS) {
    if (counts[id] < counts[best]) {
      best = id;
    }
  }
  return best;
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

  const resolveRepository = (env: ServerEnv): GameRepository | null => {
    if (deps.repository) {
      return deps.repository;
    }
    if (env.SUPABASE_URL && env.SUPABASE_SERVICE_ROLE_KEY) {
      return createSupabaseRepository(env);
    }
    return null;
  };

  const resolveTurnstile = (env: ServerEnv): TurnstileVerifier | null => {
    if (deps.turnstileVerifier) {
      return deps.turnstileVerifier;
    }
    if (env.TURNSTILE_SECRET_KEY) {
      return createTurnstileVerifier(env.TURNSTILE_SECRET_KEY);
    }
    return null;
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

  const requireAuth: MiddlewareHandler<AppEnv> = async (c, next) => {
    const token = bearerToken(c.req.header("authorization"));
    if (!token) {
      return errorResponse(c, 401, "unauthorized", "Missing bearer token");
    }
    let principal: Awaited<ReturnType<TokenVerifier>> = null;
    try {
      principal = await resolveVerifier(c.env)(token);
    } catch {
      principal = null;
    }
    if (!principal) {
      return errorResponse(c, 401, "unauthorized", "Invalid or expired token");
    }
    c.set("userId", principal.userId);
    c.set("displayName", principal.displayName);
    await next();
  };

  const enforceRateLimit: MiddlewareHandler<AppEnv> = async (c, next) => {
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
  };

  app.get("/health", (c) => c.json({ ok: true, version: GAME_VERSION }));

  app.get("/me", requireAuth, enforceRateLimit, async (c) => {
    const userId = c.get("userId") as string;
    const repository = resolveRepository(c.env);
    if (!repository) {
      return errorResponse(c, 500, "internal_error", "Repository unavailable");
    }
    const profile = await repository.getProfile(userId);
    const creatures = profile ? await repository.listCreatures(userId) : [];
    return c.json({ userId, profile, creatures });
  });

  app.post("/auth/complete-signup", requireAuth, enforceRateLimit, async (c) => {
    const userId = c.get("userId") as string;
    const body = await readJsonObject(c);
    const turnstileToken = body?.turnstileToken;
    if (typeof turnstileToken !== "string" || turnstileToken.trim().length === 0) {
      return errorResponse(c, 400, "turnstile_failed", "Turnstile token is required");
    }

    const turnstile = resolveTurnstile(c.env);
    if (!turnstile) {
      return errorResponse(c, 500, "internal_error", "Turnstile unavailable");
    }
    let verified = false;
    try {
      verified = await turnstile(turnstileToken);
    } catch {
      return errorResponse(c, 503, "turnstile_unavailable", "Turnstile verification unavailable");
    }
    if (!verified) {
      return errorResponse(c, 400, "turnstile_failed", "Turnstile verification failed");
    }

    const repository = resolveRepository(c.env);
    if (!repository) {
      return errorResponse(c, 500, "internal_error", "Repository unavailable");
    }
    const displayName = c.get("displayName") ?? DEFAULT_DISPLAY_NAME;
    const profile = await repository.createProfileIfMissing(userId, displayName);
    return c.json({ profile });
  });

  app.post("/me/tribe", requireAuth, enforceRateLimit, async (c) => {
    const userId = c.get("userId") as string;
    const body = await readJsonObject(c);
    const tribeId = body?.tribeId;
    if (typeof tribeId !== "string" || !Object.hasOwn(TRIBES, tribeId)) {
      return errorResponse(c, 400, "invalid_tribe", "Unknown tribe");
    }

    const repository = resolveRepository(c.env);
    if (!repository) {
      return errorResponse(c, 500, "internal_error", "Repository unavailable");
    }
    const result = await repository.pickTribe(userId, tribeId as TribeId);
    if (result.outcome === "profile_missing") {
      return errorResponse(c, 409, "profile_required", "Complete signup first");
    }
    if (result.outcome === "invalid_tribe") {
      return errorResponse(c, 400, "invalid_tribe", "Unknown tribe");
    }
    if (result.outcome === "already_picked") {
      return errorResponse(c, 409, "tribe_locked", "Tribe already picked");
    }

    const counts = await repository.getTribeCounts();
    return c.json({
      profile: result.profile,
      nudge: {
        smallestTribe: smallestTribe(counts),
        counts,
      },
    });
  });

  app.post("/me/hatch", requireAuth, enforceRateLimit, async (c) => {
    const userId = c.get("userId") as string;
    const repository = resolveRepository(c.env);
    if (!repository) {
      return errorResponse(c, 500, "internal_error", "Repository unavailable");
    }
    const profile = await repository.getProfile(userId);
    if (!profile) {
      return errorResponse(c, 409, "profile_required", "Complete signup first");
    }

    const gameSeed = deps.gameSeed ?? c.env.GAME_SEED ?? DEFAULT_GAME_SEED;
    const roll = rollStarter(starterSeed(gameSeed, userId));
    const care = profile.smallestTribeBonus ? SMALLEST_TRIBE_BONUS.starterCare : 0;
    const result = await repository.hatchStarter(userId, roll.speciesId, roll.stats, care);
    if (result.outcome === "profile_missing") {
      return errorResponse(c, 409, "profile_required", "Complete signup first");
    }
    if (result.outcome === "already_hatched") {
      return errorResponse(c, 409, "already_hatched", "Starter already hatched");
    }
    return c.json({ creature: result.creature }, 201);
  });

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
