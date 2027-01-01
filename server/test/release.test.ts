import {
  DOMAIN_BIOMES,
  founderGenome,
  lookupBiome,
  RELEASE,
  releaseShells,
  type WorldPulse,
  weatherBlock,
} from "@wildweb/shared";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app";
import type { CreatureRecord } from "../src/repository";
import { MemoryGameRepository, TEST_EXTENSION_ORIGIN } from "./helpers";

const HOUR = 60 * 60 * 1000;
const START = Date.UTC(2027, 0, 1, 12, 10);
const USER = "user-1";
const OTHER = "user-2";
const SITE = Object.keys(DOMAIN_BIOMES).sort()[0] as string;
const BIOME = lookupBiome(SITE) as NonNullable<ReturnType<typeof lookupBiome>>;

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

function setup(options: { rateLimited?: boolean } = {}) {
  const nowMs = START;
  const now = () => nowMs;
  const repository = new MemoryGameRepository(now);
  const pulse = fixturePulse(Math.floor(START / HOUR));
  repository.pulses.set(pulse.hour, pulse);
  const app = createApp({
    tokenVerifier: async (token) =>
      token === "token-user"
        ? { userId: USER, displayName: "Ada" }
        : token === "token-other"
          ? { userId: OTHER, displayName: null }
          : null,
    repository,
    logger: { info: () => {}, warn: () => {}, error: () => {} },
    now,
    rateLimiter: {
      consume: async () =>
        options.rateLimited
          ? { allowed: false, retryAfterSeconds: 11 }
          : { allowed: true, retryAfterSeconds: 0 },
    },
  });
  const env = { EXTENSION_ORIGIN: TEST_EXTENSION_ORIGIN };
  const request = async (
    path: string,
    init: RequestInit = {},
    token: string | null = "token-user",
  ) => {
    const headers = new Headers(init.headers);
    if (token) headers.set("Authorization", `Bearer ${token}`);
    if (init.body !== undefined) headers.set("Content-Type", "application/json");
    const res = await app.request(path, { ...init, headers }, env);
    const text = await res.text();
    let body: unknown = null;
    try {
      body = JSON.parse(text);
    } catch {
      body = null;
    }
    return { status: res.status, body, headers: res.headers, text };
  };
  const release = (body: unknown, token: string | null = "token-user") =>
    request("/creatures/release", { method: "POST", body: JSON.stringify(body) }, token);
  return { repository, request, release, pulse };
}

async function signUp(ctx: ReturnType<typeof setup>, userId = USER) {
  await ctx.repository.createProfileIfMissing(userId, "Ada");
}

function addCreature(
  ctx: ReturnType<typeof setup>,
  options: {
    ownerId?: string;
    speciesId?: string;
    isStarter?: boolean;
    status?: CreatureRecord["status"];
    shiny?: boolean;
    ownedHoursAgo?: number;
  } = {},
): CreatureRecord {
  const genome = options.shiny
    ? { ...founderGenome(options.speciesId ?? "bognewt"), shiny: true }
    : undefined;
  const creature: CreatureRecord = {
    id: crypto.randomUUID(),
    ownerId: options.ownerId ?? USER,
    speciesId: options.speciesId ?? "bognewt",
    stats: { vigor: 5, bite: 5, guard: 4, wits: 4 },
    care: 0,
    careDay: null,
    status: options.status ?? "home",
    koUntil: null,
    createdAt: new Date(START - (options.ownedHoursAgo ?? 48) * HOUR).toISOString(),
    ...(options.isStarter ? { isStarter: true } : {}),
    ...(genome ? { genome } : {}),
  };
  ctx.repository.creatures.push(creature);
  return creature;
}

const codeOf = (res: { body: unknown }) => (res.body as { error: { code: string } }).error.code;

describe("POST /creatures/release (ADR-0167)", () => {
  it("releases one duplicate: creature gone, Shells paid, abundance raised in the player's biome", async () => {
    const ctx = setup();
    await signUp(ctx);
    const a = addCreature(ctx);
    const b = addCreature(ctx);
    const res = await ctx.release({ creatureId: a.id, site: SITE });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      outcome: "released",
      speciesId: "bognewt",
      biome: BIOME,
      shellsAwarded: RELEASE.shells,
      shells: RELEASE.shells,
      abundanceBefore: 1000,
      abundanceAfter: 1000 + RELEASE.abundanceGain,
    });
    expect(ctx.repository.creatures.map((c) => c.id)).toEqual([b.id]);
    expect(ctx.repository.profiles.get(USER)?.shells).toBe(RELEASE.shells);
    expect(ctx.repository.creatureReleases).toHaveLength(1);
    expect(ctx.pulse.state.abundance?.[BIOME]?.bognewt).toBe(1000 + RELEASE.abundanceGain);
    // Privacy (ADR-0043): the site the player named never comes back.
    expect(res.text).not.toContain(SITE);
  });

  it("pays nothing for a creature owned less than a day, and still releases it", async () => {
    const ctx = setup();
    await signUp(ctx);
    const today = addCreature(ctx, { ownedHoursAgo: 1 });
    const other = addCreature(ctx);
    const res = await ctx.release({ creatureId: today.id, site: SITE });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ outcome: "released", shellsAwarded: 0, shells: 0 });
    expect(ctx.repository.creatures.map((c) => c.id)).toEqual([other.id]);
  });

  it("counts one abundance raise per player per biome per pulse hour", async () => {
    const ctx = setup();
    await signUp(ctx);
    const first = addCreature(ctx);
    const second = addCreature(ctx);
    addCreature(ctx);
    await ctx.release({ creatureId: first.id, site: SITE });
    expect(ctx.pulse.state.abundance?.[BIOME]?.bognewt).toBe(1000 + RELEASE.abundanceGain);
    const again = await ctx.release({ creatureId: second.id, site: SITE });
    expect(again.status).toBe(200);
    expect(ctx.pulse.state.abundance?.[BIOME]?.bognewt).toBe(1000 + RELEASE.abundanceGain);
  });

  it("pays the variant bonus when the creature shows a variant", async () => {
    const ctx = setup();
    await signUp(ctx);
    addCreature(ctx);
    const shiny = addCreature(ctx, { shiny: true });
    const res = await ctx.release({ creatureId: shiny.id, site: SITE });
    expect(res.status).toBe(200);
    expect((res.body as { shellsAwarded: number }).shellsAwarded).toBe(releaseShells(true));
  });

  it("requires auth, a creature id, a resolvable site and the rate limit", async () => {
    const ctx = setup();
    await signUp(ctx);
    const a = addCreature(ctx);
    addCreature(ctx);
    expect((await ctx.release({ creatureId: a.id, site: SITE }, null)).status).toBe(401);
    expect((await ctx.release({ creatureId: "nope", site: SITE })).status).toBe(400);
    expect((await ctx.release({ creatureId: a.id })).status).toBe(400);
    const limited = setup({ rateLimited: true });
    await signUp(limited);
    const x = addCreature(limited);
    addCreature(limited);
    const res = await limited.release({ creatureId: x.id, site: SITE });
    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toBe("11");
  });

  it("refuses the starter, the last of a species, a posted creature and someone else's creature", async () => {
    const ctx = setup();
    await signUp(ctx);
    const starter = addCreature(ctx, { isStarter: true });
    const extra = addCreature(ctx);
    const starterRes = await ctx.release({ creatureId: starter.id, site: SITE });
    expect(starterRes.status).toBe(409);
    expect(codeOf(starterRes)).toBe("starter_protected");

    const last = addCreature(ctx, { ownerId: OTHER });
    const lastRes = await ctx.release({ creatureId: last.id, site: SITE });
    expect(lastRes.status).toBe(404);
    expect(codeOf(lastRes)).toBe("creature_not_found");

    const posted = addCreature(ctx);
    ctx.repository.denGuards.push({
      denDomain: SITE,
      creatureId: posted.id,
      playerId: USER,
      speciesId: posted.speciesId,
      guardStat: 4,
      postedAt: new Date(START).toISOString(),
    });
    const postedRes = await ctx.release({ creatureId: posted.id, site: SITE });
    expect(postedRes.status).toBe(409);
    expect(codeOf(postedRes)).toBe("creature_posted");

    // The starter's species has a duplicate, but a lone species is protected on the other account.
    await signUp(ctx, OTHER);
    const otherOnly = addCreature(ctx, { ownerId: OTHER, speciesId: "glowmoth" });
    const lastRes2 = await ctx.release({ creatureId: otherOnly.id, site: SITE }, "token-other");
    expect(lastRes2.status).toBe(409);
    expect(codeOf(lastRes2)).toBe("last_of_species");
    expect(ctx.repository.creatures.some((c) => c.id === extra.id)).toBe(true);
  });

  it("caps releases per player per UTC day", async () => {
    const ctx = setup();
    await signUp(ctx);
    const ids = Array.from({ length: RELEASE.dailyCap + 4 }, () => addCreature(ctx).id);
    for (let i = 0; i < RELEASE.dailyCap; i++) {
      const res = await ctx.release({ creatureId: ids[i], site: SITE });
      expect(res.status).toBe(200);
    }
    const capped = await ctx.release({ creatureId: ids[RELEASE.dailyCap], site: SITE });
    expect(capped.status).toBe(409);
    expect(codeOf(capped)).toBe("release_cap");
    expect(Number(capped.headers.get("Retry-After"))).toBeGreaterThan(0);
    const profile = ctx.repository.profiles.get(USER);
    expect(profile?.shells).toBe(RELEASE.dailyCap * RELEASE.shells);
  });
});
