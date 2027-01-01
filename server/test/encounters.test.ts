import {
  BLIGHT,
  BLIGHT_CELL_COUNT,
  campXpFor,
  catchSeed,
  DEX_SPECIES_IDS,
  DOMAIN_BIOMES,
  ENCOUNTER,
  encodeBlightGrid,
  encodeGenes,
  encounterSlot,
  lookupBiome,
  rollCatch,
  rollCaughtStats,
  rollSpawn,
  rollWorldSpawn,
  SPAWN_TABLES,
  type Spawn,
  slotStartMs,
  validateGenome,
  type WildSpawn,
  type WorldPulse,
  weatherBlock,
  wildGenomeSeed,
  wildSiteKey,
  wildTraining,
  XP_AWARDS,
} from "@wildweb/shared";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app";
import { secretWildDenKey } from "../src/wild-sites";
import { MemoryGameRepository, TEST_EXTENSION_ORIGIN } from "./helpers";

const HOUR = 60 * 60 * 1000;
const START = Date.UTC(2027, 0, 1, 12, 10);
const GAME_SEED = "test-game-seed";
const USER = "user-1";
const CURATED = Object.keys(DOMAIN_BIOMES).sort();

const PEPPER = "test-wilds-secret-pepper-0123456789abcdef";

/** Long-tail sites (all classify as jungle) and the site keys that seed their spawns. */
const WILD_SITES = await Promise.all(
  Array.from({ length: 4000 }, async (_, i) => {
    const site = `retro-games-${i}.net`;
    return { site, siteKey: await wildSiteKey(site, "jungle") };
  }),
);
const SITE_BY_KEY = new Map(WILD_SITES.map((entry) => [entry.siteKey, entry.site]));

/** Deterministic stored pulses for the test hours (as world_tick would write them). */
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
  return denKey.startsWith("wilds:")
    ? (denKey.split(":")[1] as "jungle")
    : (lookupBiome(denKey) as NonNullable<ReturnType<typeof lookupBiome>>);
}

/** The spawn the extension would show: rolled with the slot's World Pulse (ADR-0034). */
function spawnAt(denKey: string, nowMs: number, userId = USER): Spawn | null {
  const pulse = fixturePulse(encounterSlot(nowMs));
  return rollWorldSpawn({ playerId: userId, denKey, biome: biomeOf(denKey), pulse });
}

/** The pre-pulse (ADR-0030 v1) spawn a scanner could compute ahead of time. */
function v1SpawnAt(denKey: string, nowMs: number, userId = USER): Spawn | null {
  return rollSpawn({
    playerId: userId,
    denKey,
    biome: biomeOf(denKey),
    slot: encounterSlot(nowMs),
  });
}

/** A curated den with (or without) a spawn for USER now, optionally with a known catch outcome. */
function findDen(
  nowMs: number,
  want: { spawn: boolean; caught?: boolean; wild?: boolean },
): { denKey: string; spawn: Spawn | null } {
  const candidates = want.wild ? WILD_SITES.map((entry) => entry.siteKey) : CURATED;
  for (const denKey of candidates) {
    const spawn = spawnAt(denKey, nowMs);
    if (Boolean(spawn) !== want.spawn) {
      continue;
    }
    if (spawn && want.caught !== undefined) {
      const seed = catchSeed(GAME_SEED, USER, denKey, spawn.slot);
      if (rollCatch(seed, spawn.rarity) !== want.caught) {
        continue;
      }
    }
    return { denKey, spawn };
  }
  throw new Error("no fixture den found");
}

function setup(options: { rateLimited?: boolean } = {}) {
  let nowMs = START;
  const now = () => nowMs;
  const repository = new MemoryGameRepository(now);
  for (let h = -2; h <= 2; h++) {
    const pulse = fixturePulse(encounterSlot(START) + h);
    repository.pulses.set(pulse.hour, pulse);
  }
  const principals = new Map([
    ["token-user", { userId: USER, displayName: "Ada" }],
    ["token-other", { userId: "user-2", displayName: null }],
  ]);
  let limiterCalls = 0;
  const app = createApp({
    tokenVerifier: async (token) => principals.get(token) ?? null,
    repository,
    logger: { info: () => {}, warn: () => {}, error: () => {} },
    gameSeed: GAME_SEED,
    now,
    // Mocked DNS-over-HTTPS (ADR-0043): every retro-games site exists.
    domainResolver: async (domain) =>
      domain.startsWith("retro-games-") ? "resolves" : "no_records",
    rateLimiter: {
      consume: async () => {
        limiterCalls += 1;
        return options.rateLimited
          ? { allowed: false, retryAfterSeconds: 17 }
          : { allowed: true, retryAfterSeconds: 0 };
      },
    },
  });
  const env = { EXTENSION_ORIGIN: TEST_EXTENSION_ORIGIN, WILDS_SECRET_PEPPER: PEPPER };

  function request(path: string, init: RequestInit = {}, token: string | null = "token-user") {
    const headers = new Headers(init.headers);
    if (token) {
      headers.set("Authorization", `Bearer ${token}`);
    }
    return app.request(path, { ...init, headers }, env);
  }

  function catchAt(body: Record<string, unknown>, token: string | null = "token-user") {
    return request(
      "/encounter/catch",
      {
        method: "POST",
        body: JSON.stringify(body),
        headers: { "Content-Type": "application/json" },
      },
      token,
    );
  }

  return {
    repository,
    request,
    catchAt,
    setNow: (ms: number) => {
      nowMs = ms;
    },
    limiterCalls: () => limiterCalls,
  };
}

async function signedUp(ctx: ReturnType<typeof setup>, userId = USER) {
  await ctx.repository.createProfileIfMissing(userId, "Fixture");
  return ctx.repository.profiles.get(userId);
}

describe("POST /encounter/catch", () => {
  it("stores genes, temperament and level rolled from the wild genome seed (ADR-0040)", async () => {
    const ctx = setup();
    await signedUp(ctx);
    const partner = {
      id: crypto.randomUUID(),
      ownerId: USER,
      speciesId: "bognewt",
      stats: { vigor: 6, bite: 4, guard: 4, wits: 4 },
      care: 0,
      careDay: null,
      status: "home" as const,
      koUntil: null,
      createdAt: new Date(START).toISOString(),
      genes: "8888888",
      temperament: "steady",
      xp: 0,
      tp: { vigor: 0, stamina: 0, bite: 0, guard: 0, spark: 0, ward: 0, wits: 0 },
      tpUnspent: 0,
    };
    ctx.repository.creatures.push(partner);
    const { denKey, spawn } = findDen(START, { spawn: true, caught: true });
    const res = await ctx.catchAt({ denKey });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { creature: { id: string } };
    const stored = ctx.repository.creatures.find((c) => c.id === body.creature.id);
    const pulse = fixturePulse(encounterSlot(START));
    const expected = wildTraining(
      wildGenomeSeed(pulse.seed, denKey, (spawn as Spawn).slot),
      (spawn as Spawn).rarity,
    );
    expect(stored).toMatchObject({
      genes: encodeGenes(expected.genes),
      temperament: expected.temperament,
      xp: expected.xp,
    });
    // The partner (first creature) earned catch XP; the catch itself is not the partner.
    expect(partner.xp).toBe(XP_AWARDS.catchCaught.xp);
  });

  it("halves the partner's catch XP for a Scarce species and tags the spawn (ADR-0109)", async () => {
    const ctx = setup();
    await signedUp(ctx);
    const hour = encounterSlot(START);
    const base = fixturePulse(hour);
    const abundance: Record<string, Record<string, number>> = {};
    for (const [biome, table] of Object.entries(SPAWN_TABLES)) {
      abundance[biome] = Object.fromEntries(
        Object.values(table)
          .flat()
          .map((id) => [id, 200]),
      );
    }
    const pulse = { ...base, state: { ...base.state, abundance } };
    ctx.repository.pulses.set(hour, pulse);
    const partner = {
      id: crypto.randomUUID(),
      ownerId: USER,
      speciesId: "bognewt",
      stats: { vigor: 6, bite: 4, guard: 4, wits: 4 },
      care: 0,
      careDay: null,
      status: "home" as const,
      koUntil: null,
      createdAt: new Date(START).toISOString(),
      genes: "8888888",
      temperament: "steady",
      xp: 0,
      tp: { vigor: 0, stamina: 0, bite: 0, guard: 0, spark: 0, ward: 0, wits: 0 },
      tpUnspent: 0,
    };
    ctx.repository.creatures.push(partner);
    let found: string | null = null;
    for (const denKey of CURATED) {
      const spawn = rollWorldSpawn({ playerId: USER, denKey, biome: biomeOf(denKey), pulse });
      if (spawn && rollCatch(catchSeed(GAME_SEED, USER, denKey, spawn.slot), spawn.rarity, 1)) {
        expect(spawn.abundance).toBe("scarce");
        found = denKey;
        break;
      }
    }
    if (!found) {
      throw new Error("no catchable fixture den found");
    }
    const res = await ctx.catchAt({ denKey: found });
    expect(res.status).toBe(200);
    expect(partner.xp).toBe(Math.floor(XP_AWARDS.catchCaught.xp / 2));
  });

  it("pays camp XP for a catch to the healthy team, not to the caught creature or a KO'd one (ADR-0140)", async () => {
    const ctx = setup();
    await signedUp(ctx);
    const make = (extra: Record<string, unknown> = {}) => ({
      id: crypto.randomUUID(),
      ownerId: USER,
      speciesId: "bognewt" as const,
      stats: { vigor: 6, bite: 4, guard: 4, wits: 4 },
      care: 0,
      careDay: null,
      status: "home" as const,
      koUntil: null,
      createdAt: new Date(START).toISOString(),
      genes: "8888888",
      temperament: "steady",
      xp: 0,
      tp: { vigor: 0, stamina: 0, bite: 0, guard: 0, spark: 0, ward: 0, wits: 0 },
      tpUnspent: 0,
      ...extra,
    });
    const partner = make();
    const teammate = make();
    const resting = make({
      status: "ko" as const,
      koUntil: new Date(START + 6 * HOUR).toISOString(),
    });
    ctx.repository.creatures.push(partner, teammate, resting);
    const { denKey, spawn } = findDen(START, { spawn: true, caught: true });
    const res = await ctx.catchAt({ denKey });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { creature: { id: string; xp: number } };
    // Partner keeps 100% catch XP; the healthy teammate earns 40% camp XP.
    expect(partner.xp).toBe(XP_AWARDS.catchCaught.xp);
    expect(teammate.xp).toBe(campXpFor(XP_AWARDS.catchCaught.xp));
    expect(teammate.xp).toBe(10);
    // A KO'd member earns nothing until it recovers.
    expect(resting.xp).toBe(0);
    // The creature brought in by this very catch keeps its rolled wild XP.
    const pulse = fixturePulse(encounterSlot(START));
    const rolled = wildTraining(
      wildGenomeSeed(pulse.seed, denKey, (spawn as Spawn).slot),
      (spawn as Spawn).rarity,
    );
    expect(body.creature.xp).toBe(rolled.xp);
  });

  it("marks a caught Blighted spawn and exposes the trait on /me (ADR-0108)", async () => {
    const ctx = setup();
    await signedUp(ctx);
    const hour = encounterSlot(START);
    const base = fixturePulse(hour);
    const grid = new Uint8Array(BLIGHT_CELL_COUNT).fill(1);
    const pulse = {
      ...base,
      state: {
        ...base.state,
        blight: { grid: encodeBlightGrid(grid), cells: BLIGHT_CELL_COUNT, week: 0, hearts: [] },
      },
    };
    ctx.repository.pulses.set(hour, pulse);
    let found: { denKey: string } | null = null;
    for (const denKey of CURATED) {
      const spawn = rollWorldSpawn({ playerId: USER, denKey, biome: biomeOf(denKey), pulse });
      if (!spawn || spawn.blighted !== true) {
        continue;
      }
      if (
        rollCatch(
          catchSeed(GAME_SEED, USER, denKey, spawn.slot),
          spawn.rarity,
          BLIGHT.catchChanceFactor,
        )
      ) {
        found = { denKey };
        break;
      }
    }
    if (!found) {
      throw new Error("no Blighted fixture den found");
    }
    const res = await ctx.catchAt({ denKey: found.denKey });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      outcome: string;
      blighted: boolean;
      creature: { id: string; blighted: boolean; cleansed: boolean; blightCareDays: number };
    };
    expect(body).toMatchObject({
      outcome: "caught",
      blighted: true,
      creature: { blighted: true, cleansed: false, blightCareDays: 0 },
    });
    const me = await ctx.request("/me");
    const meBody = (await me.json()) as {
      creatures: Array<{
        id: string;
        blighted: boolean;
        cleansed: boolean;
        blightCareDays: number;
      }>;
    };
    expect(meBody.creatures.find((c) => c.id === body.creature.id)).toMatchObject({
      blighted: true,
      cleansed: false,
      blightCareDays: 0,
    });
  });

  it("still answers the catch when awarding XP fails", async () => {
    const ctx = setup();
    await signedUp(ctx);
    ctx.repository.failAwards = true;
    const { denKey } = findDen(START, { spawn: true, caught: true });
    expect((await ctx.catchAt({ denKey })).status).toBe(200);
  });

  it("requires auth and a valid den key", async () => {
    const ctx = setup();
    await signedUp(ctx);
    expect((await ctx.catchAt({ denKey: "github.com" }, null)).status).toBe(401);
    for (const denKey of [undefined, "", "not-listed-site.example", 42]) {
      const res = await ctx.catchAt({ denKey });
      expect(res.status, String(denKey)).toBe(400);
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe("invalid_domain");
    }
    // A wild den is named by its site now; a bare wild key is refused (ADR-0043).
    const ghost = await ctx.catchAt({ denKey: WILD_SITES[0]?.siteKey });
    expect(ghost.status).toBe(400);
    expect(((await ghost.json()) as { error: { code: string } }).error.code).toBe(
      "wild_site_required",
    );
    expect((await ctx.catchAt({ denKey: "github.com", slot: "1" })).status).toBe(400);
  });

  it("rejects a den with no spawn for this player now, spending nothing", async () => {
    const ctx = setup();
    const profile = await signedUp(ctx);
    const { denKey } = findDen(START, { spawn: false });
    const res = await ctx.catchAt({ denKey });
    expect(res.status).toBe(404);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("no_spawn");
    expect(profile?.energy).toBe(12);
    expect(ctx.repository.encounterAttempts).toHaveLength(0);
  });

  it("catches the recomputed spawn: creature added, 1 energy spent, dex updated", async () => {
    const ctx = setup();
    await signedUp(ctx);
    const { denKey, spawn } = findDen(START, { spawn: true, caught: true });
    const res = await ctx.catchAt({ denKey });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      outcome: string;
      speciesId: string;
      rarity: string;
      slot: number;
      creature: { speciesId: string; stats: unknown; ownerId: string } | null;
      energy: number;
    };
    expect(body).toMatchObject({
      outcome: "caught",
      speciesId: spawn?.speciesId,
      rarity: spawn?.rarity,
      slot: encounterSlot(START),
      energy: 12 - ENCOUNTER.catchCost,
    });
    expect(body.creature).toMatchObject({ speciesId: spawn?.speciesId, ownerId: USER });
    expect(body.creature?.stats).toEqual(
      rollCaughtStats(
        catchSeed(GAME_SEED, USER, denKey, encounterSlot(START)),
        spawn?.speciesId ?? "bognewt",
      ),
    );
    expect(await ctx.repository.listCreatures(USER)).toHaveLength(1);

    const dex = (await (await ctx.request("/me/dex")).json()) as {
      species: Array<{ speciesId: string; seen: boolean; caught: boolean; timesCaught: number }>;
      seen: number;
      caught: number;
      total: number;
    };
    expect(dex.total).toBe(50);
    expect(dex.caught).toBe(1);
    expect(dex.species.find((s) => s.speciesId === spawn?.speciesId)).toMatchObject({
      seen: true,
      caught: true,
      timesCaught: 1,
    });
  });

  it("stores the genome the server recomputed, never one the client sends (ADR-0038)", async () => {
    const ctx = setup();
    await signedUp(ctx);
    const { denKey, spawn } = findDen(START, { spawn: true, caught: true });
    const forged = { ...(spawn as WildSpawn).genome, shiny: true, body: "aurora-stag" };
    const res = await ctx.catchAt({ denKey, genome: forged, speciesId: "aurora-stag" });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      speciesId: string;
      genome: unknown;
      creature: { speciesId: string; genome: unknown } | null;
    };
    const expected = (spawn as WildSpawn).genome;
    expect(validateGenome(expected)).toEqual([]);
    expect(body.speciesId).toBe(expected.body);
    expect(body.genome).toEqual(expected);
    expect(body.creature).toMatchObject({ speciesId: expected.body, genome: expected });
    const [stored] = await ctx.repository.listCreatures(USER);
    expect(stored?.genome).toEqual(expected);
    expect(stored?.speciesId).toBe(expected.body);
    // /me serves it back for the side panel to draw.
    const me = (await (await ctx.request("/me")).json()) as {
      creatures: Array<{ genome?: unknown }>;
    };
    expect(me.creatures[0]?.genome).toEqual(expected);
  });

  it("counts a caught base species in the 50-entry dex, alongside founder species", async () => {
    const ctx = setup();
    await signedUp(ctx);
    await ctx.repository.hatchStarter(USER, "bognewt", { vigor: 6, bite: 4, guard: 4, wits: 4 }, 0);
    const { denKey, spawn } = findDen(START, { spawn: true, caught: true });
    await ctx.catchAt({ denKey });
    const dex = (await (await ctx.request("/me/dex")).json()) as {
      species: Array<{ speciesId: string; caught: boolean }>;
      caught: number;
      total: number;
    };
    expect(dex.species.map((s) => s.speciesId)).toEqual(DEX_SPECIES_IDS);
    const caught = dex.species.filter((s) => s.caught).map((s) => s.speciesId);
    expect(caught).toContain("bognewt");
    expect(caught).toContain(spawn?.speciesId);
    expect(dex.caught).toBe(new Set(["bognewt", spawn?.speciesId]).size);
  });

  it("records an escape as seen, costs energy and adds no creature", async () => {
    const ctx = setup();
    const profile = await signedUp(ctx);
    const { denKey, spawn } = findDen(START, { spawn: true, caught: false });
    const res = await ctx.catchAt({ denKey });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ outcome: "escaped", creature: null });
    expect(profile?.energy).toBe(11);
    expect(await ctx.repository.listCreatures(USER)).toHaveLength(0);
    const dex = (await (await ctx.request("/me/dex")).json()) as {
      species: Array<{ speciesId: string; seen: boolean; caught: boolean }>;
    };
    expect(dex.species.find((s) => s.speciesId === spawn?.speciesId)).toMatchObject({
      seen: true,
      caught: false,
    });
  });

  it("allows one attempt per spawn per player", async () => {
    const ctx = setup();
    const profile = await signedUp(ctx);
    const { denKey } = findDen(START, { spawn: true, caught: false });
    expect((await ctx.catchAt({ denKey })).status).toBe(200);
    const again = await ctx.catchAt({ denKey });
    expect(again.status).toBe(409);
    expect(((await again.json()) as { error: { code: string } }).error.code).toBe(
      "already_attempted",
    );
    expect(profile?.energy).toBe(11);
  });

  it("refuses without energy and lets the player retry once it regenerates", async () => {
    const ctx = setup();
    const profile = await signedUp(ctx);
    if (profile) {
      profile.energy = 0;
      profile.energyUpdatedAt = new Date(START).toISOString();
    }
    const { denKey } = findDen(START + 20 * 60 * 1000, { spawn: true });
    // Same slot: 12:10 and 12:30 are both in the 12:00 hour.
    const res = await ctx.catchAt({ denKey });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe(
      "insufficient_energy",
    );
    ctx.setNow(START + 20 * 60 * 1000);
    expect((await ctx.catchAt({ denKey })).status).toBe(200);
  });

  it("honours the previous slot only during the grace period after the hour", async () => {
    const ctx = setup();
    await signedUp(ctx);
    const { denKey } = findDen(START, { spawn: true, caught: true });
    const prevSlot = encounterSlot(START);
    const nextHour = slotStartMs(prevSlot + 1);

    ctx.setNow(nextHour + ENCOUNTER.graceMs + 1);
    const late = await ctx.catchAt({ denKey, slot: prevSlot });
    expect(late.status).toBe(404);

    ctx.setNow(nextHour + 30_000);
    const res = await ctx.catchAt({ denKey, slot: prevSlot });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ outcome: "caught", slot: prevSlot });
    // A future slot is never claimable.
    expect((await ctx.catchAt({ denKey, slot: prevSlot + 2 })).status).toBe(404);
  });

  it("recomputes the spawn per player: another player's spawn is not mine", async () => {
    const ctx = setup();
    await signedUp(ctx);
    await signedUp(ctx, "user-2");
    const denKey = CURATED.find(
      (key) => !spawnAt(key, START, USER) && spawnAt(key, START, "user-2"),
    );
    expect(denKey).toBeDefined();
    expect((await ctx.catchAt({ denKey })).status).toBe(404);
    expect((await ctx.catchAt({ denKey }, "token-other")).status).toBe(200);
  });

  it("catches on a verified wild site; the attempt row keeps only a biome and a 16-bit bucket", async () => {
    const ctx = setup();
    await signedUp(ctx);
    const { denKey: siteKey, spawn } = findDen(START, { spawn: true, wild: true });
    const site = SITE_BY_KEY.get(siteKey) as string;
    const res = await ctx.catchAt({ site });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { outcome: string; speciesId: string; denKey: string };
    expect(["caught", "escaped"]).toContain(body.outcome);
    expect(body.speciesId).toBe(spawn?.speciesId);
    // The response carries the secret-peppered den key for the device to cache.
    expect(body.denKey).toBe(await secretWildDenKey(PEPPER, site));
    const stored = ctx.repository.encounterAttempts[0]?.denKey ?? "";
    expect(stored).toMatch(/^wilds:jungle:[0-9a-f]{4}$/);
    expect(stored).not.toContain("retro");
    expect(body.denKey).not.toContain("retro");
  });

  it("refuses a wild site that does not resolve, spending nothing", async () => {
    const ctx = setup();
    const profile = await signedUp(ctx);
    const res = await ctx.catchAt({ site: "no-such-site-farm.net" });
    expect(res.status).toBe(422);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("site_unverified");
    expect(profile?.energy).toBe(12);
    expect(ctx.repository.encounterAttempts).toHaveLength(0);
  });

  it("enforces the daily attempt cap", async () => {
    const ctx = setup();
    const profile = await signedUp(ctx);
    const dens = WILD_SITES.filter((entry) => spawnAt(entry.siteKey, START)).map(
      (entry) => entry.site,
    );
    expect(dens.length).toBeGreaterThan(ENCOUNTER.dailyAttemptCap);
    for (let i = 0; i < ENCOUNTER.dailyAttemptCap; i++) {
      if (profile) {
        profile.energy = 12;
      }
      expect((await ctx.catchAt({ site: dens[i] })).status).toBe(200);
    }
    const res = await ctx.catchAt({ site: dens[ENCOUNTER.dailyAttemptCap] });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("catch_cap");
  });

  it("refuses when the roster is full and never removes a creature", async () => {
    const ctx = setup();
    await signedUp(ctx);
    for (let i = 0; i < ENCOUNTER.rosterCap; i++) {
      ctx.repository.creatures.push({
        id: crypto.randomUUID(),
        ownerId: USER,
        speciesId: "bognewt",
        stats: { vigor: 1, bite: 1, guard: 1, wits: 1 },
        care: 0,
        careDay: null,
        status: "home",
        koUntil: null,
        createdAt: new Date(START).toISOString(),
      });
    }
    const { denKey } = findDen(START, { spawn: true });
    const res = await ctx.catchAt({ denKey });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("roster_full");
    expect(await ctx.repository.listCreatures(USER)).toHaveLength(ENCOUNTER.rosterCap);
  });

  it("requires a profile", async () => {
    const ctx = setup();
    const { denKey } = findDen(START, { spawn: true });
    const res = await ctx.catchAt({ denKey });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("profile_required");
  });

  it("is rate limited per account with Retry-After, like every action", async () => {
    const ctx = setup({ rateLimited: true });
    await signedUp(ctx);
    const { denKey } = findDen(START, { spawn: true });
    const res = await ctx.catchAt({ denKey });
    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toBe("17");
    expect(ctx.repository.encounterAttempts).toHaveLength(0);
    expect((await ctx.request("/me/dex")).status).toBe(429);
    expect(ctx.limiterCalls()).toBe(2);
  });
});

describe("catch verification against the World Pulse (ADR-0034)", () => {
  it("re-derives the spawn from the stored pulse: a v1 (pre-pulse) spawn is not enough", async () => {
    const ctx = setup();
    await signedUp(ctx);
    const denKey = CURATED.find((key) => v1SpawnAt(key, START) && !spawnAt(key, START));
    expect(denKey).toBeDefined();
    const res = await ctx.catchAt({ denKey });
    expect(res.status).toBe(404);
    expect(ctx.repository.encounterAttempts).toHaveLength(0);
  });

  it("verifies a grace-period claim against the previous hour's stored pulse", async () => {
    const ctx = setup();
    await signedUp(ctx);
    const { denKey, spawn } = findDen(START, { spawn: true, caught: true });
    const slot = encounterSlot(START);
    ctx.setNow(slotStartMs(slot + 1) + 10_000);
    const res = await ctx.catchAt({ denKey, slot });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ slot, speciesId: spawn?.speciesId });
    expect(ctx.repository.getPulseCalls).toBe(1);
    expect(ctx.repository.encounterAttempts[0]?.slotStart).toBe(slotStartMs(slot));
  });

  it("refuses a claim whose hour has no stored pulse, spending nothing", async () => {
    const ctx = setup();
    const profile = await signedUp(ctx);
    const { denKey } = findDen(START, { spawn: true });
    const slot = encounterSlot(START);
    ctx.repository.pulses.delete(slot);
    ctx.setNow(slotStartMs(slot + 1) + 10_000);
    const res = await ctx.catchAt({ denKey, slot });
    expect(res.status).toBe(404);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("no_spawn");
    expect(profile?.energy).toBe(12);
  });

  it("writes the current hour's pulse when the cron has not yet, and uses it", async () => {
    const ctx = setup();
    await signedUp(ctx);
    const later = START + 10 * HOUR; // no fixture pulse this far ahead
    ctx.setNow(later);
    const res = await ctx.catchAt({ denKey: "github.com" });
    const stored = ctx.repository.pulses.get(encounterSlot(later));
    expect(stored).toBeDefined();
    const expected = stored
      ? rollWorldSpawn({ playerId: USER, denKey: "github.com", biome: "caverns", pulse: stored })
      : null;
    expect(res.status).toBe(expected ? 200 : 404);
  });
});

describe("GET /me/dex", () => {
  it("lists all species, counting the starter as caught", async () => {
    const ctx = setup();
    await signedUp(ctx);
    await ctx.repository.hatchStarter(
      USER,
      "glowmoth",
      { vigor: 4, bite: 4, guard: 5, wits: 5 },
      0,
    );
    const res = await ctx.request("/me/dex");
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      species: Array<{ speciesId: string; seen: boolean; caught: boolean; owned: number }>;
      seen: number;
      caught: number;
      total: number;
    };
    expect(body).toMatchObject({ seen: 1, caught: 1, total: 50 });
    expect(body.species.map((s) => s.speciesId).slice(0, 6)).toEqual([
      "bognewt",
      "gilded-magpie",
      "glowmoth",
      "reef-puffer",
      "canopy-howler",
      "highland-ibex",
    ]);
    expect(body.species[2]).toMatchObject({ seen: true, caught: true, owned: 1 });
    expect(body.species[0]).toMatchObject({ seen: false, caught: false, owned: 0 });
  });

  it("requires auth", async () => {
    const ctx = setup();
    expect((await ctx.request("/me/dex", {}, null)).status).toBe(401);
  });
});

describe("encounter time sanity", () => {
  it("uses one-hour slots", () => {
    expect(ENCOUNTER.slotMs).toBe(HOUR);
  });
});

describe("a fully KO'd team (ADR-0036)", () => {
  it("can still scout, catch, and read the dex; the new catch is healthy at once", async () => {
    const ctx = setup();
    await signedUp(ctx);
    await ctx.repository.pickTribe(USER, "mossborn");
    ctx.repository.creatures.push({
      id: crypto.randomUUID(),
      ownerId: USER,
      speciesId: "bognewt",
      stats: { vigor: 6, bite: 4, guard: 4, wits: 4 },
      care: 0,
      careDay: null,
      status: "ko",
      koUntil: new Date(START + 8 * HOUR).toISOString(),
      createdAt: new Date(START).toISOString(),
    });
    const { denKey } = findDen(START, { spawn: true, caught: true });

    const scout = await ctx.request("/scout", {
      method: "POST",
      body: JSON.stringify({ denKey }),
      headers: { "Content-Type": "application/json" },
    });
    expect(scout.status).toBe(200);

    const res = await ctx.catchAt({ denKey });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { outcome: string; creature: { status: string } };
    expect(body.outcome).toBe("caught");
    expect(body.creature.status).toBe("home");

    const dex = await ctx.request("/me/dex");
    expect(dex.status).toBe(200);
  });
});
