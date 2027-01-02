import {
  type BiomeId,
  BLIGHT,
  catchSeed,
  DOMAIN_BIOMES,
  encounterSlot,
  eventWeekday,
  isBazaarLandmark,
  LANDMARKS,
  patronsDayRoll,
  rollCatch,
  rollWorldSpawn,
  seasonAt,
  slotStartMs,
  villageEventAt,
  villageFor,
  villageSeed,
  type WorldPulse,
  weatherBlock,
} from "@wildweb/shared";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app";
import { MemoryGameRepository, TEST_EXTENSION_ORIGIN } from "./helpers";

// Village events on the Worker (C10, ADR-0543/0544): the event is derived from
// the stored pulse (day seed + UTC day + festival regions) and the village
// identity, never stored and never sent by the client.

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const GAME_SEED = "test-game-seed";
const USER = "user-1";

const CURATED = Object.keys(DOMAIN_BIOMES).sort();
const NON_BAZAAR = CURATED.find((key) => !isBazaarLandmark(key)) as string;
const SWAMP_KEY = LANDMARKS.find((landmark) => landmark.biome === "swamp")?.domain as string;

interface Body {
  [key: string]: unknown;
  error?: { code: string; message: string };
}

interface TraderBody extends Body {
  atBazaar: boolean;
  discountBp: number;
  event: string | null;
  goods: Array<{ sku: string; price: number; basePrice: number }>;
}

function dayOf(ms: number): number {
  return Math.floor(ms / DAY_MS);
}

function pulseFor(hour: number, daySeed: string): WorldPulse {
  const day = Math.floor(hour / 24);
  return {
    hour,
    seed: daySeed,
    state: {
      v: 1,
      weather: { block: weatherBlock(hour), seed: daySeed, prev: daySeed },
      day: { index: day, seed: daySeed },
      activity: { attempts: 0, catches: 0 },
    },
  };
}

function eventKind(
  denKey: string,
  day: number,
  daySeed: string,
  festivals: BiomeId[] = [],
): string | null {
  const biome = DOMAIN_BIOMES[denKey] as BiomeId;
  return (
    villageEventAt({
      seed: villageSeed(denKey),
      biome,
      patron: villageFor(denKey, biome).patron,
      size: "village",
      day,
      daySeed,
      season: seasonAt(day * DAY_MS).number,
      festivals,
    })?.kind ?? null
  );
}

/** A day seed whose event for this village is `want` (null = no event). */
function findDaySeed(denKey: string, day: number, want: string | null): string {
  for (let i = 0; i < 500; i++) {
    const daySeed = (i + 1).toString(16).padStart(32, "0");
    if (eventKind(denKey, day, daySeed) === want) {
      return daySeed;
    }
  }
  throw new Error(`no day seed for ${want ?? "no event"}`);
}

function setup(nowMs: number, daySeed?: string, festivals?: BiomeId[]) {
  const repository = new MemoryGameRepository(() => nowMs);
  const hour = encounterSlot(nowMs);
  if (daySeed) {
    repository.pulses.set(hour, pulseFor(hour, daySeed));
  }
  if (festivals) {
    repository.bustleRegionDays.set(
      dayOf(nowMs),
      festivals.map((biome) => ({
        biome,
        bustleByte: 160,
        festival: true,
        quiet: false,
      })),
    );
  }
  const app = createApp({
    tokenVerifier: async (token) =>
      token === "token-user" ? { userId: USER, displayName: "Ada" } : null,
    repository,
    logger: { info: () => {}, warn: () => {}, error: () => {} },
    gameSeed: GAME_SEED,
    now: () => nowMs,
    rateLimiter: {
      consume: async () => ({ allowed: true, retryAfterSeconds: 0 }),
    },
  });
  const env = { EXTENSION_ORIGIN: TEST_EXTENSION_ORIGIN };
  const request = (path: string, init: { method?: string; body?: unknown } = {}) => {
    const headers = new Headers({ "Content-Type": "application/json" });
    headers.set("Authorization", "Bearer token-user");
    return app.request(
      path,
      {
        method: init.method ?? "GET",
        headers,
        ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
      },
      env,
    );
  };
  return { repository, request };
}

async function withPlayer(ctx: ReturnType<typeof setup>, shells = 0) {
  await ctx.repository.createProfileIfMissing(USER, "Ada");
  const profile = ctx.repository.profiles.get(USER);
  if (profile) {
    profile.shells = shells;
  }
}

describe("village events: market day at the Trader (ADR-0544)", () => {
  it("takes the 10% market-day discount at a village, even off the Bazaar", async () => {
    const nowMs = Date.UTC(2027, 0, 4, 12, 10);
    const day = dayOf(nowMs);
    const daySeed = findDaySeed(NON_BAZAAR, day, "market-day");
    const ctx = setup(nowMs, daySeed);
    await withPlayer(ctx, 100);
    const res = await ctx.request(`/trader?at=${NON_BAZAAR}`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as TraderBody;
    expect(body.event).toBe("market-day");
    expect(body.discountBp).toBe(1000);
    expect(body.atBazaar).toBe(false);
    const totem = body.goods.find((good) => good.sku === "item:storm-totem");
    expect(totem).toMatchObject({ price: 36, basePrice: 40 });

    // The purchase charges the discounted price too.
    const buy = await ctx.request("/trade", {
      method: "POST",
      body: { sku: "item:storm-totem", requestId: "event-req-1", at: NON_BAZAAR },
    });
    expect(buy.status).toBe(200);
    const bought = (await buy.json()) as Body;
    expect(bought).toMatchObject({ outcome: "purchased", price: 36, shells: 64 });
  });

  it("leaves a village with no market day at full price and reports no event", async () => {
    const nowMs = Date.UTC(2027, 0, 4, 12, 10);
    const day = dayOf(nowMs);
    const daySeed = findDaySeed(NON_BAZAAR, day, null);
    const ctx = setup(nowMs, daySeed);
    await withPlayer(ctx, 100);
    const res = await ctx.request(`/trader?at=${NON_BAZAAR}`);
    const body = (await res.json()) as TraderBody;
    expect(body.event).toBeNull();
    expect(body.discountBp).toBe(0);
    expect(body.goods.find((good) => good.sku === "item:storm-totem")?.price).toBe(40);
  });

  it("does not write a pulse per request (hourly world tick only)", async () => {
    const nowMs = Date.UTC(2027, 0, 4, 12, 10);
    const daySeed = findDaySeed(NON_BAZAAR, dayOf(nowMs), "market-day");
    const ctx = setup(nowMs, daySeed);
    await withPlayer(ctx, 100);
    await ctx.request(`/trader?at=${NON_BAZAAR}`);
    const calls = ctx.repository.worldTickCalls;
    const pulses = ctx.repository.pulses.size;
    await ctx.request(`/trader?at=${NON_BAZAAR}`);
    await ctx.request(`/trader?at=${NON_BAZAAR}`);
    expect(ctx.repository.worldTickCalls).toBe(calls);
    expect(ctx.repository.pulses.size).toBe(pulses);
    expect(pulses).toBe(1);
  });
});

describe("village events: festival forage bonus (ADR-0544)", () => {
  it("adds one more forage roll in a festival region at a village", async () => {
    const nowMs = Date.UTC(2027, 0, 4, 12, 10);
    const ctx = setup(nowMs, undefined, ["swamp"]);
    await withPlayer(ctx);
    const res = await ctx.request("/forage", { method: "POST", body: { denKey: SWAMP_KEY } });
    expect(res.status).toBe(200);
    const body = (await res.json()) as Body & {
      event: string | null;
      bonus: Array<{ material: string }>;
    };
    expect(body.event).toBe("festival");
    expect(body.bonus).toHaveLength(1);
    const held = await ctx.request("/materials");
    const inventory = (await held.json()) as { inventory: Array<{ count: number }> };
    expect(inventory.inventory.reduce((sum, item) => sum + item.count, 0)).toBe(2);
  });

  it("gives no bonus on a day without a festival", async () => {
    const nowMs = Date.UTC(2027, 0, 4, 12, 10);
    const ctx = setup(nowMs, findDaySeed(SWAMP_KEY, dayOf(nowMs), null));
    await withPlayer(ctx);
    const res = await ctx.request("/forage", { method: "POST", body: { denKey: SWAMP_KEY } });
    expect(res.status).toBe(200);
    const body = (await res.json()) as Body & {
      event: string | null;
      bonus: Array<{ material: string }>;
    };
    expect(body.event).toBeNull();
    expect(body.bonus).toEqual([]);
    const held = await ctx.request("/materials");
    const inventory = (await held.json()) as { inventory: Array<{ count: number }> };
    expect(inventory.inventory.reduce((sum, item) => sum + item.count, 0)).toBe(1);
  });
});

describe("village events: patron's day catch (ADR-0544)", () => {
  it("catches the patron on its day when normal odds would miss", async () => {
    // Find a curated village, an hour and a pulse seed where the spawn is the
    // patron, and the catch misses at 1x but lands at the event's 1.2x.
    let found: {
      denKey: string;
      hour: number;
      daySeed: string;
      species: string;
      slot: number;
    } | null = null;
    for (let offset = 0; offset < 7 && !found; offset++) {
      const hour = encounterSlot(Date.UTC(2027, 0, 4, 12, 10)) + offset * 24;
      const day = Math.floor(hour / 24);
      for (const denKey of CURATED) {
        const biome = DOMAIN_BIOMES[denKey] as BiomeId;
        const seed = villageSeed(denKey);
        if (eventWeekday(day) !== patronsDayRoll(seed)) {
          continue;
        }
        for (let i = 0; i < 200; i++) {
          const daySeed = (i + 1).toString(16).padStart(32, "0");
          const pulse = pulseFor(hour, daySeed);
          const spawn = rollWorldSpawn({ playerId: USER, denKey, biome, pulse });
          if (!spawn) {
            continue;
          }
          const patron = villageFor(denKey, biome).patron;
          if (spawn.speciesId !== patron) {
            continue;
          }
          const seedForCatch = catchSeed(GAME_SEED, USER, denKey, spawn.slot);
          const blight = spawn.blighted ? BLIGHT.catchChanceFactor : 1;
          if (
            rollCatch(seedForCatch, spawn.rarity, blight) === false &&
            rollCatch(seedForCatch, spawn.rarity, blight * 1.2) === true
          ) {
            found = {
              denKey,
              hour,
              daySeed,
              species: spawn.speciesId,
              slot: spawn.slot,
            };
            break;
          }
        }
        if (found) {
          break;
        }
      }
    }
    expect(found).not.toBeNull();
    if (!found) {
      return;
    }
    const nowMs = slotStartMs(found.slot) + 10 * 60 * 1000;
    const ctx = setup(nowMs, found.daySeed);
    ctx.repository.pulses.set(found.hour, pulseFor(found.hour, found.daySeed));
    await withPlayer(ctx);
    const res = await ctx.request("/encounter/catch", {
      method: "POST",
      body: { denKey: found.denKey },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as Body & {
      outcome: string;
      speciesId: string;
      creature: { speciesId: string } | null;
    };
    expect(body.outcome).toBe("caught");
    expect(body.speciesId).toBe(found.species);
    expect(body.creature?.speciesId).toBe(found.species);
  });
});

describe("village events: GET /world schedule field (ADR-0721)", () => {
  it("publishes villageEvents {day, festivals} derived from the stored pulse", async () => {
    const nowMs = Date.UTC(2027, 0, 4, 12, 10);
    const ctx = setup(nowMs, undefined, ["reef", "swamp"]);
    const res = await ctx.request("/world");
    expect(res.status).toBe(200);
    const body = (await res.json()) as Body & {
      villageEvents: { day: number; festivals: string[] };
      pulse: { state: { festivals?: string[] } };
    };
    expect(body.villageEvents.day).toBe(dayOf(nowMs));
    expect(body.villageEvents.festivals).toEqual(body.pulse.state.festivals ?? []);
    expect(body.villageEvents.festivals).toEqual(expect.arrayContaining(["reef", "swamp"]));
  });

  it("reports an empty festival list on a day with no festival", async () => {
    const nowMs = Date.UTC(2027, 0, 4, 12, 10);
    const ctx = setup(nowMs, findDaySeed(SWAMP_KEY, dayOf(nowMs), null));
    const res = await ctx.request("/world");
    expect(res.status).toBe(200);
    const body = (await res.json()) as Body & {
      villageEvents: { day: number; festivals: string[] };
    };
    expect(body.villageEvents).toEqual({ day: dayOf(nowMs), festivals: [] });
  });
});
