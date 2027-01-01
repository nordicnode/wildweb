import {
  type BiomeId,
  BLIGHT,
  blightCells,
  blightSurgeAt,
  cellBiome,
  decodeBlightGrid,
  LANDMARKS,
  type WorldPulse,
  worldHour,
} from "@wildweb/shared";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app";
import { MemoryGameRepository, TEST_EXTENSION_ORIGIN } from "./helpers";

const START = Date.UTC(2027, 0, 4, 0, 5);
const USER = "user-1";
const OTHER = "user-2";

/** A curated den key of each biome (any den of the biome proves the player acted there). */
const DEN_OF: Record<BiomeId, string> = Object.fromEntries(
  LANDMARKS.map((landmark) => [landmark.biome, landmark.domain]),
) as Record<BiomeId, string>;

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
          ? { userId: OTHER, displayName: "Bo" }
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
  const request = (
    path: string,
    init: { method?: string; body?: unknown; token?: string | null },
  ) => {
    const headers = new Headers({ "Content-Type": "application/json" });
    const token = init.token === undefined ? "token-user" : init.token;
    if (token) headers.set("Authorization", `Bearer ${token}`);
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
  return {
    repository,
    cleanse: (body: unknown, token?: string | null) =>
      request("/cleanse", { method: "POST", body, token: token ?? "token-user" }),
    status: (token?: string) => request("/blight", { token: token ?? "token-user" }),
    world: () => request("/world", { token: null }),
    setNow: (ms: number) => {
      nowMs = ms;
    },
    now,
    limiterCalls: () => limiterCalls,
  };
}

async function currentPulse(ctx: ReturnType<typeof setup>): Promise<WorldPulse> {
  const body = (await (await ctx.world()).json()) as { pulse: WorldPulse };
  return body.pulse;
}

async function ready(ctx: ReturnType<typeof setup>) {
  await ctx.repository.createProfileIfMissing(USER, "Ada");
  await ctx.repository.createProfileIfMissing(OTHER, "Bo");
  const pulse = await currentPulse(ctx);
  const grid = decodeBlightGrid(pulse.state.blight?.grid) as Uint8Array;
  const heartCells = new Set(pulse.state.blight?.hearts.map((h) => h.cell));
  const land = blightCells().land;
  const blighted = land.find((c) => grid[c] === 1 && !heartCells.has(c)) as number;
  const clean = land.find((c) => grid[c] === 0) as number;
  return { pulse, grid, blighted, clean };
}

describe("GET /world with the Blight", () => {
  it("carries the grid and hearts in a small payload", async () => {
    const ctx = setup();
    const res = await ctx.world();
    const text = await res.text();
    const body = JSON.parse(text) as { pulse: WorldPulse };
    const blight = body.pulse.state.blight;
    expect(blight).toBeDefined();
    expect(decodeBlightGrid(blight?.grid)).not.toBeNull();
    expect(blight?.hearts.length).toBeGreaterThanOrEqual(1);
    // Payload budget: the whole /world body, Blight included, stays under 1.2 KB.
    expect(new TextEncoder().encode(text).length).toBeLessThan(1200);
  });
});

describe("POST /cleanse", () => {
  it("requires sign-in and goes through the rate limiter", async () => {
    const ctx = setup();
    expect((await ctx.cleanse({ heart: 1 }, "nope")).status).toBe(401);
    const limited = setup({ rateLimited: true });
    await limited.repository.createProfileIfMissing(USER, "Ada");
    const res = await limited.cleanse({ heart: 1 });
    expect(res.status).toBe(429);
    expect(limited.limiterCalls()).toBe(1);
  });

  it("validates the intent before touching the database", async () => {
    const ctx = setup();
    const { blighted } = await ready(ctx);
    const biome = cellBiome(blighted) as BiomeId;
    for (const body of [
      {},
      { cell: blighted, heart: 1 },
      { cell: -1, denKey: DEN_OF[biome] },
      { cell: 2560 },
      { heart: 0 },
      { heart: "1" },
    ]) {
      const res = await ctx.cleanse(body);
      expect(res.status, JSON.stringify(body)).toBe(400);
    }
    // A cell needs a den key, and the key must be of the cell's biome.
    expect(
      ((await (await ctx.cleanse({ cell: blighted })).json()) as { error: { code: string } }).error
        .code,
    ).toBe("invalid_domain");
    expect((await ctx.cleanse({ cell: blighted, denKey: "not-a-site.invalid" })).status).toBe(400);
    const other = (["swamp", "bazaar", "caverns", "reef", "jungle", "highlands"] as BiomeId[]).find(
      (b) => b !== biome,
    ) as BiomeId;
    const wrong = await ctx.cleanse({ cell: blighted, denKey: DEN_OF[other] });
    expect(wrong.status).toBe(409);
    expect(((await wrong.json()) as { error: { code: string } }).error.code).toBe("wrong_biome");
  });

  it("refuses clean and sea cells", async () => {
    const ctx = setup();
    const { clean } = await ready(ctx);
    const res = await ctx.cleanse({ cell: clean, denKey: DEN_OF[cellBiome(clean) as BiomeId] });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("not_blighted");
    const sea = await ctx.cleanse({ cell: 0, denKey: DEN_OF.swamp });
    expect(((await sea.json()) as { error: { code: string } }).error.code).toBe("not_blighted");
  });

  it("adds points until the cell clears at the next pulse, 2 energy each, throttled", async () => {
    const ctx = setup();
    const { blighted } = await ready(ctx);
    const denKey = DEN_OF[cellBiome(blighted) as BiomeId];
    const first = await ctx.cleanse({ cell: blighted, denKey });
    expect(first.status).toBe(200);
    const body = (await first.json()) as Record<string, unknown>;
    expect(body).toMatchObject({
      outcome: "cleansed",
      cell: blighted,
      points: 1,
      needed: 3,
      energy: 10,
    });
    expect(body.clearsAt).toBe(Date.UTC(2027, 0, 4, 1));

    const fast = await ctx.cleanse({ cell: blighted, denKey });
    expect(fast.status).toBe(429);
    expect(fast.headers.get("Retry-After")).toBe("3");
    expect(((await fast.json()) as { error: { code: string } }).error.code).toBe(
      "cleanse_throttled",
    );

    expect((await ctx.cleanse({ cell: blighted, denKey }, "token-other")).status).toBe(200);
    ctx.setNow(START + 5000);
    const third = (await (await ctx.cleanse({ cell: blighted, denKey })).json()) as {
      points: number;
    };
    expect(third.points).toBe(3);
    ctx.setNow(START + 10_000);
    const more = await ctx.cleanse({ cell: blighted, denKey }, "token-other");
    expect(((await more.json()) as { error: { code: string } }).error.code).toBe("cell_cleansing");

    ctx.setNow(START + 60 * 60 * 1000);
    const next = await currentPulse(ctx);
    expect((decodeBlightGrid(next.state.blight?.grid) as Uint8Array)[blighted]).toBe(0);
  });

  it("refuses a heart's own cell: strike the heart instead", async () => {
    const ctx = setup();
    const { pulse } = await ready(ctx);
    const heart = pulse.state.blight?.hearts[0];
    const res = await ctx.cleanse({
      cell: heart?.cell,
      denKey: DEN_OF[cellBiome(heart?.cell ?? 0) as BiomeId],
    });
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("heart_cell");
  });

  it("strikes hearts from anywhere, rewards everyone who helped when one breaks", async () => {
    const ctx = setup();
    const { pulse } = await ready(ctx);
    const heart = pulse.state.blight?.hearts[0] as { id: number; maxHp: number };
    const record = ctx.repository.hearts.find((h) => h.id === heart.id);
    if (!record) throw new Error("heart missing");
    record.hp = BLIGHT.heartDamage * 2 - 3;

    const a = (await (await ctx.cleanse({ heart: heart.id })).json()) as Record<string, unknown>;
    expect(a).toMatchObject({
      outcome: "struck",
      damage: BLIGHT.heartDamage,
      rewarded: 0,
      reward: null,
    });
    const b = (await (await ctx.cleanse({ heart: heart.id }, "token-other")).json()) as Record<
      string,
      unknown
    >;
    expect(b).toMatchObject({ outcome: "struck", damage: BLIGHT.heartDamage - 3, rewarded: 2 });
    expect((b.heart as { hp: number }).hp).toBe(0);
    expect(b.reward).toEqual({ eggSpeciesId: expect.any(String), energyRefill: true });
    expect(ctx.repository.eggs.map((e) => e.ownerId).sort()).toEqual([USER, OTHER]);

    ctx.setNow(START + 5000);
    const gone = await ctx.cleanse({ heart: heart.id });
    expect(((await gone.json()) as { error: { code: string } }).error.code).toBe("heart_gone");

    const status = (await (await ctx.status()).json()) as {
      hearts: Array<{ id: number; myDamage: number; rewarded: boolean; hp: number }>;
      me: { cleanses: number; heartDamage: number };
      coverage: { cells: number; land: number; pct: number };
      surge: {
        active: boolean;
        weekHour: number;
        hoursUntil: number;
        hoursLeft: number;
        spreadPct: number;
      };
    };
    expect(status.hearts.find((h) => h.id === heart.id)).toMatchObject({
      hp: 0,
      myDamage: BLIGHT.heartDamage,
      rewarded: true,
    });
    expect(status.me).toMatchObject({ cleanses: 1, heartDamage: BLIGHT.heartDamage });
    expect(status.coverage.land).toBe(blightCells().land.length);
    expect(status.coverage.cells).toBe(pulse.state.blight?.cells);
    expect(status.surge).toEqual(blightSurgeAt(worldHour(START)));
  });

  it("refuses without energy and spends nothing", async () => {
    const ctx = setup();
    const { pulse } = await ready(ctx);
    const profile = ctx.repository.profiles.get(USER);
    if (!profile) throw new Error("profile");
    profile.energy = 1;
    profile.energyUpdatedAt = new Date(START).toISOString();
    const res = await ctx.cleanse({ heart: pulse.state.blight?.hearts[0]?.id });
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe(
      "insufficient_energy",
    );
    expect(ctx.repository.hearts[0]?.hp).toBe(ctx.repository.hearts[0]?.maxHp);
  });
});
