import { ENCOUNTER } from "@wildweb/shared";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app";
import type { CreatureRecord } from "../src/repository";
import { MemoryGameRepository, TEST_EXTENSION_ORIGIN } from "./helpers";

const HOUR = 60 * 60 * 1000;
const START = Date.UTC(2027, 0, 1, 12);
const USER = "user-1";
const OTHER = "user-2";

function setup(options: { rateLimited?: boolean } = {}) {
  let nowMs = START;
  const now = () => nowMs;
  const repository = new MemoryGameRepository(now);
  let limiterCalls = 0;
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
      consume: async () => {
        limiterCalls += 1;
        return options.rateLimited
          ? { allowed: false, retryAfterSeconds: 9 }
          : { allowed: true, retryAfterSeconds: 0 };
      },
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
    return { status: res.status, body, headers: res.headers };
  };
  const hatch = (eggId: unknown, token: string | null = "token-user") =>
    request("/eggs/hatch", { method: "POST", body: JSON.stringify({ eggId }) }, token);
  return {
    repository,
    request,
    hatch,
    setNow: (ms: number) => {
      nowMs = ms;
    },
    limiterCalls: () => limiterCalls,
  };
}

interface EggView {
  id: string;
  speciesId: string;
  hatchAt: string;
  bred: boolean;
}

async function signUp(ctx: ReturnType<typeof setup>, userId = USER) {
  await ctx.repository.createProfileIfMissing(userId, "Ada");
}

function addEgg(
  ctx: ReturnType<typeof setup>,
  options: {
    ownerId?: string;
    speciesId?: string;
    foundAt?: number;
    hatchAt?: string;
    genome?: unknown;
    training?: { genes?: string; temperament?: string; xp?: number } | null;
  } = {},
) {
  const foundAt = options.foundAt ?? START;
  const egg = {
    id: crypto.randomUUID(),
    ownerId: options.ownerId ?? USER,
    speciesId: options.speciesId ?? "bognewt",
    domain: "quest:d1",
    foundAt,
    hatchAt: options.hatchAt ?? new Date(foundAt + 24 * HOUR).toISOString(),
    genome: options.genome ?? null,
    training: options.training ?? null,
    hatchedAt: null as string | null,
  };
  ctx.repository.eggs.push(egg);
  return egg;
}

const codeOf = (res: { body: unknown }) => (res.body as { error: { code: string } }).error.code;

describe("GET /me eggs (ADR-0102)", () => {
  it("lists unhatched eggs with hatchAt and bred, and omits hatched ones", async () => {
    const ctx = setup();
    await signUp(ctx);
    const plain = addEgg(ctx, { foundAt: START - 2 * HOUR });
    const bred = addEgg(ctx, { foundAt: START - HOUR, genome: { v: "1", body: "bognewt" } });
    const done = addEgg(ctx, { foundAt: START - 30 * HOUR });
    done.hatchedAt = new Date(START - 5 * HOUR).toISOString();

    const res = await ctx.request("/me");
    expect(res.status).toBe(200);
    const body = res.body as { eggs: EggView[] };
    expect(body.eggs).toEqual([
      { id: plain.id, speciesId: "bognewt", hatchAt: plain.hatchAt, bred: false },
      { id: bred.id, speciesId: "bognewt", hatchAt: bred.hatchAt, bred: true },
    ]);
  });

  it("lists an empty egg list for a signed-in player without eggs", async () => {
    const ctx = setup();
    await signUp(ctx);
    const res = await ctx.request("/me");
    expect((res.body as { eggs: EggView[] }).eggs).toEqual([]);
  });
});

describe("POST /eggs/hatch (ADR-0102)", () => {
  it("requires auth, a valid egg id and is rate-limited", async () => {
    const ctx = setup();
    expect((await ctx.hatch(crypto.randomUUID(), null)).status).toBe(401);
    expect((await ctx.hatch("not-a-uuid")).status).toBe(400);
    expect((await ctx.request("/eggs/hatch", { method: "POST" })).status).toBe(400);

    const limited = setup({ rateLimited: true });
    await signUp(limited);
    const egg = addEgg(limited, { hatchAt: new Date(START - HOUR).toISOString() });
    const res = await limited.hatch(egg.id);
    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toBe("9");
    expect(limited.limiterCalls()).toBe(1);
  });

  it("hatches a ready egg into a level 1 creature with no energy cost", async () => {
    const ctx = setup();
    await signUp(ctx);
    const egg = addEgg(ctx, {
      foundAt: START - 24 * HOUR,
      hatchAt: new Date(START).toISOString(),
    });
    const energyBefore = ctx.repository.profiles.get(USER)?.energy;

    const res = await ctx.hatch(egg.id);
    expect(res.status).toBe(200);
    const body = res.body as { creature: CreatureRecord };
    expect(body.creature).toMatchObject({
      ownerId: USER,
      speciesId: "bognewt",
      status: "home",
      care: 0,
      xp: 0,
    });
    expect(ctx.repository.creatures.map((c) => c.id)).toContain(body.creature.id);
    expect(ctx.repository.profiles.get(USER)?.energy).toBe(energyBefore);
    expect(egg.hatchedAt).not.toBeNull();

    const me = await ctx.request("/me");
    expect((me.body as { eggs: EggView[] }).eggs).toEqual([]);
  });

  it("refuses an early egg, another player's egg, an unknown egg and a second hatch", async () => {
    const ctx = setup();
    await signUp(ctx);
    await signUp(ctx, OTHER);

    const early = addEgg(ctx, {
      foundAt: START,
      hatchAt: new Date(START + HOUR).toISOString(),
    });
    const tooEarly = await ctx.hatch(early.id);
    expect(tooEarly.status).toBe(409);
    expect(codeOf(tooEarly)).toBe("egg_not_ready");
    expect(early.hatchedAt).toBeNull();

    const theirs = addEgg(ctx, {
      ownerId: OTHER,
      hatchAt: new Date(START - HOUR).toISOString(),
    });
    const stolen = await ctx.hatch(theirs.id);
    expect(stolen.status).toBe(404);
    expect(codeOf(stolen)).toBe("egg_not_found");
    expect(theirs.hatchedAt).toBeNull();

    const unknown = await ctx.hatch(crypto.randomUUID());
    expect(unknown.status).toBe(404);
    expect(codeOf(unknown)).toBe("egg_not_found");

    const ready = addEgg(ctx, { hatchAt: new Date(START - HOUR).toISOString() });
    expect((await ctx.hatch(ready.id)).status).toBe(200);
    const again = await ctx.hatch(ready.id);
    expect(again.status).toBe(409);
    expect(codeOf(again)).toBe("egg_hatched");
    expect(ctx.repository.creatures).toHaveLength(1);
  });

  it("requires a profile and refuses hatching when the roster is full", async () => {
    const ctx = setup();
    const egg = addEgg(ctx, { hatchAt: new Date(START - HOUR).toISOString() });
    const noProfile = await ctx.hatch(egg.id);
    expect(noProfile.status).toBe(409);
    expect(codeOf(noProfile)).toBe("profile_required");

    await signUp(ctx);
    for (let i = 0; i < ENCOUNTER.rosterCap; i++) {
      ctx.repository.creatures.push({
        id: crypto.randomUUID(),
        ownerId: USER,
        speciesId: "bognewt",
        stats: { vigor: 6, bite: 4, guard: 4, wits: 4 },
        care: 0,
        careDay: null,
        status: "home",
        koUntil: null,
        createdAt: new Date(START).toISOString(),
      });
    }
    const full = await ctx.hatch(egg.id);
    expect(full.status).toBe(409);
    expect(codeOf(full)).toBe("roster_full");
    expect(egg.hatchedAt).toBeNull();
  });

  it("carries a bred egg's genome and training onto the hatched creature", async () => {
    const ctx = setup();
    await signUp(ctx);
    const genome = { v: "1", body: "bognewt" };
    const egg = addEgg(ctx, {
      hatchAt: new Date(START - HOUR).toISOString(),
      genome,
      training: { genes: "0123456", temperament: "bold" },
    });
    const res = await ctx.hatch(egg.id);
    expect(res.status).toBe(200);
    const creature = (res.body as { creature: CreatureRecord }).creature;
    expect(creature.genome).toEqual(genome);
    expect(creature.genes).toBe("0123456");
    expect(creature.temperament).toBe("bold");
    expect(creature.xp).toBe(0);
  });
});
