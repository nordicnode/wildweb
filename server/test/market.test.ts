import {
  defaultTradeState,
  encodeTradeState,
  HOUR_MS,
  LANDMARKS,
  marketHub,
  marketQuote,
  marketSellPrice,
  TRADE_MARKET,
  TRADE_MATERIALS,
  TRADE_SUPPLY_SLOTS,
  type TradeState,
  tradeHubs,
  tradeSupplyScope,
  tradeTopology,
} from "@wildweb/shared";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app";
import type { MarketTradeInput } from "../src/repository";
import { MemoryGameRepository, TEST_EXTENSION_ORIGIN } from "./helpers";

// Living villages trade S3 (ADR-0534): POST /market prices a batch from the
// stored trade state, refuses a stale quote, and never lets a refusal move
// Shells or materials.

const T0 = Date.UTC(2027, 0, 1, 12, 0, 0);
const HOUR = Math.floor(T0 / HOUR_MS);
const USER = "trader-1";

type Body = Record<string, unknown> & { error?: { code: string; message: string } };

function setup(options: { rateLimited?: boolean } = {}) {
  let nowMs = T0;
  const repository = new MemoryGameRepository(() => nowMs);
  const app = createApp({
    tokenVerifier: async (token) =>
      token === "token-user" ? { userId: USER, displayName: "Ada" } : null,
    repository,
    logger: { info: () => {}, warn: () => {}, error: () => {} },
    now: () => nowMs,
    rateLimiter: {
      consume: async () =>
        options.rateLimited
          ? { allowed: false, retryAfterSeconds: 9 }
          : { allowed: true, retryAfterSeconds: 0 },
    },
  });
  const env = { EXTENSION_ORIGIN: TEST_EXTENSION_ORIGIN };

  async function player(shells = 500, materials: Record<string, number> = {}) {
    await repository.createProfileIfMissing(USER, "Ada");
    await repository.pickTribe(USER, "mossborn");
    const profile = repository.profiles.get(USER);
    if (profile) {
      profile.shells = shells;
    }
    const held = new Map(Object.entries(materials));
    repository.materialInventory.set(USER, held);
  }

  function storeState(over: Partial<TradeState> = {}, hour = HOUR) {
    const topology = tradeTopology();
    const state = defaultTradeState(topology);
    if (over.supply) {
      state.supply = over.supply;
    }
    repository.tradeStates.set(hour, encodeTradeState(state));
    return state;
  }

  async function post(body: unknown, token: string | null = "token-user") {
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }
    const res = await app.request(
      "/market",
      { method: "POST", headers, body: JSON.stringify(body) },
      env,
    );
    return { status: res.status, body: (await res.json()) as Body };
  }

  return {
    repository,
    player,
    storeState,
    post,
    setNow: (ms: number) => {
      nowMs = ms;
    },
    getNow: () => nowMs,
    shells: () => repository.profiles.get(USER)?.shells ?? 0,
    held: (material: string) => repository.materialInventory.get(USER)?.get(material) ?? 0,
  };
}

const REQUEST = "market-request-0001";

describe("POST /market (ADR-0534)", () => {
  it("requires auth and is rate limited", async () => {
    const { post } = setup();
    const anon = await post({}, null);
    expect(anon.status).toBe(401);
    const limited = setup({ rateLimited: true });
    const res = await limited.post({
      requestId: REQUEST,
      hub: "hub:grand-souk",
      stateHour: HOUR,
      lines: [{ material: "peat", side: "buy", qty: 1, unit: 10 }],
    });
    expect(res.status).toBe(429);
  });

  it("buys a material at the home hub for 10 Shells and adds it to the purse", async () => {
    const ctx = setup();
    await ctx.player(500);
    ctx.storeState();
    // Grand Souk is a Bazaar hub; peat is a Swamp good, so a stocked foreign
    // market sits at its neutral multiplier.
    const quote = await ctx.post({
      requestId: REQUEST,
      hub: "hub:grand-souk",
      stateHour: HOUR,
      lines: [{ material: "peat", side: "buy", qty: 2, unit: 10 }],
    });
    expect(quote.status).toBe(409);
    expect(quote.body.error?.code).toBe("price_changed");
    const unit = (quote.body.lines as Array<{ unit: number }>)[0]?.unit as number;
    expect(unit).toBeGreaterThanOrEqual(TRADE_MARKET.minBuyPrice);

    const bought = await ctx.post({
      requestId: REQUEST,
      hub: "hub:grand-souk",
      stateHour: HOUR,
      lines: [{ material: "peat", side: "buy", qty: 2, unit }],
    });
    expect(bought.status).toBe(200);
    expect(bought.body).toMatchObject({
      outcome: "traded",
      hub: "hub:grand-souk",
      shells: 500 - 2 * unit,
      spent: 2 * unit,
      earned: 0,
      bought: 2,
      sold: 0,
    });
    expect(ctx.held("peat")).toBe(2);
    expect(ctx.shells()).toBe(500 - 2 * unit);
  });

  it("buys at home for the 80% floor and sells at the home price", async () => {
    const ctx = setup();
    await ctx.player(500, { peat: 5 });
    ctx.storeState();
    // The Swamp hubs make peat: Bogwatch is the first.
    const swamp = tradeHubs().find((hub) => hub.biome === "swamp");
    expect(swamp).toBeDefined();
    const sellUnit = marketSellPrice("peat", 80) as number;
    expect(sellUnit).toBe(1);
    const sold = await ctx.post({
      requestId: REQUEST,
      hub: swamp?.id,
      stateHour: HOUR,
      lines: [{ material: "peat", side: "sell", qty: 5, unit: sellUnit }],
    });
    expect(sold.status).toBe(200);
    expect(sold.body).toMatchObject({ outcome: "traded", sold: 5, earned: 5, soldToday: 5 });
    expect(ctx.held("peat")).toBe(0);
    expect(ctx.shells()).toBe(505);

    const buy = await ctx.post({
      requestId: "market-request-0002",
      hub: swamp?.id,
      stateHour: HOUR,
      lines: [{ material: "peat", side: "buy", qty: 1, unit: 10 }],
    });
    expect(buy.status).toBe(200);
    expect(buy.body).toMatchObject({ shells: 495, spent: 10, bought: 1 });
  });

  it("prices a foreign good from the trade state: cut off markets pay the 2.5x ceiling", async () => {
    const ctx = setup();
    await ctx.player(500, { pearl: 3 });
    const supply = new Array<number>(TRADE_SUPPLY_SLOTS).fill(0);
    ctx.storeState({ supply });
    const highlands = tradeHubs().find((hub) => hub.biome === "highlands");
    const pebble = await ctx.post({
      requestId: REQUEST,
      hub: highlands?.id,
      stateHour: HOUR,
      lines: [{ material: "pearl", side: "sell", qty: 3, unit: 6 }],
    });
    expect(pebble.status).toBe(200);
    expect(pebble.body).toMatchObject({ outcome: "traded", earned: 18 });
    expect(ctx.shells()).toBe(518);

    const buy = await ctx.post({
      requestId: "market-request-0002",
      hub: highlands?.id,
      stateHour: HOUR,
      lines: [{ material: "pearl", side: "buy", qty: 1, unit: 50 }],
    });
    expect(buy.status).toBe(200);
    expect(buy.body).toMatchObject({ spent: 50, bought: 1 });
  });

  it("answers price_changed when the real price is worse than the one the client saw", async () => {
    const ctx = setup();
    await ctx.player(500, { pearl: 2 });
    ctx.storeState();
    const highlands = tradeHubs().find((hub) => hub.biome === "highlands");
    // A neutral stocked foreign market pays 4 for pearl; the client saw 6.
    const res = await ctx.post({
      requestId: REQUEST,
      hub: highlands?.id,
      stateHour: HOUR,
      lines: [{ material: "pearl", side: "sell", qty: 2, unit: 6 }],
    });
    expect(res.status).toBe(409);
    expect(res.body.error?.code).toBe("price_changed");
    expect(res.body.stateHour).toBe(HOUR);
    expect((res.body.lines as Array<{ unit: number }>)[0]?.unit).toBe(4);
    expect(ctx.held("pearl")).toBe(2);
    expect(ctx.shells()).toBe(500);

    // A buy quoted cheaper than the market asks is refused the same way.
    const buy = await ctx.post({
      requestId: "market-request-0002",
      hub: highlands?.id,
      stateHour: HOUR,
      lines: [{ material: "pearl", side: "buy", qty: 1, unit: 16 }],
    });
    expect(buy.status).toBe(409);
    expect(buy.body.error?.code).toBe("price_changed");
    expect((buy.body.lines as Array<{ unit: number }>)[0]?.unit).toBe(33);
  });

  it("closes the market when the trade state is missing or older than 3 h", async () => {
    const ctx = setup();
    await ctx.player(500);
    const closed = await ctx.post({
      requestId: REQUEST,
      hub: "hub:grand-souk",
      stateHour: HOUR,
      lines: [{ material: "peat", side: "buy", qty: 1, unit: 10 }],
    });
    expect(closed.status).toBe(409);
    expect(closed.body.error?.code).toBe("market_closed");

    ctx.storeState({}, HOUR - 4);
    const stale = await ctx.post({
      requestId: REQUEST,
      hub: "hub:grand-souk",
      stateHour: HOUR,
      lines: [{ material: "peat", side: "buy", qty: 1, unit: 10 }],
    });
    expect(stale.status).toBe(409);
    expect(stale.body.error?.code).toBe("market_closed");
  });

  it("refuses a quote from an hour older than the previous one", async () => {
    const ctx = setup();
    await ctx.player(500);
    ctx.storeState();
    const res = await ctx.post({
      requestId: REQUEST,
      hub: "hub:grand-souk",
      stateHour: HOUR - 2,
      lines: [{ material: "peat", side: "buy", qty: 1, unit: 10 }],
    });
    expect(res.status).toBe(409);
    expect(res.body.error?.code).toBe("price_changed");
    expect(res.body.stateHour).toBe(HOUR);
  });

  it("refuses the 13th sale in a day with nothing taken", async () => {
    const ctx = setup();
    await ctx.player(100, { peat: 20 });
    ctx.storeState();
    const swamp = tradeHubs().find((hub) => hub.biome === "swamp");
    const first = await ctx.post({
      requestId: REQUEST,
      hub: swamp?.id,
      stateHour: HOUR,
      lines: [{ material: "peat", side: "sell", qty: TRADE_MARKET.sellCapPerDay, unit: 1 }],
    });
    expect(first.status).toBe(200);
    expect(first.body).toMatchObject({ soldToday: 12, earned: 12 });

    const second = await ctx.post({
      requestId: "market-request-0002",
      hub: swamp?.id,
      stateHour: HOUR,
      lines: [{ material: "peat", side: "sell", qty: 1, unit: 1 }],
    });
    expect(second.status).toBe(409);
    expect(second.body.error?.code).toBe("sell_cap");
    expect(ctx.held("peat")).toBe(8);
    expect(ctx.shells()).toBe(112);
  });

  it("refuses more than 20 units of one material in a 4-hour window", async () => {
    const ctx = setup();
    await ctx.player(1000);
    ctx.storeState();
    const swamp = tradeHubs().find((hub) => hub.biome === "swamp");
    const first = await ctx.post({
      requestId: REQUEST,
      hub: swamp?.id,
      stateHour: HOUR,
      lines: [{ material: "peat", side: "buy", qty: 20, unit: 10 }],
    });
    expect(first.status).toBe(200);
    expect(ctx.held("peat")).toBe(20);

    const second = await ctx.post({
      requestId: "market-request-0002",
      hub: swamp?.id,
      stateHour: HOUR,
      lines: [{ material: "peat", side: "buy", qty: 1, unit: 10 }],
    });
    expect(second.status).toBe(409);
    expect(second.body.error?.code).toBe("buy_limit");
    expect(ctx.held("peat")).toBe(20);
    expect(ctx.shells()).toBe(800);

    // A new 4-hour window opens the limit again.
    ctx.setNow(T0 + 4 * HOUR_MS);
    ctx.storeState({}, Math.floor((T0 + 4 * HOUR_MS) / HOUR_MS));
    const later = await ctx.post({
      requestId: "market-request-0003",
      hub: swamp?.id,
      stateHour: Math.floor((T0 + 4 * HOUR_MS) / HOUR_MS),
      lines: [{ material: "peat", side: "buy", qty: 1, unit: 10 }],
    });
    expect(later.status).toBe(200);
    expect(ctx.held("peat")).toBe(21);
  });

  it("replays a repeated request id without charging or moving materials again", async () => {
    const ctx = setup();
    await ctx.player(100, { peat: 3 });
    ctx.storeState();
    const swamp = tradeHubs().find((hub) => hub.biome === "swamp");
    const body = {
      requestId: REQUEST,
      hub: swamp?.id,
      stateHour: HOUR,
      lines: [{ material: "peat", side: "sell", qty: 2, unit: 1 }],
    };
    const first = await ctx.post(body);
    expect(first.status).toBe(200);
    expect(ctx.shells()).toBe(102);
    const again = await ctx.post(body);
    expect(again.status).toBe(200);
    expect(again.body).toMatchObject({ outcome: "replayed", shells: 102, sold: 2 });
    expect(ctx.held("peat")).toBe(1);
    expect(ctx.shells()).toBe(102);
  });

  it("refuses a sale the purse cannot cover and a purchase the Shells cannot pay for", async () => {
    const ctx = setup();
    await ctx.player(5, { peat: 1 });
    ctx.storeState();
    const swamp = tradeHubs().find((hub) => hub.biome === "swamp");
    const tooMany = await ctx.post({
      requestId: REQUEST,
      hub: swamp?.id,
      stateHour: HOUR,
      lines: [{ material: "peat", side: "sell", qty: 2, unit: 1 }],
    });
    expect(tooMany.status).toBe(409);
    expect(tooMany.body.error?.code).toBe("insufficient_materials");
    expect(ctx.held("peat")).toBe(1);
    expect(ctx.shells()).toBe(5);

    const broke = await ctx.post({
      requestId: "market-request-0002",
      hub: swamp?.id,
      stateHour: HOUR,
      lines: [{ material: "peat", side: "buy", qty: 1, unit: 10 }],
    });
    expect(broke.status).toBe(409);
    expect(broke.body.error?.code).toBe("insufficient_shells");
    expect(ctx.shells()).toBe(5);
  });

  it("passes the supply scope and the hub flag to the repository", async () => {
    const ctx = setup();
    await ctx.player(500, { peat: 2 });
    ctx.storeState();
    const swamp = tradeHubs().find((hub) => hub.biome === "swamp");
    const calls: MarketTradeInput[] = [];
    const original = ctx.repository.marketTrade.bind(ctx.repository);
    ctx.repository.marketTrade = async (input) => {
      calls.push(input);
      return original(input);
    };
    const hall = tradeHubs().find((hub) => hub.biome === "swamp" && hub.id === swamp?.id);
    expect(hall).toBeDefined();
    const res = await ctx.post({
      requestId: REQUEST,
      hub: swamp?.id,
      stateHour: HOUR,
      lines: [{ material: "peat", side: "sell", qty: 2, unit: 1 }],
    });
    expect(res.status).toBe(200);
    expect(calls).toHaveLength(1);
    const call = calls[0] as MarketTradeInput;
    expect(call.hub).toBe(swamp?.index);
    expect(call.hubAt).toBe(false);
    expect(call.hour).toBe(HOUR);
    expect(call.stateHour).toBe(HOUR);
    expect(call.buyLimit).toBe(TRADE_MARKET.buyLimitPer4h);
    expect(call.sellCap).toBe(TRADE_MARKET.sellCapPerDay);
    expect(call.lines[0]).toEqual({
      material: "peat",
      side: "sell",
      qty: 2,
      unit: 1,
      scope: tradeSupplyScope(swamp?.biomeIndex ?? 0, 0),
    });
    expect(marketHub(swamp?.id)).toEqual(swamp);
  });

  it("rejects malformed requests", async () => {
    const ctx = setup();
    await ctx.player(500);
    ctx.storeState();
    const bad = async (body: unknown) => {
      const res = await ctx.post(body);
      expect(res.status).toBe(400);
      expect(res.body.error?.code).toBe("bad_request");
    };
    await bad({ requestId: "short", hub: "hub:grand-souk", stateHour: HOUR, lines: [] });
    await bad({ requestId: REQUEST, hub: "hub:nowhere", stateHour: HOUR, lines: [] });
    await bad({
      requestId: REQUEST,
      hub: "hub:grand-souk",
      stateHour: HOUR,
      lines: [{ material: "blightshard", side: "buy", qty: 1, unit: 10 }],
    });
    await bad({
      requestId: REQUEST,
      hub: "hub:grand-souk",
      stateHour: HOUR,
      lines: [{ material: "peat", side: "buy", qty: 0, unit: 10 }],
    });
    await bad({
      requestId: REQUEST,
      hub: "hub:grand-souk",
      stateHour: HOUR,
      lines: [
        { material: "peat", side: "buy", qty: 1, unit: 10 },
        { material: "peat", side: "buy", qty: 1, unit: 10 },
      ],
    });
    await bad({
      requestId: REQUEST,
      hub: "hub:grand-souk",
      lines: [{ material: "peat", side: "buy", qty: 1, unit: 10 }],
    });
    await bad({
      requestId: REQUEST,
      hub: "hub:grand-souk",
      stateHour: HOUR,
      lines: Array.from({ length: TRADE_MARKET.maxLines + 1 }, (_, i) => ({
        material: TRADE_MATERIALS[i] as string,
        side: "buy",
        qty: 1,
        unit: 10,
      })),
    });
  });
});

describe("market hub at landmark (the ADR-0151 at= pattern)", () => {
  it("sets the hub at-landmark flag only when the curated site is that hub's own landmark", async () => {
    const ctx = setup();
    await ctx.player(500, { reed: 5 });
    const state = ctx.storeState();
    const hub = tradeHubs().find((candidate) => candidate.id === "hub:grand-souk");
    expect(hub).toBeDefined();
    const landmark = LANDMARKS.find((row) => row.name === hub?.name);
    expect(landmark).toBeDefined();
    const quote = marketQuote(state, hub as NonNullable<typeof hub>, "reed");
    expect(quote).not.toBeNull();
    const calls: MarketTradeInput[] = [];
    const original = ctx.repository.marketTrade.bind(ctx.repository);
    ctx.repository.marketTrade = async (input) => {
      calls.push(input);
      return original(input);
    };
    const atHub = await ctx.post({
      requestId: REQUEST,
      hub: hub?.id,
      stateHour: HOUR,
      at: landmark?.domain,
      lines: [{ material: "reed", side: "sell", qty: 2, unit: quote?.sell }],
    });
    expect(atHub.status).toBe(200);
    expect(calls[0]?.hubAt).toBe(true);

    const elsewhere = await ctx.post({
      requestId: "market-request-0002",
      hub: hub?.id,
      stateHour: HOUR,
      at: "not-a-curated-landmark",
      lines: [{ material: "reed", side: "sell", qty: 2, unit: quote?.sell }],
    });
    expect(elsewhere.status).toBe(200);
    expect(calls[1]?.hubAt).toBe(false);
  });
});
