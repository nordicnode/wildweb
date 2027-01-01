// Living villages, trade slice S3 (ADR-0534, docs/design/living-villages/trade.md §5.1):
// the hub market. The Worker prices every line from the shared market rules
// and the stored trade state, checks the price the client saw, and sends one
// batch to Postgres, where the caps, the purse and the idempotency live. No
// site, domain or player is ever logged here (ADR-0043): the optional `at` is a
// curated landmark key, compared and dropped.

import {
  HOUR_MS,
  isMarketHubAt,
  isTradeRequestId,
  marketHub,
  marketQuote,
  parseTradeState,
  TRADE_MARKET,
  TRADE_MATERIALS,
  TRADE_STATE_MAX_AGE_HOURS,
  type TradeState,
  tradeSupplyScope,
  tradeTopology,
} from "@wildweb/shared";
import type { Context, Hono, MiddlewareHandler } from "hono";
import type { AppEnv } from "./app";
import { type ErrorCode, errorEnvelope, errorResponse } from "./errors";
import type { GameRepository, MarketTradeLine } from "./repository";

export interface MarketRouteContext {
  requireAuth: MiddlewareHandler<AppEnv>;
  enforceRateLimit: MiddlewareHandler<AppEnv>;
  resolveRepository: (env: AppEnv["Bindings"]) => GameRepository | null;
  now: () => number;
}

interface MarketLine {
  material: string;
  side: "buy" | "sell";
  qty: number;
  unit: number;
}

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

function isTradeMaterial(value: unknown): value is string {
  return typeof value === "string" && (TRADE_MATERIALS as readonly string[]).includes(value);
}

/** One to eight lines, one per (side, material), each with a sane quantity. */
function parseLines(raw: unknown): MarketLine[] | null {
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > TRADE_MARKET.maxLines) {
    return null;
  }
  const lines: MarketLine[] = [];
  const seen = new Set<string>();
  for (const entry of raw) {
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
      return null;
    }
    const line = entry as Record<string, unknown>;
    const { material, side, qty, unit } = line;
    if (!isTradeMaterial(material)) {
      return null;
    }
    if (side !== "buy" && side !== "sell") {
      return null;
    }
    if (
      typeof qty !== "number" ||
      !Number.isInteger(qty) ||
      qty < 1 ||
      qty > TRADE_MARKET.maxQtyPerLine
    ) {
      return null;
    }
    if (typeof unit !== "number" || !Number.isInteger(unit) || unit < 0 || unit > 100_000) {
      return null;
    }
    const key = `${side}:${material}`;
    if (seen.has(key)) {
      return null;
    }
    seen.add(key);
    lines.push({ material, side, qty, unit });
  }
  return lines;
}

interface LiveState {
  state: TradeState;
  hour: number;
}

/** The newest trade state within the reading window, or null when the market is closed. */
async function liveTradeState(repository: GameRepository, hour: number): Promise<LiveState | null> {
  if (typeof repository.tradeStateLatest !== "function") {
    return null;
  }
  try {
    const row = await repository.tradeStateLatest(hour - TRADE_STATE_MAX_AGE_HOURS);
    if (!row || row.hour > hour || row.hour < hour - TRADE_STATE_MAX_AGE_HOURS) {
      return null;
    }
    const state = parseTradeState(row.state, tradeTopology());
    return state ? { state, hour: row.hour } : null;
  } catch {
    return null;
  }
}

export function registerMarketRoutes(app: Hono<AppEnv>, ctx: MarketRouteContext): void {
  app.post("/market", ctx.requireAuth, ctx.enforceRateLimit, async (c) => {
    const userId = c.get("userId") as string;
    const body = await readBody(c);
    const requestId = body?.requestId;
    if (!isTradeRequestId(requestId)) {
      return errorResponse(c, 400, "bad_request", "requestId must be 8-64 letters or digits");
    }
    const hub = marketHub(body?.hub);
    if (!hub) {
      return errorResponse(c, 400, "bad_request", "That isn't a market the Trader serves");
    }
    const lines = parseLines(body?.lines);
    if (!lines) {
      return errorResponse(c, 400, "bad_request", "Send 1 to 8 market lines");
    }
    const quotedHour = body?.stateHour;
    if (typeof quotedHour !== "number" || !Number.isInteger(quotedHour) || quotedHour < 0) {
      return errorResponse(c, 400, "bad_request", "stateHour must be the trade state's hour");
    }
    const repository = ctx.resolveRepository(c.env);
    if (!repository) {
      return errorResponse(c, 500, "internal_error", "Repository unavailable");
    }

    const nowMs = ctx.now();
    const hour = Math.floor(nowMs / HOUR_MS);
    const live = await liveTradeState(repository, hour);
    if (!live) {
      return marketError(
        c,
        409,
        "market_closed",
        "The markets are closed until the next trade hour",
      );
    }

    let stale =
      quotedHour !== live.hour &&
      !(quotedHour === live.hour - 1 && nowMs - live.hour * HOUR_MS < TRADE_MARKET.priceGraceMs);
    const priced: MarketTradeLine[] = [];
    const quotedBack: MarketLine[] = [];
    for (const line of lines) {
      const quote = marketQuote(live.state, hub, line.material);
      if (!quote) {
        return errorResponse(c, 400, "bad_request", "That material isn't traded");
      }
      const unit = line.side === "buy" ? quote.buy : quote.sell;
      if (line.unit !== unit && (line.side === "buy" ? unit > line.unit : unit < line.unit)) {
        // The real price is worse than the one the player saw.
        stale = true;
      }
      priced.push({
        material: line.material,
        side: line.side,
        qty: line.qty,
        unit,
        scope: tradeSupplyScope(hub.biomeIndex, quote.family),
      });
      quotedBack.push({ ...line, unit });
    }
    if (stale) {
      return c.json(
        {
          ...errorEnvelope("price_changed", "The market moved. Check the new prices."),
          hub: hub.id,
          stateHour: live.hour,
          lines: quotedBack.map((line) => ({
            material: line.material,
            side: line.side,
            unit: line.unit,
          })),
        },
        409,
      );
    }

    const result = await repository.marketTrade({
      userId,
      requestId,
      hub: hub.index,
      hubAt: isMarketHubAt(hub, body?.at),
      hour,
      stateHour: live.hour,
      lines: priced,
      buyLimit: TRADE_MARKET.buyLimitPer4h,
      sellCap: TRADE_MARKET.sellCapPerDay,
      now: nowMs,
    });

    switch (result.outcome) {
      case "traded":
      case "replayed":
        return c.json({
          outcome: result.outcome,
          hub: hub.id,
          stateHour: result.stateHour,
          shells: result.shells,
          spent: result.spent,
          earned: result.earned,
          bought: result.bought,
          sold: result.sold,
          soldToday: result.soldToday,
          sellCap: result.sellCap,
          lines: quotedBack.map((line) => ({
            material: line.material,
            side: line.side,
            qty: line.qty,
            unit: line.unit,
          })),
        });
      case "sell_cap":
        return marketError(c, 409, "sell_cap", "You have sold all you can today", {
          cap: result.cap,
          sold: result.sold,
          requested: result.requested,
          shells: result.shells,
        });
      case "buy_limit":
        return marketError(
          c,
          409,
          "buy_limit",
          "You have bought the most of that material for now",
          {
            material: result.material,
            limit: result.limit,
            bought: result.bought,
            requested: result.requested,
            shells: result.shells,
          },
        );
      case "insufficient_materials":
        return marketError(c, 409, "insufficient_materials", "You don't hold that many", {
          material: result.material,
          have: result.have,
          want: result.want,
          shells: result.shells,
        });
      case "inventory_full":
        return marketError(
          c,
          409,
          "inventory_full",
          "You already carry the most of that you can hold",
          {
            material: result.material,
            have: result.have,
            requested: result.requested,
            shells: result.shells,
          },
        );
      case "insufficient_shells":
        return marketError(c, 409, "insufficient_shells", "Not enough Shells for that", {
          shells: result.shells,
          cost: result.cost,
          earned: result.earned,
        });
      case "profile_missing":
        return errorResponse(c, 409, "profile_required", "Complete signup first");
      default:
        return errorResponse(c, 400, "bad_request", "That market trade couldn't be made");
    }
  });
}

function marketError(
  c: Context<AppEnv>,
  status: 409,
  code: ErrorCode,
  message: string,
  extra: Record<string, unknown> = {},
): Response {
  return c.json({ ...errorEnvelope(code, message), ...extra }, status);
}
