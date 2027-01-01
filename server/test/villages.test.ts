import { LANDMARKS, type WorldPulse, worldHour } from "@wildweb/shared";
import { requestFor } from "@wildweb/shared/village-requests";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app";
import { attemptBucketKey } from "../src/wild-sites";
import { MemoryGameRepository, TEST_EXTENSION_ORIGIN } from "./helpers";

// Village requests and donations (living villages C9, ADR-0537/0538): POST
// /village/claim pays one request per village per day, at most 5 paid claims a
// day, spending delivery materials and never going negative; POST
// /village/donate caps Shells at 50 per player per day. Every request is
// derived from the pulse day seed and the den key, never a domain sent by the
// client.

const START = Date.UTC(2027, 0, 4, 12, 5);
const USER = "user-1";
const GAME_SEED = "wildweb-dev-seed";
const DAY_MS = 24 * 60 * 60 * 1000;
const TYPES = ["swamp", "bazaar", "caverns", "reef", "jungle", "highlands"] as const;

function landmarks(count: number) {
  const picked: Array<(typeof LANDMARKS)[number]> = [];
  for (const biome of TYPES) {
    const found = LANDMARKS.find(
      (landmark) => landmark.biome === biome && !picked.includes(landmark),
    );
    if (found) {
      picked.push(found);
    }
    if (picked.length >= count) {
      break;
    }
  }
  return picked.slice(0, count);
}

function setup() {
  let nowMs = START;
  const repository = new MemoryGameRepository(() => nowMs);
  // Pin the day's pulse seed so the day's request family is deterministic.
  const seed = "1a".repeat(16);
  const hour = worldHour(START);
  repository.pulses.set(hour, {
    hour,
    seed,
    state: {
      v: 1,
      weather: { block: 0, seed, prev: seed },
      day: { index: Math.floor(hour / 24), seed: "0f".repeat(16) },
      activity: { attempts: 0, catches: 0 },
    },
  });
  const logs: string[] = [];
  const app = createApp({
    tokenVerifier: async (token) =>
      token === "token-user" ? { userId: USER, displayName: "Ada" } : null,
    repository,
    logger: {
      info: (event, fields) => logs.push(JSON.stringify([event, fields])),
      warn: (event, fields) => logs.push(JSON.stringify([event, fields])),
      error: (event, fields) => logs.push(JSON.stringify([event, fields])),
    },
    now: () => nowMs,
    gameSeed: GAME_SEED,
    rateLimiter: { consume: async () => ({ allowed: true, retryAfterSeconds: 0 }) },
  });
  const env = { EXTENSION_ORIGIN: TEST_EXTENSION_ORIGIN };
  const request = (path: string, body?: unknown) =>
    app.request(
      path,
      {
        method: body === undefined ? "GET" : "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer token-user",
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      },
      env,
    );
  const world = async (): Promise<string> => {
    const res = await request("/world");
    const body = (await res.json()) as { pulse: WorldPulse };
    return body.pulse.state.day.seed;
  };
  return {
    logs,
    repository,
    setNow: (ms: number) => {
      nowMs = ms;
    },
    now: () => nowMs,
    world,
    claim: (body: unknown) => request("/village/claim", body),
    donate: (body: unknown) => request("/village/donate", body),
  };
}

/** Makes today's request at a curated den satisfiable in the memory repo. */
async function prepareClaim(
  ctx: ReturnType<typeof setup>,
  daySeed: string,
  landmark: (typeof LANDMARKS)[number],
) {
  const req = requestFor(daySeed, landmark.domain, landmark.biome);
  const bucket = await attemptBucketKey(GAME_SEED, landmark.domain, landmark.biome);
  if (req.kind === "delivery") {
    const held = ctx.repository.materialInventory.get(USER) ?? new Map<string, number>();
    ctx.repository.materialInventory.set(USER, held);
    held.set(req.material, (held.get(req.material) ?? 0) + req.materialCount);
  } else if (req.kind === "show") {
    const profile = ctx.repository.profiles.get(USER);
    expect(profile).toBeDefined();
    ctx.repository.creatures.push({
      id: crypto.randomUUID(),
      ownerId: USER,
      speciesId: req.speciesId,
      stats: { vigor: 3, bite: 2, guard: 2, wits: 1, speed: 2, spirit: 2, luck: 2 } as never,
      care: 0,
      careDay: null,
      status: "home",
      koUntil: null,
      createdAt: new Date(ctx.now()).toISOString(),
    });
  } else {
    ctx.repository.encounterAttempts.push({
      playerId: USER,
      denKey: bucket,
      slotStart: ctx.now(),
      speciesId: req.speciesId,
      rarity: "common",
      caught: true,
      attemptedAt: ctx.now(),
    });
  }
  return { req, bucket };
}

describe("village requests and donations (ADR-0537/0538)", () => {
  it("pays one request per village per day and rejects a double claim", async () => {
    const ctx = setup();
    await ctx.repository.createProfileIfMissing(USER, "Ada");
    const daySeed = await ctx.world();
    const landmark = landmarks(1)[0] as (typeof LANDMARKS)[number];
    const { req } = await prepareClaim(ctx, daySeed, landmark);

    const first = await ctx.claim({
      site: landmark.domain,
      requestId: req.id,
      ...(req.kind === "show" ? { creatureId: ctx.repository.creatures.at(-1)?.id } : {}),
    });
    expect(first.status).toBe(200);
    const paid = (await first.json()) as {
      outcome: string;
      reward: { shells: number; renown: number };
      shells: number;
      claimsToday: number;
    };
    expect(paid.outcome).toBe("claimed");
    expect(paid.reward.shells).toBe(req.shells);
    expect(paid.reward.renown).toBe(5);
    expect(paid.shells).toBe(req.shells);
    expect(paid.claimsToday).toBe(1);

    const second = await ctx.claim({
      site: landmark.domain,
      requestId: req.id,
      ...(req.kind === "show" ? { creatureId: ctx.repository.creatures.at(-1)?.id } : {}),
    });
    expect(second.status).toBe(409);
    expect(((await second.json()) as { error: { code: string } }).error.code).toBe(
      "already_helped",
    );
  });

  it("caps paid requests at five a day across villages", async () => {
    const ctx = setup();
    await ctx.repository.createProfileIfMissing(USER, "Ada");
    const daySeed = await ctx.world();
    const chosen = landmarks(6);
    expect(chosen.length).toBeGreaterThanOrEqual(6);
    for (let i = 0; i < 5; i++) {
      const landmark = chosen[i] as (typeof LANDMARKS)[number];
      const { req } = await prepareClaim(ctx, daySeed, landmark);
      const res = await ctx.claim({
        site: landmark.domain,
        requestId: req.id,
        ...(req.kind === "show" ? { creatureId: ctx.repository.creatures.at(-1)?.id } : {}),
      });
      expect(res.status).toBe(200);
    }
    const sixthLandmark = chosen[5] as (typeof LANDMARKS)[number];
    const sixth = await prepareClaim(ctx, daySeed, sixthLandmark);
    const denied = await ctx.claim({
      site: sixthLandmark.domain,
      requestId: sixth.req.id,
      ...(sixth.req.kind === "show" ? { creatureId: ctx.repository.creatures.at(-1)?.id } : {}),
    });
    expect(denied.status).toBe(409);
    expect(((await denied.json()) as { error: { code: string } }).error.code).toBe("daily_limit");
    // A new UTC day opens five more.
    ctx.setNow(START + DAY_MS);
    const nextSeed = await ctx.world();
    const { req } = await prepareClaim(ctx, nextSeed, sixthLandmark);
    const next = await ctx.claim({
      site: sixthLandmark.domain,
      requestId: req.id,
      ...(req.kind === "show" ? { creatureId: ctx.repository.creatures.at(-1)?.id } : {}),
    });
    expect(next.status).toBe(200);
  });

  it("rejects a request id that does not match today's village request", async () => {
    const ctx = setup();
    await ctx.repository.createProfileIfMissing(USER, "Ada");
    await ctx.world();
    const landmark = landmarks(1)[0] as (typeof LANDMARKS)[number];
    const res = await ctx.claim({ site: landmark.domain, requestId: "wrong-request" });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("request_changed");
  });

  it("spends delivery materials and never lets them go negative", async () => {
    const ctx = setup();
    await ctx.repository.createProfileIfMissing(USER, "Ada");
    const daySeed = await ctx.world();
    const delivery = LANDMARKS.map((landmark) => ({
      landmark,
      req: requestFor(daySeed, landmark.domain, landmark.biome),
    })).find((entry) => entry.req.kind === "delivery");
    if (!delivery || delivery.req.kind !== "delivery") {
      return;
    }
    const { landmark, req } = delivery;
    const bucket = await attemptBucketKey(GAME_SEED, landmark.domain, landmark.biome);
    expect(bucket).toMatch(/^wilds:[a-z]+:[0-9a-f]{4}$/);
    // One material short: refused, nothing spent, no claim row.
    const held = new Map([[req.material, req.materialCount - 1]]);
    ctx.repository.materialInventory.set(USER, held);
    const short = await ctx.claim({ site: landmark.domain, requestId: req.id });
    expect(short.status).toBe(409);
    expect(((await short.json()) as { error: { code: string } }).error.code).toBe(
      "materials_missing",
    );
    expect(held.get(req.material)).toBe(req.materialCount - 1);
    expect(ctx.repository.villageClaims.length).toBe(0);
    expect(ctx.repository.profiles.get(USER)?.shells).toBe(0);

    // Exact materials: claimed, materials drop to zero, one speciality comes back.
    held.set(req.material, req.materialCount);
    const ok = await ctx.claim({ site: landmark.domain, requestId: req.id });
    expect(ok.status).toBe(200);
    if (req.bonusMaterial === req.material) {
      expect(held.get(req.material)).toBe(1);
    } else {
      expect(held.get(req.material)).toBe(0);
      expect(held.get(req.bonusMaterial) ?? 0).toBeGreaterThanOrEqual(1);
    }
    expect(held.get(req.material)).toBeGreaterThanOrEqual(0);
  });

  it("caps donations at 50 Shells per player per day and refuses a short purse", async () => {
    const ctx = setup();
    const profile = await ctx.repository.createProfileIfMissing(USER, "Ada");
    profile.shells = 100;
    await ctx.world();
    const landmark = landmarks(1)[0] as (typeof LANDMARKS)[number];

    const first = await ctx.donate({ site: landmark.domain, shells: 40 });
    expect(first.status).toBe(200);
    const paid = (await first.json()) as {
      outcome: string;
      spentShells: number;
      donatedToday: number;
      remaining: number;
      shells: number;
    };
    expect(paid).toMatchObject({
      outcome: "donated",
      spentShells: 40,
      donatedToday: 40,
      remaining: 10,
      shells: 60,
      pendingCredited: true,
    });
    // A chartered village key is passed to C7's pending prosperity (never a wild key).
    expect(ctx.repository.villagePendingD.get(landmark.domain)).toBe(40);

    // Asking for 20 more trims to the 10 Shells of room and hits the cap.
    const trimmed = await ctx.donate({ site: landmark.domain, shells: 20 });
    expect(trimmed.status).toBe(200);
    const second = (await trimmed.json()) as typeof paid;
    expect(second.spentShells).toBe(10);
    expect(second.remaining).toBe(0);
    expect(second.shells).toBe(50);
    expect(ctx.repository.villagePendingD.get(landmark.domain)).toBe(50);

    const capped = await ctx.donate({ site: landmark.domain, shells: 5 });
    expect(capped.status).toBe(409);
    expect(((await capped.json()) as { error: { code: string } }).error.code).toBe("daily_limit");

    // Next UTC day, a short purse is refused instead of going negative.
    ctx.setNow(START + DAY_MS);
    profile.shells = 3;
    const short = await ctx.donate({ site: landmark.domain, shells: 5 });
    expect(short.status).toBe(409);
    expect(((await short.json()) as { error: { code: string } }).error.code).toBe(
      "insufficient_shells",
    );
    expect(profile.shells).toBe(3);

    const invalid = await ctx.donate({ site: landmark.domain, shells: 0 });
    expect(invalid.status).toBe(400);
  });

  it("never logs, echoes or stores the site domain or a URL (ADR-0043)", async () => {
    const ctx = setup();
    const profile = await ctx.repository.createProfileIfMissing(USER, "Ada");
    profile.shells = 100;
    const daySeed = await ctx.world();
    const landmark = landmarks(1)[0] as (typeof LANDMARKS)[number];
    const { req, bucket } = await prepareClaim(ctx, daySeed, landmark);
    const claimed = await ctx.claim({
      site: landmark.domain,
      requestId: req.id,
      ...(req.kind === "show" ? { creatureId: ctx.repository.creatures.at(-1)?.id } : {}),
    });
    expect(claimed.status).toBe(200);
    const donated = await ctx.donate({ site: landmark.domain, shells: 5 });
    expect(donated.status).toBe(200);
    // The site reaches the Worker only as the ADR-0043 player-action field;
    // nothing the server logs, returns or stores may carry it or any URL.
    const surfaces = [
      await claimed.text(),
      await donated.text(),
      ctx.logs.join("\n"),
      JSON.stringify(ctx.repository.villageClaims),
      JSON.stringify(ctx.repository.villageDonations),
    ].join("\n");
    expect(surfaces).not.toContain(landmark.domain);
    expect(surfaces).not.toMatch(/https?:\/\//);
    expect(ctx.repository.villageClaims[0]?.bucket16).toBe(bucket);
    expect(bucket).toMatch(/^wilds:[a-z]+:[0-9a-f]{4}$/);
  });
});
