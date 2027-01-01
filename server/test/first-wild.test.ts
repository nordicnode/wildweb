import {
  catchSeed,
  DOMAIN_BIOMES,
  encounterSlot,
  getBase,
  lookupBiome,
  type RarityTier,
  rollCatch,
  rollWorldSpawn,
  SPAWN_TABLES,
  slotStartMs,
  validateGenome,
  type WildSpawn,
  type WorldPulse,
  weatherBlock,
  wildSiteKey,
} from "@wildweb/shared";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app";
import { MemoryGameRepository, TEST_EXTENSION_ORIGIN } from "./helpers";

// Guaranteed first wild creature (onboarding v2 O3, ADR-0127). Real routes on the
// in-memory repository, which mirrors attempt_catch from migration 0060.

const START = Date.UTC(2027, 0, 1, 12, 10);
const SLOT = encounterSlot(START);
const GAME_SEED = "test-game-seed";
const USER = "user-1";
const PEPPER = "test-wilds-secret-pepper-0123456789abcdef";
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

/** The spawn the device shows for USER on a curated den now (with or without the guarantee). */
function spawnAt(denKey: string, firstWild = false): WildSpawn | null {
  return rollWorldSpawn({
    playerId: USER,
    denKey,
    biome: biomeOf(denKey),
    pulse: fixturePulse(SLOT),
    firstWild,
  });
}

/** Curated dens with no creature for USER this hour, and ones whose normal catch would fail. */
const EMPTY_DENS = CURATED.filter((denKey) => spawnAt(denKey) === null);
const ESCAPING_DENS = CURATED.filter((denKey) => {
  const spawn = spawnAt(denKey);
  return (
    spawn !== null &&
    !spawn.blighted &&
    !rollCatch(catchSeed(GAME_SEED, USER, denKey, SLOT), spawn.rarity)
  );
});

function setup() {
  const repository = new MemoryGameRepository(() => START);
  for (let h = -1; h <= 1; h++) {
    const pulse = fixturePulse(SLOT + h);
    repository.pulses.set(pulse.hour, pulse);
  }
  const app = createApp({
    tokenVerifier: async (token) =>
      token === "token-user" ? { userId: USER, displayName: "Ada" } : null,
    repository,
    logger: { info: () => {}, warn: () => {}, error: () => {} },
    gameSeed: GAME_SEED,
    now: () => START,
    domainResolver: async (domain) =>
      domain.startsWith("first-wild-") ? "resolves" : "no_records",
    rateLimiter: { consume: async () => ({ allowed: true, retryAfterSeconds: 0 }) },
  });
  const env = { EXTENSION_ORIGIN: TEST_EXTENSION_ORIGIN, WILDS_SECRET_PEPPER: PEPPER };
  const request = (path: string, init: RequestInit = {}) => {
    const headers = new Headers(init.headers);
    headers.set("Authorization", "Bearer token-user");
    return app.request(path, { ...init, headers }, env);
  };
  const catchAt = (body: Record<string, unknown>) =>
    request("/encounter/catch", {
      method: "POST",
      body: JSON.stringify(body),
      headers: { "Content-Type": "application/json" },
    });
  const me = async () =>
    (await (await request("/me")).json()) as {
      firstWildReady: boolean;
      profile: { firstCatchAt: string | null } | null;
    };
  return { repository, catchAt, me };
}

/** Signed up and (by default) hatched, the way /me/hatch leaves a new player. */
async function newPlayer(ctx: ReturnType<typeof setup>, options: { hatched?: boolean } = {}) {
  await ctx.repository.createProfileIfMissing(USER, "Ada");
  if (options.hatched !== false) {
    await ctx.repository.hatchStarter(USER, "bognewt", { vigor: 6, bite: 4, guard: 4, wits: 4 }, 0);
  }
  return ctx.repository.profiles.get(USER) as NonNullable<
    ReturnType<typeof ctx.repository.profiles.get>
  >;
}

interface CatchBody {
  outcome: string;
  firstWild: boolean;
  speciesId: string;
  rarity: RarityTier;
  blighted: boolean;
  genome: unknown;
  creature: { id: string; speciesId: string } | null;
}

describe("fixtures", () => {
  it("has empty and escaping curated dens this hour", () => {
    expect(EMPTY_DENS.length).toBeGreaterThan(2);
    expect(ESCAPING_DENS.length).toBeGreaterThan(0);
  });
});

describe("guaranteed first wild creature (ADR-0127)", () => {
  it("fills an empty hour after hatching and the catch always succeeds", async () => {
    const ctx = setup();
    await newPlayer(ctx);
    expect((await ctx.me()).firstWildReady).toBe(true);

    const denKey = EMPTY_DENS[0] as string;
    const res = await ctx.catchAt({ denKey });
    expect(res.status).toBe(200);
    const body = (await res.json()) as CatchBody;
    // Exactly the creature the device computes with the guarantee: the biome's common band.
    const expected = spawnAt(denKey, true) as WildSpawn;
    expect(expected.firstWild).toBe(true);
    expect(body).toMatchObject({
      outcome: "caught",
      firstWild: true,
      rarity: "common",
      blighted: false,
      speciesId: expected.speciesId,
    });
    expect(body.genome).toEqual(expected.genome);
    expect(validateGenome(expected.genome)).toEqual([]);
    // Grown in the site's own biome (its common band's founder lives there).
    const founder = SPAWN_TABLES[biomeOf(denKey)].common[0] as string;
    expect(getBase(expected.genome.body).biome).toBe(biomeOf(denKey));
    expect(getBase(founder).biome).toBe(biomeOf(denKey));
    expect(body.creature?.speciesId).toBe(expected.speciesId);
    expect(ctx.repository.creatures.filter((c) => c.ownerId === USER)).toHaveLength(2);

    // The guarantee is spent: /me says so, and the stamp is the catch time.
    const after = await ctx.me();
    expect(after.firstWildReady).toBe(false);
    expect(after.profile?.firstCatchAt).toBe(new Date(START).toISOString());
  });

  it("happens exactly once: the next empty den is empty again and odds are normal", async () => {
    const ctx = setup();
    await newPlayer(ctx);
    expect((await ctx.catchAt({ denKey: EMPTY_DENS[0] })).status).toBe(200);

    const again = await ctx.catchAt({ denKey: EMPTY_DENS[1] });
    expect(again.status).toBe(404);
    expect(((await again.json()) as { error: { code: string } }).error.code).toBe("no_spawn");

    // A creature that would get away still gets away: no second freebie.
    const fled = await ctx.catchAt({ denKey: ESCAPING_DENS[0] });
    expect(fled.status).toBe(200);
    expect((await fled.json()) as CatchBody).toMatchObject({
      outcome: "escaped",
      firstWild: false,
      creature: null,
    });
  });

  it("keeps the creature the player already sees and makes its catch sure", async () => {
    const ctx = setup();
    await newPlayer(ctx);
    const denKey = ESCAPING_DENS[0] as string;
    const shown = spawnAt(denKey) as WildSpawn;
    const res = await ctx.catchAt({ denKey });
    expect(res.status).toBe(200);
    const body = (await res.json()) as CatchBody;
    // Same animal as the normal roll (an older panel draws that one), caught for sure.
    expect(body).toMatchObject({
      outcome: "caught",
      firstWild: true,
      speciesId: shown.speciesId,
      rarity: shown.rarity,
    });
    expect(body.genome).toEqual(shown.genome);
  });

  it("waits for the hatch: a player with no starter gets the normal odds", async () => {
    const ctx = setup();
    await newPlayer(ctx, { hatched: false });
    expect((await ctx.me()).firstWildReady).toBe(false);
    const res = await ctx.catchAt({ denKey: EMPTY_DENS[0] });
    expect(res.status).toBe(404);
  });

  it("is never owed to a player who has already caught a wild creature", async () => {
    const ctx = setup();
    const profile = await newPlayer(ctx);
    profile.firstCatchAt = new Date(START - 86_400_000).toISOString();
    expect((await ctx.me()).firstWildReady).toBe(false);
    expect((await ctx.catchAt({ denKey: EMPTY_DENS[0] })).status).toBe(404);
  });

  it("cannot be forged: the client's own claims in the body are ignored", async () => {
    const ctx = setup();
    const profile = await newPlayer(ctx);
    profile.firstCatchAt = new Date(START - 86_400_000).toISOString();
    const res = await ctx.catchAt({ denKey: EMPTY_DENS[0], firstWild: true, caught: true });
    expect(res.status).toBe(404);
    const fled = await ctx.catchAt({ denKey: ESCAPING_DENS[0], firstWild: true });
    expect(((await fled.json()) as CatchBody).outcome).toBe("escaped");
  });

  it("refuses a second first catch that raced the first (checked under the profile lock)", async () => {
    const ctx = setup();
    await newPlayer(ctx);
    // The Worker read the profile before the other request's catch landed.
    const stale = structuredClone(ctx.repository.profiles.get(USER));
    expect((await ctx.catchAt({ denKey: EMPTY_DENS[0] })).status).toBe(200);
    ctx.repository.getProfile = async () => stale ?? null;
    const res = await ctx.catchAt({ denKey: EMPTY_DENS[1] });
    expect(res.status).toBe(409);
    const body = (await res.json()) as { error: { code: string; message: string } };
    expect(body.error.code).toBe("first_wild_claimed");
    expect(body.error.message).toBe("Your first creature is already on your team");
    // Nothing was spent or recorded for the refused request.
    expect(ctx.repository.creatures.filter((c) => c.ownerId === USER)).toHaveLength(2);
    expect(ctx.repository.encounterAttempts).toHaveLength(1);
  });

  it("keeps the guarantee when a catch is refused before it happens (no energy)", async () => {
    const ctx = setup();
    const profile = await newPlayer(ctx);
    profile.energy = 0;
    profile.energyUpdatedAt = new Date(START).toISOString();
    const res = await ctx.catchAt({ denKey: EMPTY_DENS[0] });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe(
      "insufficient_energy",
    );
    expect((await ctx.me()).firstWildReady).toBe(true);
    expect(ctx.repository.encounterAttempts).toHaveLength(0);
  });

  it("falls back to the normal odds when the profile cannot be read", async () => {
    const ctx = setup();
    await newPlayer(ctx);
    ctx.repository.getProfile = async () => {
      throw new Error("read failed");
    };
    const res = await ctx.catchAt({ denKey: EMPTY_DENS[0] });
    expect(res.status).toBe(404);
  });

  it("works on a verified wild site and stores or returns no domain (ADR-0043)", async () => {
    const ctx = setup();
    await newPlayer(ctx);
    let site: string | null = null;
    for (let i = 0; i < 500 && site === null; i++) {
      const candidate = `first-wild-${i}.net`;
      const siteKey = await wildSiteKey(candidate, "jungle");
      const normal = rollWorldSpawn({
        playerId: USER,
        denKey: siteKey,
        biome: "jungle",
        pulse: fixturePulse(SLOT),
      });
      if (normal === null) site = candidate;
    }
    expect(site).not.toBeNull();
    const res = await ctx.catchAt({ site, biome: "jungle" });
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).not.toContain(site as string);
    const body = JSON.parse(text) as CatchBody;
    expect(body).toMatchObject({ outcome: "caught", firstWild: true, rarity: "common" });
    // The attempt row is the ADR-0043 bucket, never the site.
    const attempt = ctx.repository.encounterAttempts[0];
    expect(attempt?.denKey).toMatch(/^wilds:jungle:[0-9a-f]{4}$/);
    expect(attempt?.slotStart).toBe(slotStartMs(SLOT));
    expect(JSON.stringify(ctx.repository.profiles.get(USER))).not.toContain(site as string);
  });
});
