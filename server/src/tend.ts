import { BLIGHT, koStateAt, TEND } from "@wildweb/shared";
import type { Context, Hono, MiddlewareHandler } from "hono";
import type { AppEnv } from "./app";
import { awardBondSafely } from "./bond";
import { noteClan } from "./clans";
import { errorResponse } from "./errors";
import { noteQuest } from "./quests";
import type { CreatureRecord, GameRepository } from "./repository";
import { noteRenown } from "./seasons";

// Tending KO'd creatures (ADR-0036, amendment to the KO rule of ADR-0031). Free,
// once an hour per creature, 30 minutes off per tend, at most 4 tends per KO.
// Postgres (tend_creature, migration 0010) owns every check under a row lock;
// the Worker only passes the TEND numbers and rate-limits the request.

export interface TendCreatureInput {
  userId: string;
  creatureId: string;
  now: number;
  cutMs: number;
  maxTends: number;
  intervalMs: number;
  /** Distinct UTC care days that purify a Blighted creature (ADR-0108). */
  careDays: number;
}

export type TendCreatureResult =
  | { outcome: "tended"; creature: CreatureRecord; tendsLeft: number }
  | { outcome: "tend_cooldown"; retryAt: string }
  | { outcome: "profile_missing" | "creature_not_found" | "not_ko" | "tend_cap" };

export interface TendRepository {
  tendCreature(input: TendCreatureInput): Promise<TendCreatureResult>;
}

export interface TendRouteContext {
  requireAuth: MiddlewareHandler<AppEnv>;
  enforceRateLimit: MiddlewareHandler<AppEnv>;
  resolveRepository: (env: AppEnv["Bindings"]) => GameRepository | null;
  now: () => number;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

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

export function registerTendRoutes(app: Hono<AppEnv>, ctx: TendRouteContext): void {
  app.post("/tend", ctx.requireAuth, ctx.enforceRateLimit, async (c) => {
    const userId = c.get("userId") as string;
    const body = await readBody(c);
    const creatureId = body?.creatureId;
    if (typeof creatureId !== "string" || !UUID_RE.test(creatureId)) {
      return errorResponse(c, 400, "bad_request", "creatureId must be a creature id");
    }
    const repository = ctx.resolveRepository(c.env);
    if (!repository) {
      return errorResponse(c, 500, "internal_error", "Repository unavailable");
    }
    const nowMs = ctx.now();
    const result = await repository.tendCreature({
      userId,
      creatureId,
      now: nowMs,
      cutMs: TEND.cutMs,
      maxTends: TEND.maxPerKo,
      intervalMs: TEND.intervalMs,
      careDays: BLIGHT.careDays,
    });
    switch (result.outcome) {
      case "tended": {
        await noteQuest(repository, userId, nowMs, { kind: "tend" });
        await noteClan(repository, userId, nowMs, "tend");
        await noteRenown(repository, userId, nowMs, "tend");
        // Tending a recovering creature builds bond (ADR-0175); best effort.
        const [bond] = await awardBondSafely(
          repository,
          { userId, now: nowMs, source: "tend", targets: [result.creature.id] },
          () => console.error(JSON.stringify({ level: "error", event: "award_bond_failed" })),
        );
        return c.json({
          creature: {
            ...result.creature,
            ...(bond ? { bond: bond.bond, bondTier: bond.bondTier } : {}),
            ...koStateAt(result.creature.status, result.creature.koUntil, nowMs),
          },
          tendsLeft: result.tendsLeft,
        });
      }
      case "profile_missing":
        return errorResponse(c, 409, "profile_required", "Complete signup first");
      case "creature_not_found":
        return errorResponse(c, 404, "creature_not_found", "Creature not found");
      case "not_ko":
        return errorResponse(c, 409, "not_ko", "That creature is not recovering");
      case "tend_cap":
        return errorResponse(c, 409, "tend_cap", "This creature has been tended all it can be");
      case "tend_cooldown":
        c.header(
          "Retry-After",
          String(Math.max(1, Math.ceil((Date.parse(result.retryAt) - nowMs) / 1000))),
        );
        return errorResponse(c, 409, "tend_cooldown", "Tended recently; try again later");
    }
  });
}
