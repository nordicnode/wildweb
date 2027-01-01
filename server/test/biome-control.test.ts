import {
  type BiomeId,
  catchSeed,
  DOMAIN_BIOMES,
  encounterSlot,
  lookupBiome,
  rollCatch,
  rollWorldSpawn,
  type TribeId,
  type WorldPulse,
  weatherBlock,
  xpForLevel,
} from "@wildweb/shared";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app";
import type { CreatureRecord } from "../src/repository";
import { MemoryGameRepository, TEST_EXTENSION_ORIGIN } from "./helpers";

// Weekly biome control (ADR-0160): the public /tribes/control feed, the +10%
// catch chance for the controlling tribe and home advantage in its dens.

const HOUR = 60 * 60 * 1000;
const START = Date.UTC(2027, 0, 1, 12, 10);
const GAME_SEED = "test-game-seed";
const USER = "user-1";
const CURATED = Object.keys(DOMAIN_BIOMES).sort();

function fixturePulse(hour: number): WorldPulse {
  const seed = (hour % 0xffff).toString(16).padStart(4, "0").repeat(8);
  return {
    hour,
    seed,
    state: {
      v: 1,
      weather: { block: weatherBlock(hour), seed, prev: "f".repeat(32) },
      day: { index: Math.floor(hour / 24), seed },
      activity: { attempts: 0, catches: 0 },
    },
  };
}

function setup() {
  let nowMs = START;
  const now = () => nowMs;
  const repository = new MemoryGameRepository(now);
  for (let h = -2; h <= 2; h++) {
    const pulse = fixturePulse(encounterSlot(START) + h);
    repository.pulses.set(pulse.hour, pulse);
  }
  const principals = new Map([
    ["token-user", { userId: USER, displayName: "Ada" }],
    ["token-other", { userId: "user-2", displayName: "Bo" }],
  ]);
  const app = createApp({
    tokenVerifier: async (token) => principals.get(token) ?? null,
    repository,
    logger: { info: () => {}, warn: () => {}, error: () => {} },
    gameSeed: GAME_SEED,
    now,
    rateLimiter: {
      consume: async () => ({ allowed: true, retryAfterSeconds: 0 }),
    },
  });
  const env = { EXTENSION_ORIGIN: TEST_EXTENSION_ORIGIN };

  function guardCreature(ownerId: string, guardStat = 12): CreatureRecord {
    const record: CreatureRecord = {
      id: crypto.randomUUID(),
      ownerId,
      speciesId: "bognewt",
      stats: { vigor: 8, bite: 8, guard: guardStat, wits: 8 },
      care: 0,
      careDay: null,
      status: "home",
      koUntil: null,
      createdAt: new Date(START).toISOString(),
      genes: "fffffff",
      temperament: "steady",
      xp: xpForLevel(10),
      tp: { vigor: 0, stamina: 0, bite: 0, guard: 0, spark: 0, ward: 0, wits: 0 },
      tpUnspent: 0,
    };
    repository.creatures.push(record);
    return record;
  }

  async function player(userId: string, tribe: TribeId) {
    await repository.createProfileIfMissing(userId, userId);
    await repository.pickTribe(userId, tribe);
  }

  /** One guarded den in `biome` held by `tribe` (owner player seats the tribe). */
  async function heldDen(
    userId: string,
    domain: string,
    biome: BiomeId,
    tribe: TribeId,
    guardStat = 12,
  ) {
    await player(userId, tribe);
    const creature = guardCreature(userId, guardStat);
    const result = await repository.guardDen({
      userId,
      creatureId: creature.id,
      domain,
      biome,
      cost: 0,
      now: nowMs,
    });
    expect(result.outcome).toBe("guarded");
  }

  function request(path: string, init: RequestInit = {}, token: string | null = "token-user") {
    const headers = new Headers(init.headers);
    if (token) {
      headers.set("Authorization", `Bearer ${token}`);
    }
    return app.request(path, { ...init, headers }, env);
  }

  return {
    repository,
    player,
    heldDen,
    request,
    guardCreature,
    setNow: (ms: number) => {
      nowMs = ms;
    },
  };
}

interface Spawn {
  slot: number;
  rarity: "common" | "uncommon" | "rare";
}

function spawnAt(denKey: string, userId = USER): Spawn | null {
  const pulse = fixturePulse(encounterSlot(START));
  const biome = lookupBiome(denKey);
  if (!biome) {
    return null;
  }
  return rollWorldSpawn({ playerId: userId, denKey, biome, pulse }) as Spawn | null;
}

describe("GET /tribes/control", () => {
  it("serves the live leaders, shares and underdog flag publicly", async () => {
    const ctx = setup();
    await ctx.heldDen("user-a", "youtube.com", "jungle", "mossborn");
    await ctx.heldDen("user-b", "github.com", "caverns", "emberclaw");
    await ctx.heldDen("user-c", "reddit.com", "jungle", "tidewalkers", 4);

    const res = await ctx.request("/tribes/control", {}, null);
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("public, max-age=300");
    const body = (await res.json()) as {
      weekStart: string;
      tallied: boolean;
      total: number;
      biomes: Array<{ biome: string; tribe: string; score: number }>;
      tribes: Array<{ tribe: string; shareBp: number; underdog: boolean }>;
    };
    expect(body.weekStart).toBe("2026-12-28");
    expect(body.tallied).toBe(false);
    expect(body.total).toBeGreaterThan(0);
    const controllers = Object.fromEntries(body.biomes.map((b) => [b.biome, b.tribe]));
    expect(controllers).toMatchObject({ jungle: "mossborn", caverns: "emberclaw" });
    const underdogs = Object.fromEntries(body.tribes.map((t) => [t.tribe, t.underdog]));
    expect(underdogs.tidewalkers).toBe(true);
    expect(underdogs.mossborn).toBe(false);
  });
});

describe("catch chance with biome control", () => {
  it("gives the controlling tribe +10% catch chance in that biome", async () => {
    const ctx = setup();
    const hour = encounterSlot(START);
    // Find a curated den whose spawn escapes at base odds but lands at +10%.
    let chosen: { denKey: string; biome: BiomeId; spawn: Spawn } | null = null;
    for (const denKey of CURATED) {
      const spawn = spawnAt(denKey);
      if (!spawn) {
        continue;
      }
      const biome = lookupBiome(denKey);
      if (!biome) {
        continue;
      }
      const seed = catchSeed(GAME_SEED, USER, denKey, spawn.slot);
      if (!rollCatch(seed, spawn.rarity, 1) && rollCatch(seed, spawn.rarity, 1.1)) {
        chosen = { denKey, biome: biome as BiomeId, spawn };
        break;
      }
    }
    expect(chosen).not.toBeNull();
    if (!chosen) {
      return;
    }

    // Without control the player's tribe holds nothing: the catch escapes.
    await ctx.player(USER, "tidewalkers");
    ctx.repository.pulses.set(hour, fixturePulse(hour));
    const partner = ctx.guardCreature(USER);
    partner.status = "home";
    const miss = await ctx.request("/encounter/catch", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ denKey: chosen.denKey }),
    });
    expect(miss.status).toBe(200);
    expect(((await miss.json()) as { outcome: string }).outcome).toBe("escaped");

    // Tidewalkers now hold that biome: the same attempt lands.
    const second = setup();
    await second.player(USER, "tidewalkers");
    await second.heldDen("user-2", "github.com", chosen.biome, "tidewalkers");
    const otherPartner = second.guardCreature(USER);
    otherPartner.status = "home";
    const hit = await second.request("/encounter/catch", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ denKey: chosen.denKey }),
    });
    expect(hit.status).toBe(200);
    expect(((await hit.json()) as { outcome: string }).outcome).toBe("caught");
  });
});

describe("home advantage in den challenges", () => {
  it("flags home advantage for the controlling tribe's attacking side", async () => {
    const ctx = setup();
    await ctx.player(USER, "mossborn");
    await ctx.player("user-2", "emberclaw");
    const guard = ctx.guardCreature("user-2", 4);
    const posted = await ctx.repository.guardDen({
      userId: "user-2",
      creatureId: guard.id,
      domain: "youtube.com",
      biome: "jungle",
      cost: 0,
      now: START,
    });
    expect(posted.outcome).toBe("guarded");
    // Mossborn holds a jungle den: it controls the jungle.
    await ctx.heldDen("user-3", "github.com", "jungle", "mossborn");
    const attacker = ctx.guardCreature(USER);
    attacker.status = "home";
    const res = await ctx.request(
      "/challenge",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          denKey: "youtube.com",
          creatureIds: [attacker.id],
          requestId: "req-home-0001",
        }),
      },
      "token-user",
    );
    expect(res.status).toBe(200);
    expect(ctx.repository.battles).toHaveLength(1);
    const input = ctx.repository.battles[0]?.input as {
      sides: Array<{ defending: boolean; home?: boolean }>;
    };
    expect(input.sides[0]?.home).toBe(true);
    expect(input.sides[1]?.home).toBeUndefined();
  });
});
