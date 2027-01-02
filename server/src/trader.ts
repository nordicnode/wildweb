import {
  cleanTrainerName,
  isBazaarLandmark,
  isTradeRequestId,
  lookupBiome,
  seasonAt,
  TRADER,
  type TraderGood,
  traderGood,
  traderGoods,
  traderPriceWithDiscountBp,
  type VillageEvent,
  villageEventForPulse,
  villageEventTraderDiscountBp,
  villageSizeForDenKey,
} from "@wildweb/shared";
import type { Context, Hono, MiddlewareHandler } from "hono";
import type { AppEnv } from "./app";
import { errorResponse } from "./errors";
import { noteQuest } from "./quests";
import type { GameRepository, TradeBuyInput } from "./repository";
import type { PulseSource } from "./world";

// The Trader (audit #1, ADR-0151): the Shells sink. The Worker decides every
// price from the shared catalogue (10% off at a curated Bazaar landmark), the
// client sends only a sku and a request id, and Postgres makes the purchase
// atomic and idempotent (migration 0049). No visited domain is ever needed:
// the optional `at` is a curated Bazaar den key and is never logged or stored.
//
// Village events (C10, ADR-0543/0544): a village holding a market day gives
// the same 10% off whenever the Trader opens there, derived from the stored
// pulse at purchase time (never stored, never sent by the client).

export interface TraderRouteContext {
  requireAuth: MiddlewareHandler<AppEnv>;
  enforceRateLimit: MiddlewareHandler<AppEnv>;
  resolveRepository: (env: AppEnv["Bindings"]) => GameRepository | null;
  /** The stored World Pulse (C10 market days); absent in older tests. */
  pulses?: PulseSource;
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

function goodView(good: TraderGood, discountBp: number, ownedTitles: readonly string[]) {
  return {
    sku: good.sku,
    kind: good.kind,
    group: good.group,
    name: good.name,
    description: good.description,
    price: traderPriceWithDiscountBp(good, discountBp),
    basePrice: good.price,
    ...(good.itemId !== undefined ? { itemId: good.itemId } : {}),
    ...(good.title !== undefined ? { title: good.title } : {}),
    ...(good.kind === "title"
      ? { owned: good.title !== undefined && ownedTitles.includes(good.title) }
      : {}),
  };
}

export function registerTraderRoutes(app: Hono<AppEnv>, ctx: TraderRouteContext): void {
  /** The village's event today when the Trader opens at a curated den key. */
  async function venueEvent(
    repository: GameRepository,
    denKey: unknown,
    nowMs: number,
  ): Promise<VillageEvent | null> {
    if (!ctx.pulses || typeof denKey !== "string" || denKey.length === 0 || denKey.length > 253) {
      return null;
    }
    const biome = lookupBiome(denKey);
    if (!biome) {
      return null;
    }
    const pulse = await ctx.pulses.current(repository, nowMs);
    if (!pulse) {
      return null;
    }
    return villageEventForPulse(pulse, {
      denKey,
      biome,
      size: villageSizeForDenKey(denKey),
      season: seasonAt(nowMs).number,
    });
  }

  function venueDiscountBp(atBazaar: boolean, event: VillageEvent | null): number {
    const landmark = atBazaar ? TRADER.bazaarDiscountBp : 0;
    return Math.max(landmark, villageEventTraderDiscountBp(event));
  }

  app.get("/trader", ctx.requireAuth, ctx.enforceRateLimit, async (c) => {
    const userId = c.get("userId") as string;
    const repository = ctx.resolveRepository(c.env);
    if (!repository) {
      return errorResponse(c, 500, "internal_error", "Repository unavailable");
    }
    const atBazaar = isBazaarLandmark(c.req.query("at"));
    const event = await venueEvent(repository, c.req.query("at"), ctx.now());
    const discountBp = venueDiscountBp(atBazaar, event);
    const profile = await repository.getProfile(userId);
    const ownedTitles = await repository.listOwnedTitles(userId).catch(() => [] as string[]);
    return c.json({
      shells: profile?.shells ?? 0,
      atBazaar,
      discountBp,
      event: event?.kind ?? null,
      tonicTp: TRADER.tonicTp,
      warmthHours: TRADER.warmthHours,
      renameMaxLength: TRADER.renameMaxLength,
      goods: traderGoods().map((good) => goodView(good, discountBp, ownedTitles)),
    });
  });

  app.post("/trade", ctx.requireAuth, ctx.enforceRateLimit, async (c) => {
    const userId = c.get("userId") as string;
    const body = await readBody(c);
    const sku = body?.sku;
    const good = typeof sku === "string" ? traderGood(sku) : undefined;
    if (!good) {
      return errorResponse(c, 400, "invalid_sku", "That isn't something the Trader sells");
    }
    const requestId = body?.requestId;
    if (!isTradeRequestId(requestId)) {
      return errorResponse(c, 400, "bad_request", "requestId must be 8-64 letters or digits");
    }
    const repository = ctx.resolveRepository(c.env);
    if (!repository) {
      return errorResponse(c, 500, "internal_error", "Repository unavailable");
    }

    const atBazaar = isBazaarLandmark(body?.at);
    if (good.kind === "title" && good.title !== undefined) {
      // Titles are kept forever: buying one that is already owned is refused
      // before any Shells are taken (ADR-0541).
      const owned = await repository.listOwnedTitles(userId).catch(() => [] as string[]);
      if (owned.includes(good.title)) {
        return errorResponse(c, 409, "title_owned", "You already own that title");
      }
    }
    const event = await venueEvent(repository, body?.at, ctx.now());
    const price = traderPriceWithDiscountBp(good, venueDiscountBp(atBazaar, event));
    const input: TradeBuyInput = {
      userId,
      requestId,
      sku: good.sku,
      kind: good.kind,
      price,
      amount: 0,
      now: ctx.now(),
    };

    switch (good.kind) {
      case "item":
        input.itemId = good.itemId ?? null;
        break;
      case "tonic": {
        const creatureId = body?.creatureId;
        if (typeof creatureId !== "string" || !UUID_RE.test(creatureId)) {
          return errorResponse(c, 400, "bad_request", "creatureId must be a creature id");
        }
        input.creatureId = creatureId.toLowerCase();
        input.amount = TRADER.tonicTp;
        break;
      }
      case "warmth": {
        const eggId = body?.eggId;
        if (typeof eggId !== "string" || !UUID_RE.test(eggId)) {
          return errorResponse(c, 400, "bad_request", "eggId must be an egg id");
        }
        input.eggId = eggId.toLowerCase();
        input.amount = TRADER.warmthHours;
        break;
      }
      case "rename": {
        const name = cleanTrainerName(body?.name);
        if (name === null) {
          return errorResponse(
            c,
            400,
            "invalid_trainer_name",
            `Pick a name of 1 to ${TRADER.renameMaxLength} characters`,
          );
        }
        input.text = name;
        break;
      }
      case "title":
        input.text = good.title ?? null;
        break;
    }

    const result = await repository.tradeBuy(input);
    if (result.outcome === "purchased") {
      await noteQuest(repository, userId, input.now, { kind: "trade", tradeKind: good.kind });
    }
    switch (result.outcome) {
      case "purchased":
      case "replayed":
        return c.json({
          outcome: result.outcome,
          sku: good.sku,
          kind: good.kind,
          name: good.name,
          price: result.price,
          shells: result.shells,
          ...(result.itemId !== undefined
            ? { item: { id: result.itemId, quantity: result.quantity ?? 1 } }
            : {}),
          ...(result.creatureId !== undefined ? { creatureId: result.creatureId } : {}),
          ...(result.tpUnspent !== undefined ? { tpUnspent: result.tpUnspent } : {}),
          ...(result.eggId !== undefined ? { eggId: result.eggId } : {}),
          ...(result.hatchAt !== undefined ? { hatchAt: result.hatchAt } : {}),
          ...(result.displayName !== undefined ? { displayName: result.displayName } : {}),
          ...(result.title !== undefined ? { title: result.title } : {}),
        });
      case "insufficient_shells":
        return errorResponse(c, 409, "insufficient_shells", "Not enough Shells for that");
      case "profile_missing":
        return errorResponse(c, 409, "profile_required", "Complete signup first");
      case "creature_not_found":
        return errorResponse(c, 404, "creature_not_found", "Creature not found");
      case "egg_not_found":
        return errorResponse(c, 404, "egg_not_found", "Egg not found");
      case "egg_hatched":
        return errorResponse(c, 409, "egg_hatched", "That egg has already hatched");
      case "egg_ready":
        return errorResponse(c, 409, "egg_ready", "That egg is ready to hatch already");
      case "tp_full":
        return errorResponse(c, 409, "tp_full", "That creature is fully trained");
      case "tp_overflow":
        return errorResponse(
          c,
          409,
          "tp_overflow",
          "That creature is too close to fully trained for a tonic",
        );
      case "inventory_full":
        return errorResponse(
          c,
          409,
          "inventory_full",
          "You already carry the most of that item you can hold",
        );
      case "trainer_name_taken":
        return errorResponse(
          c,
          409,
          "trainer_name_taken",
          "Another trainer already uses that name",
        );
      case "invalid_trainer_name":
        return errorResponse(c, 400, "invalid_trainer_name", "Pick a name of 1 to 20 characters");
      default:
        return errorResponse(c, 400, "bad_request", "That trade couldn't be made");
    }
  });
}
