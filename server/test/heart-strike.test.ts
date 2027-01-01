import {
  founderGenome,
  HEART_STRIKE,
  questDay,
  type StoredBattleInputV2,
  type WorldPulse,
} from "@wildweb/shared";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app";
import type { CreatureRecord } from "../src/repository";
import { MemoryGameRepository, TEST_EXTENSION_ORIGIN } from "./helpers";

// Blight Heart strikes (ADR-0215): the strike is a v2 battle whose damage feeds
// the Heart's shared HP. These route tests cover the battle answer, the shared
// HP across two players, phase transitions, the break paying Blightshards once,
// idempotent requests and the Log ceremony.

const START = Date.UTC(2027, 0, 4, 0, 5);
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
          ? { userId: OTHER, displayName: "Bo" }
          : null,
    repository,
    logger: { info: () => {}, warn: () => {}, error: () => {} },
    now,
    battleSeed: () => "heart-strike-seed-0001",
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
  let counter = 0;
  async function addCreature(owner: string, overrides: Partial<CreatureRecord> = {}) {
    if (!repository.profiles.has(owner)) {
      await repository.createProfileIfMissing(owner, owner === USER ? "Ada" : "Bo");
    }
    const record: CreatureRecord = {
      id: crypto.randomUUID(),
      ownerId: owner,
      speciesId: "bognewt",
      stats: { vigor: 6, bite: 4, guard: 4, wits: 4 },
      care: 0,
      careDay: null,
      status: "home",
      koUntil: null,
      createdAt: new Date(START - 30 * 86_400_000).toISOString(),
      ...overrides,
    };
    repository.creatures.push(record);
    return record;
  }
  async function hearts(): Promise<WorldPulse["state"]["blight"]> {
    const res = await request("/world", { token: null });
    const body = (await res.json()) as { pulse: WorldPulse };
    return body.pulse.state.blight;
  }
  return {
    repository,
    addCreature,
    hearts,
    setNow: (ms: number) => {
      nowMs = ms;
    },
    strike: (body: unknown, token: string | null = "token-user") =>
      request("/hearts/strike", { method: "POST", body, token }),
    nextRequestId: () => `strike-request-${++counter}`,
    limiterCalls: () => limiterCalls,
  };
}

const codeOf = async (res: Response) =>
  ((await res.json()) as { error: { code: string } }).error.code;

async function firstHeart(
  ctx: ReturnType<typeof setup>,
): Promise<{ id: number; hp: number; maxHp: number }> {
  const blight = await ctx.hearts();
  const heart = blight?.hearts[0];
  if (!heart) {
    throw new Error("no heart placed");
  }
  return { id: heart.id, hp: heart.hp, maxHp: heart.maxHp };
}

describe("POST /hearts/strike", () => {
  it("requires sign-in and goes through the rate limiter", async () => {
    const ctx = setup();
    expect((await ctx.strike({ heartId: 1 }, "nope")).status).toBe(401);
    const limited = setup({ rateLimited: true });
    await limited.addCreature(USER);
    const heart = await firstHeart(limited);
    const creature = limited.repository.creatures[0];
    const res = await limited.strike({
      heartId: heart.id,
      creatureIds: [creature?.id],
      requestId: limited.nextRequestId(),
    });
    expect(res.status).toBe(429);
    expect(limited.limiterCalls()).toBe(1);
  });

  it("validates the heart, the squad and the request id", async () => {
    const ctx = setup();
    const creature = await ctx.addCreature(USER);
    const heart = await firstHeart(ctx);
    expect(
      (await ctx.strike({ heartId: 0, creatureIds: [creature.id], requestId: ctx.nextRequestId() }))
        .status,
    ).toBe(400);
    expect(
      (await ctx.strike({ heartId: heart.id, creatureIds: [], requestId: ctx.nextRequestId() }))
        .status,
    ).toBe(400);
    expect(
      (await ctx.strike({ heartId: heart.id, creatureIds: [creature.id], requestId: "x" })).status,
    ).toBe(400);
    expect(
      (
        await ctx.strike({
          heartId: 9999,
          creatureIds: [creature.id],
          requestId: ctx.nextRequestId(),
        })
      ).status,
    ).toBe(409);
  });

  it("fights the Heart's defenders and feeds its shared HP", async () => {
    const ctx = setup();
    const a = await ctx.addCreature(USER);
    const b = await ctx.addCreature(USER);
    const heart = await firstHeart(ctx);
    const res = await ctx.strike({
      heartId: heart.id,
      creatureIds: [a.id, b.id],
      requestId: ctx.nextRequestId(),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      outcome: string;
      damage: number;
      heart: { hp: number; maxHp: number };
      phaseBefore: number;
      phaseAfter: number;
      winner: string;
      log: { v: number; combatants: Array<{ id: string; side: string }> };
      energy: number;
      replayed: boolean;
    };
    expect(body.outcome).toBe("struck");
    expect(body.damage).toBeGreaterThanOrEqual(HEART_STRIKE.baseDamage);
    expect(body.heart.hp).toBe(heart.hp - body.damage);
    expect(body.energy).toBe(12 - HEART_STRIKE.energyCost);
    expect(body.replayed).toBe(false);
    expect(body.phaseBefore).toBe(1);
    // The Heart's squad is on the defender side with `heart:` ids.
    const defenders = body.log.combatants.filter((c) => c.side === "defender");
    expect(defenders).toHaveLength(HEART_STRIKE.defenderCount[1]);
    expect(defenders.every((c) => c.id.startsWith("heart:"))).toBe(true);
    expect(body.log.combatants.filter((c) => c.side === "attacker")).toHaveLength(2);

    // A second player strikes the same Heart: the HP is shared.
    const other = await ctx.addCreature(OTHER);
    ctx.setNow(START + 60_000);
    const second = await ctx.strike(
      { heartId: heart.id, creatureIds: [other.id], requestId: ctx.nextRequestId() },
      "token-other",
    );
    expect(second.status).toBe(200);
    const secondBody = (await second.json()) as { damage: number; heart: { hp: number } };
    expect(secondBody.heart.hp).toBe(body.heart.hp - secondBody.damage);
    expect(ctx.repository.hearts[0]?.hp).toBe(body.heart.hp - secondBody.damage);
  });

  it("keeps scroll-taught and part techniques in the heart-strike battle loadout", async () => {
    const ctx = setup();
    const strike = await ctx.addCreature(USER, {
      xp: 5000,
      genome: { ...founderGenome("bognewt"), wings: "glowmoth" },
      knownTechniques: ["bog-surge"],
      loadout: ["bog-surge", "gust", "tackle"],
    });
    const heart = await firstHeart(ctx);
    const res = await ctx.strike({
      heartId: heart.id,
      creatureIds: [strike.id],
      requestId: ctx.nextRequestId(),
    });
    expect(res.status).toBe(200);
    const stored = [...ctx.repository.heartStrikes.values()][0]?.input as StoredBattleInputV2;
    const mine = stored.sides[0].creatures.find((c) => c.id === strike.id);
    expect(mine?.techniques).toEqual(["bog-surge", "gust", "tackle"]);
  });

  it("counts the strike for the Heart quests and Renown, and nothing on a refusal", async () => {
    const ctx = setup();
    const a = await ctx.addCreature(USER);
    const heart = await firstHeart(ctx);
    const renownBefore = ctx.repository.profiles.get(USER)?.renown ?? 0;
    const res = await ctx.strike({
      heartId: heart.id,
      creatureIds: [a.id],
      requestId: ctx.nextRequestId(),
    });
    expect(res.status).toBe(200);
    const counters = ctx.repository.questActivity.get(`${USER}:${questDay(START)}`) ?? {};
    expect(counters["cleanse"]).toBe(1);
    expect(counters["cleanse.heart"]).toBe(1);
    expect(counters[`cleanse.biome.${heart.biome}`]).toBe(1);
    expect(ctx.repository.profiles.get(USER)?.renown ?? 0).toBeGreaterThan(renownBefore);

    // A refused strike records nothing.
    const notes = ctx.repository.questNotes;
    const refused = await ctx.strike({
      heartId: 9_999,
      creatureIds: [a.id],
      requestId: ctx.nextRequestId(),
    });
    expect(refused.status).toBeGreaterThanOrEqual(400);
    expect(ctx.repository.questNotes).toBe(notes);
  });

  it("moves the Heart's phase as its HP crosses the thresholds", async () => {
    const ctx = setup();
    const a = await ctx.addCreature(USER);
    const heart = await firstHeart(ctx);
    // One point above two thirds is Waking; a strike drops it into Raging.
    const live = ctx.repository.hearts[0];
    if (!live) throw new Error("no heart in the memory repository");
    live.hp = Math.floor((heart.maxHp * 2) / 3) + 1;
    const res = await ctx.strike({
      heartId: heart.id,
      creatureIds: [a.id],
      requestId: ctx.nextRequestId(),
    });
    const body = (await res.json()) as {
      phaseBefore: number;
      phaseAfter: number;
      phaseChanged: boolean;
    };
    expect(body.phaseBefore).toBe(1);
    expect(body.phaseAfter).toBe(2);
    expect(body.phaseChanged).toBe(true);
  });

  it("pays Blightshards once to every striker when the Heart breaks and logs the ceremony", async () => {
    const ctx = setup();
    const a = await ctx.addCreature(USER);
    const b = await ctx.addCreature(OTHER);
    const heart = await firstHeart(ctx);
    const live = ctx.repository.hearts[0];
    if (!live) throw new Error("no heart in the memory repository");
    live.hp = 1;
    const first = await ctx.strike({
      heartId: heart.id,
      creatureIds: [a.id],
      requestId: ctx.nextRequestId(),
    });
    const broke = (await first.json()) as {
      broke: boolean;
      rewarded: number;
      blightshards: number;
      chapter: number;
      reward: { eggSpeciesId: string; energyRefill: boolean } | null;
    };
    expect(broke.broke).toBe(true);
    expect(broke.rewarded).toBe(1);
    expect(broke.blightshards).toBe(HEART_STRIKE.blightshards);
    expect(broke.chapter).toBe(1);
    expect(broke.reward).not.toBeNull();
    expect(broke.reward?.energyRefill).toBe(true);
    expect(ctx.repository.profiles.get(USER)?.materials).toEqual({
      blightshard: HEART_STRIKE.blightshards,
    });
    expect(ctx.repository.profiles.get(OTHER)?.materials).toBeUndefined();

    // The Log carries the break and the naming ceremony for everyone.
    const kinds = ctx.repository.activityEvents.map((event) => event.kind);
    expect(kinds).toContain("heart_broken");
    expect(kinds).toContain("heart_ceremony");
    const ceremony = ctx.repository.activityEvents.find((e) => e.kind === "heart_ceremony");
    expect(ceremony?.data.chapter).toBe(1);
    expect(ceremony?.data.biome).toBe(ctx.repository.hearts[0]?.biome);

    // A new strike against the broken Heart is refused and pays nothing more.
    ctx.setNow(START + 60_000);
    const gone = await ctx.strike(
      { heartId: heart.id, creatureIds: [b.id], requestId: ctx.nextRequestId() },
      "token-other",
    );
    expect(gone.status).toBe(409);
    expect(await codeOf(gone)).toBe("heart_gone");
    expect(ctx.repository.profiles.get(USER)?.materials).toEqual({
      blightshard: HEART_STRIKE.blightshards,
    });
  });

  it("answers a retried request idempotently", async () => {
    const ctx = setup();
    const a = await ctx.addCreature(USER);
    const heart = await firstHeart(ctx);
    const requestId = ctx.nextRequestId();
    const first = await ctx.strike({ heartId: heart.id, creatureIds: [a.id], requestId });
    const firstBody = (await first.json()) as { damage: number; heart: { hp: number } };
    const hpAfter = ctx.repository.hearts[0]?.hp;
    ctx.setNow(START + 10_000);
    const retry = await ctx.strike({ heartId: heart.id, creatureIds: [a.id], requestId });
    expect(retry.status).toBe(200);
    const retryBody = (await retry.json()) as {
      replayed: boolean;
      damage: number;
      heart: { hp: number };
      energy: number;
      log: { v: number };
    };
    expect(retryBody.replayed).toBe(true);
    expect(retryBody.damage).toBe(firstBody.damage);
    expect(retryBody.heart.hp).toBe(firstBody.heart.hp);
    expect(retryBody.log.v).toBe(2);
    // No second damage, no second energy spend.
    expect(ctx.repository.hearts[0]?.hp).toBe(hpAfter);
    expect(ctx.repository.profiles.get(USER)?.energy).toBe(12 - HEART_STRIKE.energyCost);
  });

  it("refuses KO'd and foreign creatures", async () => {
    const ctx = setup();
    const ko = await ctx.addCreature(USER, {
      status: "ko",
      koUntil: new Date(START + 3_600_000).toISOString(),
    });
    const mine = await ctx.addCreature(USER);
    const theirs = await ctx.addCreature(OTHER);
    const heart = await firstHeart(ctx);
    const koRes = await ctx.strike({
      heartId: heart.id,
      creatureIds: [ko.id],
      requestId: ctx.nextRequestId(),
    });
    expect(koRes.status).toBe(409);
    expect(await codeOf(koRes)).toBe("creature_ko");
    const foreign = await ctx.strike({
      heartId: heart.id,
      creatureIds: [theirs.id, mine.id],
      requestId: ctx.nextRequestId(),
    });
    expect(foreign.status).toBe(404);
    expect(await codeOf(foreign)).toBe("creature_not_found");
  });
});
