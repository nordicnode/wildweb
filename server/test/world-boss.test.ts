import { HOUR_MS, WORLD_BOSS, worldBossFor, worldBossWeekAt } from "@wildweb/shared";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app";
import type { CreatureRecord } from "../src/repository";
import { MemoryGameRepository, TEST_EXTENSION_ORIGIN } from "./helpers";

// World boss v1 (ADR-0573, titans.md act 2): one boss rises for the last
// three days of every Blight week. These route tests cover the boss card,
// the one shared HP pool across two players, Titan phases, the fall paying
// each striker on their own action tier (capped, no top bonus), KO-only
// recovery with no perma-death, idempotent requests and window refusals.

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
    phase: string;
    rewards: { blightshards: number; shells: number; egg: boolean; scroll: string | null };
    rewardTiers: Array<{
      blightshards: number;
      shells: number;
      egg: boolean;
      scroll: string | null;
    }>;
  };
}

interface StrikeBody {
  outcome: string;
  damage: number;
  hp: number;
  hpBefore: number;
  maxHp: number;
  defeated: boolean;
  rewarded: number;
  yourDamage: number;
  yourActions: number;
  tier: number;
  phaseBefore: string;
  phaseAfter: string;
  knockedOut: string[];
  reward: {
    blightshards: number;
    shells: number;
    egg: boolean;
    scroll?: string | null;
    scrollShells?: number;
  } | null;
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
    await ctx.addCreature(USER);
    ctx.setNow(PLANNED.opensAt - 72 * HOUR_MS);
    const res = await ctx.boss();
    expect(res.status).toBe(200);
    const body = (await res.json()) as BossCard;
    expect(body.boss.week).toBe(WEEK);
    expect(body.boss.biome).toBe(PLANNED.biome);
    expect(body.boss.speciesId).toBe(PLANNED.speciesId);
    expect(body.boss.name).toBe(PLANNED.name);
    expect(body.boss.hp).toBe(WORLD_BOSS.minHp);
    expect(body.boss.maxHp).toBe(WORLD_BOSS.minHp);
    expect(body.boss.status).toBe("upcoming");
    expect(body.boss.line).toContain(PLANNED.name);
    expect(body.boss.rewards).toEqual({ blightshards: 6, shells: 40, egg: false, scroll: null });
    // ADR-0704/0705 chest: 6/12/20 shards, Shells 40/65/90, egg + scroll at T3 only.
    expect(body.boss.rewardTiers).toEqual([
      { blightshards: 6, shells: 40, egg: false, scroll: null },
      { blightshards: 12, shells: 65, egg: false, scroll: null },
      { blightshards: 20, shells: 90, egg: true, scroll: "any" },
    ]);
    expect(body.boss.phase).toBe("awakening");
    // Reading the card never opens the boss.
    expect(ctx.repository.worldBosses.size).toBe(0);
  });

  it("shows it open inside the window and next week's boss after it", async () => {
    const ctx = setup();
    await ctx.addCreature(USER);
    const open = (await (await ctx.boss()).json()) as BossCard;
    expect(open.boss.status).toBe("open");
    expect(open.boss.line).toContain("rampaging");
    expect(open.boss.line).toContain(String(WORLD_BOSS.minHp));
    // The hunt ends with the Blight week, so after it closes the card is
    // already next week's upcoming boss.
    ctx.setNow(PLANNED.closesAt + HOUR_MS);
    const closed = (await (await ctx.boss()).json()) as BossCard;
    expect(closed.boss.week).toBe(WEEK + 1);
    expect(closed.boss.status).toBe("upcoming");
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
    ctx.setNow(PLANNED.opensAt - 72 * HOUR_MS);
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
    const fresh = await ctx.addCreature(USER);
    const late = await ctx.strike({
      creatureIds: [fresh.id],
      requestId: ctx.nextRequestId(),
    });
    expect(late.status).toBe(409);
    // Next week's boss has not arrived yet.
    expect(await codeOf(late)).toBe("boss_closed");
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
    expect(body.hpBefore).toBe(WORLD_BOSS.minHp);
    expect(body.hp).toBe(WORLD_BOSS.minHp - body.damage);
    expect(body.yourDamage).toBe(body.damage);
    expect(body.yourActions).toBe(1);
    expect(body.tier).toBe(1);
    expect(body.phaseBefore).toBe("awakening");
    expect(body.phaseAfter).toBe("awakening");
    expect(body.defeated).toBe(false);
    expect(body.energy).toBe(12 - WORLD_BOSS.energyCost);
    expect(body.replayed).toBe(false);
    expect(body.line).toContain("damage");
    // The boss's squad is on the defender side with `boss:` ids.
    const defenders = body.log.combatants.filter((c) => c.side === "defender");
    expect(defenders).toHaveLength(WORLD_BOSS.defenderCount.awakening);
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
    expect(secondBody.yourActions).toBe(1);
    // The card agrees with the ledger.
    const card = (await (await ctx.boss()).json()) as BossCard;
    expect(card.boss.hp).toBe(secondBody.hp);
  });

  it("pays each striker on their own tier when the boss falls, capped, no top bonus", async () => {
    const ctx = setup();
    const a = await ctx.addCreature(USER);
    const b = await ctx.addCreature(OTHER);
    // Both players strike the shared pool first (one action each: T1).
    ctx.setNow(OPEN_AT);
    expect((await ctx.strike({ creatureIds: [a.id], requestId: ctx.nextRequestId() })).status).toBe(
      200,
    );
    ctx.setNow(OPEN_AT + 60_000);
    expect(
      (await ctx.strike({ creatureIds: [b.id], requestId: ctx.nextRequestId() }, "token-other"))
        .status,
    ).toBe(200);
    // Bring it to one HP; a fresh creature lands the fall (USER's 2nd action,
    // still T1 — damage dealt buys no bigger chest).
    const boss = ctx.repository.worldBosses.get(WEEK);
    if (boss) boss.hp = 1;
    const c = await ctx.addCreature(USER);
    const profile = ctx.repository.profiles.get(USER);
    if (profile) profile.energy = 12;
    ctx.setNow(OPEN_AT + 120_000);
    const killRequest = ctx.nextRequestId();
    const first = await ctx.strike({ creatureIds: [c.id], requestId: killRequest });
    const felled = (await first.json()) as StrikeBody;
    expect(felled.defeated).toBe(true);
    expect(felled.phaseAfter).toBe("defeated");
    expect(felled.rewarded).toBe(2);
    expect(felled.tier).toBe(1);
    expect(felled.reward).toEqual({
      blightshards: 6,
      shells: 40,
      egg: false,
      scroll: null,
      scrollShells: 0,
    });
    expect(felled.rewardLine).toContain("Blightshards");
    for (const user of [USER, OTHER]) {
      expect(ctx.repository.profiles.get(user)?.materials).toEqual({ blightshard: 6 });
      expect(ctx.repository.profiles.get(user)?.shells).toBe(40);
      expect(ctx.repository.profiles.get(user)?.energy).toBe(12);
    }

    // A retry of the killing strike answers the stored strike, pays nothing twice.
    ctx.setNow(OPEN_AT + 180_000);
    const retry = await ctx.strike({ creatureIds: [c.id], requestId: killRequest });
    expect(retry.status).toBe(200);
    const retryBody = (await retry.json()) as StrikeBody;
    expect(retryBody.replayed).toBe(true);
    expect(retryBody.reward).toEqual(felled.reward);
    expect(ctx.repository.profiles.get(USER)?.shells).toBe(40);

    // The boss is gone for the rest of the window and pays nothing more.
    const d = await ctx.addCreature(OTHER);
    const gone = await ctx.strike(
      { creatureIds: [d.id], requestId: ctx.nextRequestId() },
      "token-other",
    );
    expect(gone.status).toBe(409);
    expect(await codeOf(gone)).toBe("boss_gone");
    expect(ctx.repository.profiles.get(OTHER)?.shells).toBe(40);
    const card = (await (await ctx.boss()).json()) as BossCard;
    expect(card.boss.status).toBe("defeated");
    expect(card.boss.phase).toBe("defeated");
    expect(card.boss.hp).toBe(0);
  });

  it("caps the chest at T3 however many actions, and new accounts at T1", async () => {
    const ctx = setup();
    const a = await ctx.addCreature(USER);
    const b = await ctx.addCreature(OTHER);
    // Seed the ledger: USER (old account) already has 12 actions across the
    // hunt's first two days, OTHER (brand-new account) has 12 too.
    const userProfile = ctx.repository.profiles.get(USER);
    if (userProfile) {
      userProfile.createdAt = new Date(OPEN_AT - 30 * 86_400_000).toISOString();
      userProfile.energy = 12;
    }
    for (let i = 0; i < 12; i++) {
      const at = PLANNED.opensAt + Math.floor(i / 6) * 86_400_000 + i * 60_000;
      ctx.repository.worldBossLedger.push({ playerId: USER, week: WEEK, damage: 10, at });
      ctx.repository.worldBossLedger.push({ playerId: OTHER, week: WEEK, damage: 10, at });
    }
    ctx.repository.worldBosses.set(WEEK, {
      week: WEEK,
      biome: PLANNED.biome,
      speciesId: PLANNED.speciesId,
      name: PLANNED.name,
      hp: 1,
      maxHp: WORLD_BOSS.minHp,
      opensAt: new Date(PLANNED.opensAt).toISOString(),
      closesAt: new Date(PLANNED.closesAt).toISOString(),
      defeatedAt: null,
    });
    ctx.setNow(PLANNED.opensAt + 2 * 86_400_000 + HOUR_MS);
    const res = await ctx.strike({ creatureIds: [a.id], requestId: ctx.nextRequestId() });
    expect(res.status).toBe(200);
    const body = (await res.json()) as StrikeBody;
    expect(body.defeated).toBe(true);
    expect(body.yourActions).toBe(13);
    // 13 actions still pays exactly the T3 cap, never more.
    expect(body.tier).toBe(3);
    expect(body.reward).toMatchObject({
      blightshards: 20,
      shells: 90,
      egg: true,
      scrollShells: 0,
    });
    // The T3 chest pays exactly one scroll, onto the shelf (ADR-0705).
    expect(body.reward?.scroll).toMatch(/^scroll-/);
    expect(body.rewardLine).toBe(
      "You earned 20 Blightshards, 90 Shells, an egg and a technique scroll.",
    );
    expect(ctx.repository.profiles.get(USER)?.scrolls).toEqual([body.reward?.scroll]);
    expect(ctx.repository.profiles.get(OTHER)?.scrolls ?? []).toEqual([]);
    expect(ctx.repository.profiles.get(USER)?.materials).toEqual({ blightshard: 20 });
    expect(ctx.repository.profiles.get(USER)?.shells).toBe(90);
    // The T3 striker gets one egg of the boss's species; T1 gets none.
    const eggs = ctx.repository.eggs.filter((e) => e.domain === `world-boss:${WEEK}`);
    expect(eggs).toHaveLength(1);
    expect(eggs[0]?.ownerId).toBe(USER);
    expect(eggs[0]?.speciesId).toBe(PLANNED.speciesId);
    // The new account's 12 actions earn T1 only.
    expect(ctx.repository.profiles.get(OTHER)?.materials).toEqual({ blightshard: 6 });
    expect(ctx.repository.profiles.get(OTHER)?.shells).toBe(40);
    expect(b.ownerId).toBe(OTHER);
  });

  it("knocks creatures out for 8 hours only — nothing is ever lost", async () => {
    const ctx = setup();
    const weak = await ctx.addCreature(USER, {
      stats: { vigor: 1, bite: 1, guard: 1, wits: 1 },
    });
    ctx.setNow(OPEN_AT);
    const res = await ctx.strike({
      creatureIds: [weak.id],
      requestId: ctx.nextRequestId(),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as StrikeBody;
    const stored = ctx.repository.creatures.find((c) => c.id === weak.id);
    // The creature still exists, owned by the same player, whatever happened.
    expect(stored).toBeDefined();
    expect(stored?.ownerId).toBe(USER);
    expect(body.knockedOut).toContain(weak.id);
    {
      expect(stored?.status).toBe("ko");
      expect(Date.parse(stored?.koUntil ?? "")).toBe(OPEN_AT + 8 * HOUR_MS);
      // While resting it cannot strike again...
      ctx.setNow(OPEN_AT + HOUR_MS);
      const resting = await ctx.strike({
        creatureIds: [weak.id],
        requestId: ctx.nextRequestId(),
      });
      expect(resting.status).toBe(409);
      expect(await codeOf(resting)).toBe("creature_ko");
      // ...and after the 8 hours it is healthy and can strike again: KO-only,
      // no perma-death, no lost creature.
      const profile = ctx.repository.profiles.get(USER);
      if (profile) profile.energy = 12;
      ctx.setNow(OPEN_AT + 8 * HOUR_MS + 60_000);
      const again = await ctx.strike({
        creatureIds: [weak.id],
        requestId: ctx.nextRequestId(),
      });
      expect(again.status).toBe(200);
    }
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
      // A fresh creature each time: the last squad may be resting from KO.
      const fresh = await ctx.addCreature(USER);
      const res = await ctx.strike({
        creatureIds: [fresh.id],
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

describe("turnout-scaled spawn (Hark blocker 1) and full bag (blocker 2)", () => {
  it("sizes the pool from turnout: large turnout, +/-15% adjustments", async () => {
    const large = setup();
    const a = await large.addCreature(USER);
    large.repository.worldBossTurnoutOverride = {
      activePlayers7d: 5_000,
      medianBoutDamage: 13,
      previousOutcome: null,
    };
    const res = await large.strike({ creatureIds: [a.id], requestId: large.nextRequestId() });
    expect(res.status).toBe(200);
    expect(((await res.json()) as StrikeBody).maxHp).toBe(169_000);

    for (const [outcome, expected] of [
      ["early-kill", 3_887],
      ["survived", 2_873],
    ] as const) {
      const ctx = setup();
      const creature = await ctx.addCreature(USER);
      ctx.repository.worldBossTurnoutOverride = {
        activePlayers7d: 100,
        medianBoutDamage: 13,
        previousOutcome: outcome,
      };
      const strikeRes = await ctx.strike({
        creatureIds: [creature.id],
        requestId: ctx.nextRequestId(),
      });
      expect(strikeRes.status).toBe(200);
      expect(((await strikeRes.json()) as StrikeBody).maxHp).toBe(expected);
    }
  });

  it("does not spawn when turnout is unknown and spends no energy", async () => {
    const ctx = setup();
    const creature = await ctx.addCreature(USER);
    ctx.repository.worldBossTurnoutOverride = {
      activePlayers7d: 0,
      medianBoutDamage: null,
      previousOutcome: null,
    };
    const res = await ctx.strike({ creatureIds: [creature.id], requestId: ctx.nextRequestId() });
    expect(res.status).toBe(409);
    expect(await codeOf(res)).toBe("boss_closed");
    expect(ctx.repository.worldBosses.size).toBe(0);
    expect(ctx.repository.profiles.get(USER)?.energy).toBe(12);
  });

  it("a full Blightshard bag does not eat the payout", async () => {
    const ctx = setup();
    const a = await ctx.addCreature(USER);
    const profile = ctx.repository.profiles.get(USER);
    if (profile) profile.materials = { blightshard: 1_000 };
    expect((await ctx.strike({ creatureIds: [a.id], requestId: ctx.nextRequestId() })).status).toBe(
      200,
    );
    const boss = ctx.repository.worldBosses.get(WEEK);
    if (boss) boss.hp = 1;
    const b = await ctx.addCreature(USER);
    if (profile) profile.energy = 12;
    ctx.setNow(OPEN_AT + 60_000);
    const fell = await ctx.strike({ creatureIds: [b.id], requestId: ctx.nextRequestId() });
    expect(fell.status).toBe(200);
    // T1 chest lands whole on top of the full bag: 1000 + 6, never clamped away.
    expect(ctx.repository.profiles.get(USER)?.materials?.blightshard).toBe(1_006);
  });
});
