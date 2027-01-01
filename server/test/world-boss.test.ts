import { HOUR_MS, WORLD_BOSS, worldBossFor, worldBossWeekAt } from "@wildweb/shared";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app";
import type { CreatureRecord } from "../src/repository";
import { MemoryGameRepository, TEST_EXTENSION_ORIGIN } from "./helpers";

// World bosses (ADR-0283): one Heart-aligned boss rises for the last day of
// every Blight week. These route tests cover the boss card, the shared HP
// across two players, the fall paying every striker in existing economies,
// idempotent requests and the window's refusals.

const START = Date.UTC(2027, 0, 4, 0, 5);
const USER = "user-1";
const OTHER = "user-2";

const WEEK = worldBossWeekAt(START);
const PLANNED = worldBossFor(WEEK);
/** A moment inside the boss's window. */
const OPEN_AT = PLANNED.opensAt + HOUR_MS;

function setup(options: { rateLimited?: boolean } = {}) {
  let nowMs = OPEN_AT;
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
    battleSeed: () => "world-boss-seed-0001",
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
  return {
    repository,
    addCreature,
    setNow: (ms: number) => {
      nowMs = ms;
    },
    boss: (token: string | null = "token-user") => request("/world-boss", { token }),
    strike: (body: unknown, token: string | null = "token-user") =>
      request("/world-boss/strike", { method: "POST", body, token }),
    nextRequestId: () => `boss-request-${++counter}`,
    limiterCalls: () => limiterCalls,
  };
}

const codeOf = async (res: Response) =>
  ((await res.json()) as { error: { code: string } }).error.code;

interface BossCard {
  boss: {
    week: number;
    biome: string;
    speciesId: string;
    name: string;
    hp: number;
    maxHp: number;
    status: string;
    line: string;
    rewards: { blightshards: number; shells: number };
  };
}

interface StrikeBody {
  outcome: string;
  damage: number;
  hp: number;
  hpBefore: number;
  defeated: boolean;
  rewarded: number;
  yourDamage: number;
  topDamage: number;
  top: boolean;
  reward: { blightshards: number; shells: number } | null;
  rewardLine: string | null;
  line: string;
  energy: number;
  replayed: boolean;
  log: { v: number; combatants: Array<{ id: string; side: string }> };
}

describe("GET /world-boss", () => {
  it("requires sign-in", async () => {
    const ctx = setup();
    expect((await ctx.boss(null)).status).toBe(401);
  });

  it("shows the week's boss, its window and its plain-words line before it opens", async () => {
    const ctx = setup();
    ctx.setNow(PLANNED.opensAt - 3 * HOUR_MS);
    const res = await ctx.boss();
    expect(res.status).toBe(200);
    const body = (await res.json()) as BossCard;
    expect(body.boss.week).toBe(WEEK);
    expect(body.boss.biome).toBe(PLANNED.biome);
    expect(body.boss.speciesId).toBe(PLANNED.speciesId);
    expect(body.boss.name).toBe(PLANNED.name);
    expect(body.boss.hp).toBe(WORLD_BOSS.maxHp);
    expect(body.boss.maxHp).toBe(WORLD_BOSS.maxHp);
    expect(body.boss.status).toBe("upcoming");
    expect(body.boss.line).toContain(PLANNED.name);
    expect(body.boss.rewards).toEqual({
      blightshards: WORLD_BOSS.rewards.blightshards,
      shells: WORLD_BOSS.rewards.shells,
    });
    // Reading the card never opens the boss.
    expect(ctx.repository.worldBosses.size).toBe(0);
  });

  it("shows it open inside the window and closed after it", async () => {
    const ctx = setup();
    const open = (await (await ctx.boss()).json()) as BossCard;
    expect(open.boss.status).toBe("open");
    expect(open.boss.line).toContain("rampaging");
    expect(open.boss.line).toContain(String(WORLD_BOSS.maxHp));
    ctx.setNow(PLANNED.closesAt + HOUR_MS);
    const closed = (await (await ctx.boss()).json()) as BossCard;
    expect(closed.boss.status).toBe("closed");
    expect(closed.boss.line).toContain("sank back");
  });
});

describe("POST /world-boss/strike", () => {
  it("requires sign-in and goes through the rate limiter", async () => {
    const ctx = setup();
    expect((await ctx.strike({ creatureIds: [] }, "nope")).status).toBe(401);
    const limited = setup({ rateLimited: true });
    const creature = await limited.addCreature(USER);
    const res = await limited.strike({
      creatureIds: [creature.id],
      requestId: limited.nextRequestId(),
    });
    expect(res.status).toBe(429);
    expect(limited.limiterCalls()).toBe(1);
  });

  it("validates the squad and the request id", async () => {
    const ctx = setup();
    const creature = await ctx.addCreature(USER);
    expect((await ctx.strike({ creatureIds: [], requestId: ctx.nextRequestId() })).status).toBe(
      400,
    );
    expect((await ctx.strike({ creatureIds: [creature.id], requestId: "x" })).status).toBe(400);
    expect(
      (
        await ctx.strike({
          creatureIds: [creature.id, creature.id],
          requestId: ctx.nextRequestId(),
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await ctx.strike({
          creatureIds: ["00000000-0000-0000-0000-000000000000"],
          requestId: ctx.nextRequestId(),
        })
      ).status,
    ).toBe(404);
  });

  it("refuses a strike before the window opens and after it closes", async () => {
    const ctx = setup();
    const creature = await ctx.addCreature(USER);
    ctx.setNow(PLANNED.opensAt - HOUR_MS);
    const early = await ctx.strike({
      creatureIds: [creature.id],
      requestId: ctx.nextRequestId(),
    });
    expect(early.status).toBe(409);
    expect(await codeOf(early)).toBe("boss_closed");
    expect(ctx.repository.worldBosses.size).toBe(0);

    ctx.setNow(OPEN_AT);
    const inWindow = await ctx.strike({
      creatureIds: [creature.id],
      requestId: ctx.nextRequestId(),
    });
    expect(inWindow.status).toBe(200);
    ctx.setNow(PLANNED.closesAt + 1);
    const late = await ctx.strike({
      creatureIds: [creature.id],
      requestId: ctx.nextRequestId(),
    });
    expect(late.status).toBe(409);
    expect(await codeOf(late)).toBe("boss_gone");
  });

  it("fights the boss's defenders and feeds its shared HP", async () => {
    const ctx = setup();
    const a = await ctx.addCreature(USER);
    const b = await ctx.addCreature(USER);
    const res = await ctx.strike({
      creatureIds: [a.id, b.id],
      requestId: ctx.nextRequestId(),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as StrikeBody;
    expect(body.outcome).toBe("struck");
    expect(body.damage).toBeGreaterThanOrEqual(WORLD_BOSS.baseDamage);
    expect(body.hpBefore).toBe(WORLD_BOSS.maxHp);
    expect(body.hp).toBe(WORLD_BOSS.maxHp - body.damage);
    expect(body.yourDamage).toBe(body.damage);
    expect(body.topDamage).toBe(body.damage);
    expect(body.top).toBe(true);
    expect(body.defeated).toBe(false);
    expect(body.energy).toBe(12 - WORLD_BOSS.energyCost);
    expect(body.replayed).toBe(false);
    expect(body.line).toContain("damage");
    // The boss's squad is on the defender side with `boss:` ids.
    const defenders = body.log.combatants.filter((c) => c.side === "defender");
    expect(defenders).toHaveLength(WORLD_BOSS.defenderCount[1]);
    expect(defenders.every((c) => c.id.startsWith(`boss:${WEEK}:`))).toBe(true);
    expect(body.log.combatants.filter((c) => c.side === "attacker")).toHaveLength(2);

    // A second player strikes the same boss: the HP is shared.
    const other = await ctx.addCreature(OTHER);
    ctx.setNow(OPEN_AT + 60_000);
    const second = await ctx.strike(
      { creatureIds: [other.id], requestId: ctx.nextRequestId() },
      "token-other",
    );
    expect(second.status).toBe(200);
    const secondBody = (await second.json()) as StrikeBody;
    expect(secondBody.hp).toBe(body.hp - secondBody.damage);
    expect(ctx.repository.worldBosses.get(WEEK)?.hp).toBe(secondBody.hp);
    expect(secondBody.yourDamage).toBe(secondBody.damage);
    expect(secondBody.topDamage).toBe(Math.max(body.damage, secondBody.damage));
    // The card agrees with the ledger.
    const card = (await (await ctx.boss()).json()) as BossCard;
    expect(card.boss.hp).toBe(secondBody.hp);
  });

  it("pays every striker in existing economies when the boss falls", async () => {
    const ctx = setup();
    const a = await ctx.addCreature(USER);
    const b = await ctx.addCreature(OTHER);
    // Open the boss, then bring it down to one HP so the next strike fells it.
    ctx.repository.worldBosses.set(WEEK, {
      week: WEEK,
      biome: PLANNED.biome,
      speciesId: PLANNED.speciesId,
      name: PLANNED.name,
      hp: 1,
      maxHp: WORLD_BOSS.maxHp,
      opensAt: new Date(PLANNED.opensAt).toISOString(),
      closesAt: new Date(PLANNED.closesAt).toISOString(),
      defeatedAt: null,
    });
    ctx.setNow(OPEN_AT);
    const first = await ctx.strike({
      creatureIds: [a.id],
      requestId: ctx.nextRequestId(),
    });
    const felled = (await first.json()) as StrikeBody;
    expect(felled.defeated).toBe(true);
    expect(felled.rewarded).toBe(1);
    expect(felled.reward).toEqual({
      blightshards: WORLD_BOSS.rewards.blightshards + WORLD_BOSS.rewards.topShards,
      shells: WORLD_BOSS.rewards.shells,
    });
    expect(felled.rewardLine).toContain("Blightshards");
    expect(felled.top).toBe(true);
    expect(ctx.repository.profiles.get(USER)?.materials).toEqual({
      blightshard: WORLD_BOSS.rewards.blightshards + WORLD_BOSS.rewards.topShards,
    });
    expect(ctx.repository.profiles.get(USER)?.shells).toBe(WORLD_BOSS.rewards.shells);
    expect(ctx.repository.profiles.get(USER)?.energy).toBe(12);

    // The boss is gone for the rest of the window and pays nothing more.
    ctx.setNow(OPEN_AT + 60_000);
    const gone = await ctx.strike(
      { creatureIds: [b.id], requestId: ctx.nextRequestId() },
      "token-other",
    );
    expect(gone.status).toBe(409);
    expect(await codeOf(gone)).toBe("boss_gone");
    expect(ctx.repository.profiles.get(OTHER)?.materials).toBeUndefined();
    const card = (await (await ctx.boss()).json()) as BossCard;
    expect(card.boss.status).toBe("defeated");
    expect(card.boss.hp).toBe(0);
  });

  it("answers a retried request idempotently", async () => {
    const ctx = setup();
    const a = await ctx.addCreature(USER);
    const requestId = ctx.nextRequestId();
    const first = await ctx.strike({ creatureIds: [a.id], requestId });
    const firstBody = (await first.json()) as StrikeBody;
    const hpAfter = ctx.repository.worldBosses.get(WEEK)?.hp;
    ctx.setNow(OPEN_AT + 10_000);
    const retry = await ctx.strike({ creatureIds: [a.id], requestId });
    expect(retry.status).toBe(200);
    const retryBody = (await retry.json()) as StrikeBody;
    expect(retryBody.replayed).toBe(true);
    expect(retryBody.damage).toBe(firstBody.damage);
    expect(retryBody.hp).toBe(firstBody.hp);
    expect(retryBody.log.v).toBe(2);
    // No second damage, no second energy spend.
    expect(ctx.repository.worldBosses.get(WEEK)?.hp).toBe(hpAfter);
    expect(ctx.repository.profiles.get(USER)?.energy).toBe(12 - WORLD_BOSS.energyCost);
  });

  it("caps a player's daily strikes and refuses a knocked-out creature", async () => {
    const ctx = setup();
    const a = await ctx.addCreature(USER);
    for (let i = 0; i < WORLD_BOSS.dailyCap; i++) {
      ctx.setNow(OPEN_AT + i * 60_000);
      const res = await ctx.strike({
        creatureIds: [a.id],
        requestId: ctx.nextRequestId(),
      });
      expect(res.status).toBe(200);
      // Energy is topped back up so the cap, not energy, is what stops the next one.
      const profile = ctx.repository.profiles.get(USER);
      if (profile) profile.energy = 12;
    }
    ctx.setNow(OPEN_AT + (WORLD_BOSS.dailyCap + 1) * 60_000);
    const capped = await ctx.strike({
      creatureIds: [a.id],
      requestId: ctx.nextRequestId(),
    });
    expect(capped.status).toBe(409);
    expect(await codeOf(capped)).toBe("strike_cap");

    const knocked = await ctx.addCreature(USER, {
      status: "ko",
      koUntil: new Date(OPEN_AT + 10 * 86_400_000).toISOString(),
    });
    const ko = await ctx.strike({
      creatureIds: [knocked.id],
      requestId: ctx.nextRequestId(),
    });
    expect(ko.status).toBe(409);
    expect(await codeOf(ko)).toBe("creature_ko");
  });
});
