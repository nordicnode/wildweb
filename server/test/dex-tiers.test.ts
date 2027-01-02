import {
  BIOME_TITLES,
  biomeSpecies,
  type CreatureGenome,
  catchSeed,
  creatureVariants,
  DOMAIN_BIOMES,
  encounterSlot,
  founderGenome,
  lookupBiome,
  phaseAtHour,
  rollCatch,
  rollWorldSpawn,
  type Spawn,
  validateGenome,
  type WorldPulse,
  weatherAt,
  weatherBlock,
} from "@wildweb/shared";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app";
import { MemoryGameRepository, TEST_EXTENSION_ORIGIN } from "./helpers";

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

function biomeOf(denKey: string) {
  return lookupBiome(denKey) as NonNullable<ReturnType<typeof lookupBiome>>;
}

/** A curated den with a spawn for USER now that this seed catches. */
function findCatchDen(): { denKey: string; spawn: Spawn } {
  const hour = encounterSlot(START);
  const pulse = fixturePulse(hour);
  for (const denKey of CURATED) {
    const spawn = rollWorldSpawn({ playerId: USER, denKey, biome: biomeOf(denKey), pulse });
    if (!spawn) {
      continue;
    }
    const seed = catchSeed(GAME_SEED, USER, denKey, spawn.slot);
    if (rollCatch(seed, spawn.rarity)) {
      return { denKey, spawn };
    }
  }
  throw new Error("no fixture den found");
}

function setup() {
  const nowMs = START;
  const now = () => nowMs;
  const repository = new MemoryGameRepository(now);
  for (let h = -2; h <= 2; h++) {
    const pulse = fixturePulse(encounterSlot(START) + h);
    repository.pulses.set(pulse.hour, pulse);
  }
  const app = createApp({
    tokenVerifier: async (token) =>
      token === "token-user" ? { userId: USER, displayName: "Ada" } : null,
    repository,
    logger: { info: () => {}, warn: () => {}, error: () => {} },
    gameSeed: GAME_SEED,
    now,
    rateLimiter: { consume: async () => ({ allowed: true, retryAfterSeconds: 0 }) },
  });
  const env = { EXTENSION_ORIGIN: TEST_EXTENSION_ORIGIN };
  const request = async (path: string, init: RequestInit = {}) => {
    const headers = new Headers(init.headers);
    headers.set("Authorization", "Bearer token-user");
    if (init.body !== undefined) {
      headers.set("Content-Type", "application/json");
    }
    const res = await app.request(path, { ...init, headers }, env);
    return { status: res.status, body: await res.json() };
  };
  return { repository, request };
}

interface DexEntryView {
  speciesId: string;
  seen: boolean;
  caught: boolean;
  owned: number;
  variant: boolean;
  night: boolean;
  weathers: string[];
  bred: boolean;
  where?: string;
  hint?: string;
}

async function dexOf(
  ctx: ReturnType<typeof setup>,
): Promise<{ species: DexEntryView[]; caught: number }> {
  const res = await ctx.request("/me/dex");
  expect(res.status).toBe(200);
  return res.body as { species: DexEntryView[]; caught: number };
}

async function entryFor(ctx: ReturnType<typeof setup>, speciesId: string) {
  const dex = await dexOf(ctx);
  const entry = dex.species.find((s) => s.speciesId === speciesId);
  expect(entry, `dex entry ${speciesId}`).toBeDefined();
  return entry as DexEntryView;
}

describe("dex tiers through the real routes (ADR-0165)", () => {
  it("records the weather and phase of a catch, and a variant when one was caught", async () => {
    const ctx = setup();
    await ctx.repository.createProfileIfMissing(USER, "Ada");
    const { denKey, spawn } = findCatchDen();
    const hour = encounterSlot(START);
    const pulse = fixturePulse(hour);
    const biome = biomeOf(denKey);
    const res = await ctx.request("/encounter/catch", {
      method: "POST",
      body: JSON.stringify({ denKey }),
    });
    expect(res.status).toBe(200);
    const body = res.body as { outcome: string; genome: CreatureGenome };
    expect(body.outcome).toBe("caught");

    const entry = await entryFor(ctx, spawn.speciesId);
    expect(entry.seen).toBe(true);
    expect(entry.caught).toBe(true);
    expect(entry.owned).toBe(1);
    expect(entry.weathers).toEqual([weatherAt(pulse, biome).id]);
    expect(entry.night).toBe(phaseAtHour(biome, hour) === "night");
    expect(entry.variant).toBe(creatureVariants(body.genome).length > 0);
    expect(entry.bred).toBe(false);
  });

  it("marks a species bred and a variant when a bred egg hatches", async () => {
    const ctx = setup();
    await ctx.repository.createProfileIfMissing(USER, "Ada");
    const genome: CreatureGenome = { ...founderGenome("bognewt"), shiny: true };
    expect(validateGenome(genome)).toEqual([]);
    ctx.repository.eggs.push({
      id: crypto.randomUUID(),
      ownerId: USER,
      speciesId: "bognewt",
      domain: "breed",
      foundAt: START - 48 * HOUR,
      hatchAt: new Date(START - 24 * HOUR).toISOString(),
      genome,
      training: null,
      hatchedAt: null,
    });
    const eggId = ctx.repository.eggs[0]?.id as string;
    const res = await ctx.request("/eggs/hatch", {
      method: "POST",
      body: JSON.stringify({ eggId }),
    });
    expect(res.status).toBe(200);

    const entry = await entryFor(ctx, "bognewt");
    expect(entry.caught).toBe(true);
    expect(entry.bred).toBe(true);
    expect(entry.variant).toBe(true);
  });

  it("leaves bred off for a non-bred egg and marks a plain founder hatch as no variant", async () => {
    const ctx = setup();
    await ctx.repository.createProfileIfMissing(USER, "Ada");
    ctx.repository.eggs.push({
      id: crypto.randomUUID(),
      ownerId: USER,
      speciesId: "glowmoth",
      domain: "quest:d1",
      foundAt: START - 48 * HOUR,
      hatchAt: new Date(START - 24 * HOUR).toISOString(),
      genome: null,
      training: null,
      hatchedAt: null,
    });
    const res = await ctx.request("/eggs/hatch", {
      method: "POST",
      body: JSON.stringify({ eggId: ctx.repository.eggs[0]?.id }),
    });
    expect(res.status).toBe(200);
    const entry = await entryFor(ctx, "glowmoth");
    expect(entry.caught).toBe(true);
    expect(entry.bred).toBe(false);
    expect(entry.variant).toBe(false);
    expect(entry.weathers).toEqual([]);
  });

  it("adds where-to-find hints and biome titles to /me/dex (ADR-0166)", async () => {
    const ctx = setup();
    await ctx.repository.createProfileIfMissing(USER, "Ada");
    const before = await dexOf(ctx);
    const bognewt = before.species.find((s) => s.speciesId === "bognewt") as DexEntryView & {
      where?: string;
    };
    expect(bognewt.where?.startsWith("Common in Swamp · Uncommon in Reef and Jungle")).toBe(true);
    expect(bognewt.where).toContain("Now — ");
    // Task #37: no short hint until seen, then only while not caught.
    expect(bognewt.hint ?? "").toBe("");
    const at = new Date(START).toISOString();
    ctx.repository.dex.set(`${USER}:bognewt`, {
      timesSeen: 2,
      timesCaught: 0,
      firstSeenAt: at,
      firstCaughtAt: null,
    });
    const seen = await entryFor(ctx, "bognewt");
    expect(seen.seen).toBe(true);
    expect(seen.caught).toBe(false);
    expect(seen.hint).toMatch(/^[A-Z][a-z]+ at (dawn|day|dusk|night), .+ today$/);
    expect(seen.hint).not.toContain("×");

    const body = (await ctx.request("/me/dex")).body as {
      titles: Array<{ biome: string; title: string; earned: boolean; total: number }>;
    };
    expect(body.titles).toHaveLength(6);
    expect(body.titles.every((title) => title.total === 4 && !title.earned)).toBe(true);

    // Catch every Swamp species (the Swamp set is also the Jungle set).
    for (const speciesId of biomeSpecies("swamp")) {
      ctx.repository.dex.set(`${USER}:${speciesId}`, {
        timesSeen: 1,
        timesCaught: 1,
        firstSeenAt: at,
        firstCaughtAt: at,
      });
    }
    const earned = (await ctx.request("/me/dex")).body as {
      titles: Array<{ biome: string; title: string; earned: boolean; caught: string[] }>;
    };
    const byBiome = new Map(earned.titles.map((title) => [title.biome, title]));
    expect(byBiome.get("swamp")).toMatchObject({ earned: true, title: BIOME_TITLES.swamp.title });
    expect(byBiome.get("jungle")).toMatchObject({
      earned: true,
      title: BIOME_TITLES.jungle.title,
    });
    expect(byBiome.get("reef")?.earned).toBe(false);
    expect(byBiome.get("swamp")?.caught).toHaveLength(4);
  });

  it("marks the child's species bred when two creatures breed", async () => {
    const ctx = setup();
    await ctx.repository.createProfileIfMissing(USER, "Ada");
    const parent = (speciesId: string) => ({
      id: crypto.randomUUID(),
      ownerId: USER,
      speciesId,
      stats: { vigor: 5, bite: 5, guard: 4, wits: 4 },
      care: 0,
      careDay: null,
      status: "home" as const,
      koUntil: null,
      createdAt: new Date(START).toISOString(),
      genome: founderGenome(speciesId),
    });
    const a = parent("bognewt");
    const b = parent("bognewt");
    ctx.repository.creatures.push(a, b);
    const res = await ctx.request("/breed", {
      method: "POST",
      body: JSON.stringify({ parentA: a.id, parentB: b.id, requestId: "dex-breed-0001" }),
    });
    expect(res.status).toBe(200);
    const eggSpecies = (res.body as { egg: { speciesId: string } }).egg.speciesId;
    const entry = await entryFor(ctx, eggSpecies);
    expect(entry.bred).toBe(true);
  });
});
