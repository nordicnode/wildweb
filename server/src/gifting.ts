import { GIFT, isMaterialId, materialById, utcDay } from "@wildweb/shared";
import type { Context, Hono, MiddlewareHandler } from "hono";
import type { AppEnv } from "./app";
import { errorResponse } from "./errors";
import type { Logger } from "./logging";
import type { GameRepository } from "./repository";

// Gifting (ADR-0575): send materials to a clanmate. The Worker validates the
// shape; Postgres (gift_material, migration 0140) owns same-clan, account
// age, the once-a-day ledger, the balance check and the atomic move. Logs
// are count-only: material and count, never who or where (ADR-0043).

export interface GiftInput {
  userId: string;
  recipientId: string;
  material: string;
  count: number;
  /** UTC day, YYYY-MM-DD. */
  day: string;
  dailyCap: number;
  maxCount: number;
  minAccountAgeDays: number;
  now: number;
}

export type GiftResult =
  | { outcome: "gifted"; material: string; count: number; balance: number }
  | {
      outcome:
        | "profile_missing"
        | "recipient_missing"
        | "self_gift"
        | "not_clanmate"
        | "account_too_new"
        | "daily_cap"
        | "too_big"
        | "insufficient"
        | "recipient_full"
        | "invalid";
    };

export interface GiftRepository {
  giftMaterial(input: GiftInput): Promise<GiftResult>;
}

export interface GiftRouteContext {
  requireAuth: MiddlewareHandler<AppEnv>;
  enforceRateLimit: MiddlewareHandler<AppEnv>;
  resolveRepository: (env: AppEnv["Bindings"]) => GameRepository | null;
  logger: Logger;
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

export function registerGiftRoutes(app: Hono<AppEnv>, ctx: GiftRouteContext): void {
  app.post("/gifts/material", ctx.requireAuth, ctx.enforceRateLimit, async (c) => {
    const userId = c.get("userId") as string;
    const body = await readBody(c);
    const recipientId = body?.recipientId;
    const material = body?.material;
    const count = body?.count;
    if (typeof recipientId !== "string" || !UUID_RE.test(recipientId)) {
      return errorResponse(c, 400, "bad_request", "Pick a clanmate to gift");
    }
    if (!isMaterialId(material)) {
      return errorResponse(c, 400, "bad_request", "Pick a material from your bag");
    }
    if (!Number.isSafeInteger(count) || (count as number) < 1) {
      return errorResponse(c, 400, "bad_request", "Gift at least one");
    }
    if ((count as number) > GIFT.maxCount) {
      return errorResponse(c, 400, "gift_too_big", `You can gift up to ${GIFT.maxCount} at once`);
    }
    if (recipientId.toLowerCase() === userId.toLowerCase()) {
      return errorResponse(c, 400, "self_gift", "You cannot gift yourself");
    }
    const repository = ctx.resolveRepository(c.env);
    if (!repository) {
      return errorResponse(c, 500, "internal_error", "Repository unavailable");
    }
    const nowMs = ctx.now();
    const result = await repository.giftMaterial({
      userId,
      recipientId: recipientId.toLowerCase(),
      material,
      count: count as number,
      day: utcDay(nowMs),
      dailyCap: GIFT.dailyCap,
      maxCount: GIFT.maxCount,
      minAccountAgeDays: GIFT.minAccountAgeDays,
      now: nowMs,
    });
    switch (result.outcome) {
      case "gifted":
        ctx.logger.info("gift_sent", { material: result.material, count: result.count });
        c.header("Cache-Control", "no-store");
        return c.json({
          outcome: "gifted",
          material: result.material,
          name: materialById(result.material)?.name ?? result.material,
          count: result.count,
          balance: result.balance,
        });
      case "profile_missing":
        return errorResponse(c, 409, "profile_required", "Complete signup first");
      case "recipient_missing":
      case "not_clanmate":
        return errorResponse(c, 404, "not_clanmate", "That player is not in your clan");
      case "self_gift":
        return errorResponse(c, 400, "self_gift", "You cannot gift yourself");
      case "account_too_new":
        return errorResponse(
          c,
          409,
          "account_too_new",
          `Gifting opens when both accounts are ${GIFT.minAccountAgeDays} days old`,
        );
      case "daily_cap":
        return errorResponse(c, 409, "gift_daily_cap", "You have sent today's gift");
      case "too_big":
        return errorResponse(c, 400, "gift_too_big", `You can gift up to ${GIFT.maxCount} at once`);
      case "recipient_full":
        return errorResponse(
          c,
          409,
          "recipient_full",
          "Their bag is full of that material. Nothing was sent",
        );
      case "insufficient":
        return errorResponse(c, 409, "insufficient_materials", "You do not have that many");
      case "invalid":
        return errorResponse(c, 400, "bad_request", "That gift could not be sent");
    }
  });
}
