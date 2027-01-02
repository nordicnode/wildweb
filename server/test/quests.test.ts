import {
  type BiomeId,
  BLIGHT,
  blightCells,
  catchSeed,
  cellBiome,
  DEX_SPECIES_IDS,
  DOMAIN_BIOMES,
  decodeBlightGrid,
  ENERGY,
  encounterSlot,
  energyAt,
  generateQuests,
  grantXp,
  LANDMARKS,
  lookupBiome,
  phaseAtHour,
  QUEST_SYSTEM_BITS,
  questDay,
  questTemplate,
  questWeek,
  rollCatch,
  rollWorldSpawn,
  STARTER_QUEST_SYSTEMS,
  TYPE_IDS,
  WORLD_BIOMES,
  type WorldPulse,
  weatherAt,
  weekStartDay,
} from "@wildweb/shared";
import { describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app";
import { createCaptureLogger, type LogRecord } from "../src/logging";
import { noteQuest, type QuestView } from "../src/quests";
import type { CreatureRecord } from "../src/repository";
import { MemoryGameRepository, TEST_EXTENSION_ORIGIN } from "./helpers";

const START = Date.UTC(2027, 0, 4, 12, 10);
const DAY_MS = 86_400_000;
const GAME_SEED = "test-game-seed";
const USER = "user-1";
const PEPPER = "test-wilds-secret-pepper-0123456789abcdef";
const SITE = "quiet-heron-birding-forum.org";
const HOUR_MS = 3_600_000;

interface ErrorBody {
  error: { code: string; message: string };
}

interface Listing {
  day: number;
  week: number;
  now: number;
  resetsAt: number;
  weekResetsAt: number;
  daily: QuestView[];
  weekly: QuestView[];
  rerolledSlot: number | null;
  rerollAvailable: boolean;
  shells: number;
  streak: {
    current: number;
    best: number;
    doneToday: boolean;
    toBonus: number;
    lastDay: number | null;
  };
  rules: { streakDays: number; streakBonusShells: number; streakBonusXp: number };
  unlocks: { daily: string[]; weekly: string[] } | null;
}

interface ClaimResponse {
  outcome: "claimed" | "already_claimed";
  alreadyClaimed: boolean;
  quest: QuestView;
  reward: {
    shells: number;
    energy: number;
    xp: number;
    eggSpecies: string | null;
    scroll?: string | null;
    scrollShells?: number;
  };
  bonus: { days: number; shells: number; eggSpecies: string | null } | null;
  progress: { creatureId: string; xp: number; tpUnspent: number; level: number } | null;
  shells: number;
  energy: number;
  energyUpdatedAt: string;
  streak: {
    current: number;
    best: number;
    doneToday: boolean;
    toBonus: number;
    lastDay: number | null;
  };
}

function setup(options: { rateLimited?: boolean } = {}) {
  let nowMs = START;
  const repository = new MemoryGameRepository(() => nowMs);
  const records: LogRecord[] = [];
  let limiterCalls = 0;
  const app = createApp({
    tokenVerifier: async (token) =>
      token === "token-user" ? { userId: USER, displayName: "Ada" } : null,
    repository,
    logger: createCaptureLogger(records),
    gameSeed: GAME_SEED,
    now: () => nowMs,
    domainResolver: async (domain) => (domain === SITE ? "resolves" : "no_records"),
    rateLimiter: {
      consume: async () => {
        limiterCalls += 1;
        return options.rateLimited
          ? { allowed: false, retryAfterSeconds: 12 }
          : { allowed: true, retryAfterSeconds: 0 };
      },
    },
  });
  const env = { EXTENSION_ORIGIN: TEST_EXTENSION_ORIGIN, WILDS_SECRET_PEPPER: PEPPER };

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
    return { status: res.status, body, text, headers: res.headers };
  };
  const get = (path: string, token: string | null = "token-user") => request(path, {}, token);
  const post = (path: string, body: unknown, token: string | null = "token-user") =>
    request(path, { method: "POST", body: JSON.stringify(body) }, token);
  const world = async (): Promise<WorldPulse> => {
    const res = await get("/world", null);
    return (res.body as { pulse: WorldPulse }).pulse;
  };
  return {
    repository,
    records,
    get,
    post,
    world,
    setNow: (ms: number) => {
      nowMs = ms;
    },
    now: () => nowMs,
    limiterCalls: () => limiterCalls,
  };
}

/**
 * An established player: hatched a month ago, so the day-one quest limit
 * (onboarding O4, ADR-0128) is long over and every quest can be drawn.
 */
async function signUp(ctx: ReturnType<typeof setup>) {
  const profile = await newPlayer(ctx);
  profile.hatchedAt = new Date(START - 30 * DAY_MS).toISOString();
  return profile;
}

/** A player who hatched just now: their first days draw only First Trail quests. */
function first<T>(items: readonly T[]): T {
  const item = items[0];
  if (!item) throw new Error("the test expected one item");
  return item;
}

function named<T>(value: T | undefined): T {
  if (value === undefined) throw new Error("the test expected a value");
  return value;
}

function at<T>(items: readonly T[], index: number): T {
  const item = items[index];
  if (!item) throw new Error(`the test expected item ${index}`);
  return item;
}

async function newPlayer(ctx: ReturnType<typeof setup>) {
  await ctx.repository.createProfileIfMissing(USER, "Ada");
  await ctx.repository.pickTribe(USER, "mossborn");
  await ctx.repository.hatchStarter(USER, "bognewt", { vigor: 6, bite: 4, guard: 4, wits: 4 }, 0);
  const profile = ctx.repository.profiles.get(USER);
  if (!profile) throw new Error("the test player has no profile");
  return profile;
}

/** A mutable preview of the partner's XP through the shared pure grantXp. */
function progressPreview(creature: CreatureRecord) {
  const state = {
    genes: creature.genes ?? null,
    temperament: creature.temperament ?? null,
    xp: creature.xp ?? 0,
    tp: creature.tp ?? {},
    tpUnspent: creature.tpUnspent ?? 0,
  };
  return {
    grant(amount: number) {
      const result = grantXp(state, "quest", amount);
      state.xp = result.xp;
      state.tpUnspent = result.tpUnspent;
      return result;
    },
  };
}

/** Makes the quest's progress meet its goal the way the server counts it. */
async function satisfy(ctx: ReturnType<typeof setup>, quest: QuestView) {
  const day = questDay(ctx.now());
  const now = ctx.now();
  const profile = ctx.repository.profiles.get(USER);
  if (!profile) throw new Error("the test player has no profile");
  if (quest.mode === "gauge") {
    const tribe = profile.tribeId ?? "mossborn";
    const postedAt = new Date(now - quest.goal * HOUR_MS).toISOString();
    ctx.repository.dens.set("github.com", {
      domain: "github.com",
      biome: "caverns",
      ownerTribe: tribe,
      strength: 1,
      updatedAt: postedAt,
    });
    const creatureId = crypto.randomUUID();
    ctx.repository.creatures.push({
      id: creatureId,
      ownerId: USER,
      speciesId: "bognewt",
      stats: { vigor: 5, bite: 5, guard: 5, wits: 5 },
      care: 0,
      careDay: null,
      status: "posted",
      koUntil: null,
      createdAt: postedAt,
    });
    ctx.repository.denGuards.push({
      denDomain: "github.com",
      creatureId,
      playerId: USER,
      speciesId: "bognewt",
      guardStat: 3,
      postedAt,
    });
    return;
  }
  // Readings Postgres derives from its own tables override noted counters.
  if (quest.metric === "dex.new") {
    for (let i = 0; i < quest.goal; i++) {
      ctx.repository.dex.set(`${USER}:${DEX_SPECIES_IDS[i]}`, {
        timesSeen: 1,
        timesCaught: 1,
        firstSeenAt: new Date(now).toISOString(),
        firstCaughtAt: new Date(now).toISOString(),
      });
    }
    return;
  }
  if (quest.metric === "win" || quest.metric === "flip") {
    for (let i = 0; i < quest.goal; i++) {
      ctx.repository.battles.push({
        id: crypto.randomUUID(),
        attackerId: USER,
        attackerTribe: "mossborn",
        defenderTribe: "emberclaw",
        denDomain: "github.com",
        winner: "attacker",
        flipped: quest.metric === "flip",
        requestId: `req-${String(i).padStart(8, "0")}`,
        seed: "seed",
        input: { v: 1, denBiome: "caverns", attackers: [], defenders: [] },
        knockedOut: [],
        createdAt: new Date(now).toISOString(),
      });
    }
    return;
  }
  const tags: string[] = [];
  if (quest.mode === "distinct") {
    const pool = quest.metric.includes("biome") ? [...WORLD_BIOMES] : [...TYPE_IDS];
    for (const value of pool.slice(0, quest.goal)) {
      tags.push(`${quest.metric}${value}`);
    }
  } else {
    for (let i = 0; i < quest.goal; i++) {
      tags.push(quest.metric);
    }
  }
  // quest_note takes at most 16 tags per note, so a goal above 16 needs several notes.
  for (let i = 0; i < tags.length; i += 16) {
    await ctx.repository.noteQuestActivity(USER, day, tags.slice(i, i + 16), now);
  }
}

describe("GET /quests", () => {
  it("requires sign-in and goes through the rate limiter", async () => {
    const ctx = setup();
    expect((await ctx.get("/quests", null)).status).toBe(401);
    const limited = setup({ rateLimited: true });
    await signUp(limited);
    expect((await limited.get("/quests")).status).toBe(429);
    expect(limited.limiterCalls()).toBe(1);
  });

  it("lists three daily and three weekly server quests with progress and rules", async () => {
    const ctx = setup();
    await signUp(ctx);
    const res = await ctx.get("/quests");
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body = res.body as Listing;
    expect(body.daily).toHaveLength(3);
    expect(body.weekly).toHaveLength(3);
    for (const quest of [...body.daily, ...body.weekly]) {
      expect(quest.trust).toBe("server");
      expect(quest.progress).toBe(0);
      expect(quest.complete).toBe(false);
      expect(quest.claimed).toBe(false);
      expect(quest.reward.xp).toBeGreaterThan(0);
      expect(quest.reward.xp).toBeLessThanOrEqual(200);
    }
    expect(new Set(body.daily.map((q) => q.family)).size).toBe(3);
    expect(new Set(body.weekly.map((q) => q.family)).size).toBe(3);
    expect(body.day).toBe(questDay(START));
    expect(body.week).toBe(questWeek(questDay(START)));
    expect(body.shells).toBe(0);
    expect(body.rerolledSlot).toBeNull();
    expect(body.rerollAvailable).toBe(true);
    expect(body.streak).toMatchObject({ current: 0, best: 0, doneToday: false, toBonus: 7 });
    expect(body.rules).toEqual({ streakDays: 7, streakBonusShells: 100, streakBonusXp: 150 });
    // An established player is not limited and nothing is pinned for them.
    expect(body.unlocks).toBeNull();
    expect(ctx.repository.pinQuestCalls).toBe(0);
    // Same quests as the shared generator for the current pulse's day seed.
    const pulse = await ctx.world();
    const expected = generateQuests({
      period: "daily",
      seed: pulse.state.day.seed,
      playerId: USER,
      periodIndex: questDay(START),
    });
    expect(body.daily.map((q) => [q.templateId, q.metric, q.goal, q.reward.xp])).toEqual(
      expected.map((q) => [q.templateId, q.metric, q.goal, q.reward.xp]),
    );
  });

  it("points daily catch quests at the day-start pulse's Abundant biome (ADR-0598)", async () => {
    const day = questDay(START);
    const abundance = { swamp: { bognewt: 200 }, reef: { "reef-puffer": 1800 } };
    // A fixed day seed whose daily set holds a catch-biome quest that the
    // old, abundance-blind pick sends to the Scarce Swamp.
    let daySeed = "";
    for (let i = 1; i < 2000 && !daySeed; i++) {
      const seed = (i * 2654435761).toString(16).padStart(32, "0").slice(-32);
      const quests = generateQuests({ period: "daily", seed, playerId: USER, periodIndex: day });
      if (quests.some((q) => q.templateId === "catch-biome" && q.param === "swamp")) {
        daySeed = seed;
      }
    }
    expect(daySeed).not.toBe("");
    const ctx = setup();
    await signUp(ctx);
    // The day's first pulse: abundance as it stood at day start.
    ctx.repository.pulses.set(day * 24, {
      hour: day * 24,
      seed: daySeed,
      state: {
        v: 1,
        weather: { block: 0, seed: daySeed, prev: daySeed },
        day: { index: day, seed: daySeed },
        activity: { attempts: 0, catches: 0 },
        abundance,
      },
    });
    const res = await ctx.get("/quests");
    expect(res.status).toBe(200);
    const body = res.body as Listing;
    const expected = generateQuests({
      period: "daily",
      seed: daySeed,
      playerId: USER,
      periodIndex: day,
      abundance,
    });
    expect(body.daily.map((q) => [q.templateId, q.param, q.metric])).toEqual(
      expected.map((q) => [q.templateId, q.param, q.metric]),
    );
    expect(body.daily.find((q) => q.templateId === "catch-biome")?.param).toBe("reef");
    // Abundance moving later in the day never swaps today's set.
    const noon = ctx.repository.pulses.get(day * 24 + 12);
    if (!noon) throw new Error("the current pulse exists");
    noon.state.abundance = { swamp: { bognewt: 1800 }, reef: { "reef-puffer": 200 } };
    const again = (await ctx.get("/quests")).body as Listing;
    expect(again.daily).toEqual(body.daily);
  });

  it("needs a profile and today's World Pulse", async () => {
    const ctx = setup();
    const noProfile = await ctx.get("/quests");
    expect(noProfile.status).toBe(409);
    expect((noProfile.body as ErrorBody).error.code).toBe("profile_required");

    // A fresh app (no cached pulse) whose world tick cannot write today's pulse.
    const noPulseCtx = setup();
    await signUp(noPulseCtx);
    noPulseCtx.repository.worldTick = async () => null;
    const noPulse = await noPulseCtx.get("/quests");
    expect(noPulse.status).toBe(503);
    expect((noPulse.body as ErrorBody).error.code).toBe("world_unavailable");
  });
});

describe("day-one quests (onboarding O4, ADR-0128)", () => {
  const FIRST_TRAIL = ["catch", "dex", "scout", "guard"];

  function expectStarterOnly(quests: readonly QuestView[]) {
    for (const quest of quests) {
      const template = questTemplate(quest.templateId);
      expect(template, quest.templateId).toBeDefined();
      expect((template?.systems ?? 0) & ~STARTER_QUEST_SYSTEMS, quest.templateId).toBe(0);
      expect(quest.param, quest.templateId).toBeNull();
    }
  }

  it("gives a player who just hatched only quests the First Trail teaches, doable on any site", async () => {
    const ctx = setup();
    await newPlayer(ctx);
    const res = await ctx.get("/quests");
    expect(res.status).toBe(200);
    const body = res.body as Listing;
    expect(body.unlocks).toEqual({ daily: FIRST_TRAIL, weekly: FIRST_TRAIL });
    expectStarterOnly([...body.daily, ...body.weekly]);
    expect(new Set(body.daily.map((q) => q.family)).size).toBe(3);
    const pulse = await ctx.world();
    const expected = generateQuests({
      period: "daily",
      seed: pulse.state.day.seed,
      playerId: USER,
      periodIndex: questDay(START),
      systems: STARTER_QUEST_SYSTEMS,
    });
    expect(body.daily.map((q) => q.templateId)).toEqual(expected.map((q) => q.templateId));
    // The day and the week are pinned once; a second read makes no new pin.
    expect(ctx.repository.pinQuestCalls).toBe(1);
    await ctx.get("/quests");
    expect(ctx.repository.pinQuestCalls).toBe(1);
  });

  it("keeps today's set when a trail finishes mid-day and widens it the next day", async () => {
    const ctx = setup();
    await newPlayer(ctx);
    const before = (await ctx.get("/quests")).body as Listing;
    // Rivals (trail 4) finished on another device.
    expect((await ctx.post("/me/trail", { done: 0b1001 })).status).toBe(200);
    const same = (await ctx.get("/quests")).body as Listing;
    expect(same.daily).toEqual(before.daily);
    expect(same.weekly).toEqual(before.weekly);
    expect(same.unlocks).toEqual({ daily: FIRST_TRAIL, weekly: FIRST_TRAIL });

    ctx.setNow(START + DAY_MS);
    const tomorrow = (await ctx.get("/quests")).body as Listing;
    expect(tomorrow.unlocks).toEqual({
      daily: [...FIRST_TRAIL, "tend", "challenge"],
      // The week was drawn while only the First Trail was known; it stays.
      weekly: FIRST_TRAIL,
    });
    expect(tomorrow.weekly.map((q) => q.templateId)).toEqual(
      before.weekly.map((q) => q.templateId),
    );
    const pulse = await ctx.world();
    const expected = generateQuests({
      period: "daily",
      seed: pulse.state.day.seed,
      playerId: USER,
      periodIndex: questDay(START + DAY_MS),
      systems: STARTER_QUEST_SYSTEMS | QUEST_SYSTEM_BITS.challenge | QUEST_SYSTEM_BITS.tend,
    });
    expect(tomorrow.daily.map((q) => q.templateId)).toEqual(expected.map((q) => q.templateId));
  });

  it("opens every quest the day after Skip tutorial, and lifts the limit on day four", async () => {
    const ctx = setup();
    await newPlayer(ctx);
    const before = (await ctx.get("/quests")).body as Listing;
    expect((await ctx.post("/me/trail", { skipped: true })).status).toBe(200);
    expect(((await ctx.get("/quests")).body as Listing).daily).toEqual(before.daily);

    ctx.setNow(START + DAY_MS);
    const skipped = (await ctx.get("/quests")).body as Listing;
    expect(skipped.unlocks?.daily).toEqual([
      "catch",
      "dex",
      "scout",
      "guard",
      "tend",
      "challenge",
      "blight",
    ]);

    // A player who did not skip is limited on days 1-3 and free on day 4 (a new week too).
    const other = setup();
    await newPlayer(other);
    other.setNow(START + 2 * DAY_MS);
    expect(((await other.get("/quests")).body as Listing).unlocks?.daily).toEqual(FIRST_TRAIL);
    const calls = other.repository.pinQuestCalls;
    other.setNow(START + 7 * DAY_MS);
    const free = (await other.get("/quests")).body as Listing;
    expect(free.unlocks).toBeNull();
    expect(other.repository.pinQuestCalls).toBe(calls);
    const pulse = await other.world();
    const expected = generateQuests({
      period: "daily",
      seed: pulse.state.day.seed,
      playerId: USER,
      periodIndex: questDay(START + 7 * DAY_MS),
    });
    expect(free.daily.map((q) => q.templateId)).toEqual(expected.map((q) => q.templateId));
  });

  it("claims and rerolls a starter set the same way as any other", async () => {
    const ctx = setup();
    await newPlayer(ctx);
    const list = (await ctx.get("/quests")).body as Listing;
    const quest = list.daily[1] as QuestView;
    await satisfy(ctx, quest);
    const claim = await ctx.post("/quests/claim", { period: "daily", slot: quest.slot });
    expect(claim.status).toBe(200);
    expect((claim.body as ClaimResponse).quest.templateId).toBe(quest.templateId);

    const reroll = await ctx.post("/quests/reroll", { slot: 0 });
    expect(reroll.status).toBe(200);
    const after = reroll.body as Listing;
    expect(after.daily[0]?.rerolled).toBe(true);
    expect(after.daily[0]?.templateId).not.toBe(list.daily[0]?.templateId);
    expectStarterOnly(after.daily);
    expect(new Set(after.daily.map((q) => q.family)).size).toBe(3);
    expect(after.daily[1]?.claimed).toBe(true);
  });

  it("still answers when the pin cannot be written, with the player's current unlocks", async () => {
    const ctx = setup();
    await newPlayer(ctx);
    ctx.repository.failQuestPins = true;
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const res = await ctx.get("/quests");
      expect(res.status).toBe(200);
      expect((res.body as Listing).unlocks).toEqual({ daily: FIRST_TRAIL, weekly: FIRST_TRAIL });
      expectStarterOnly((res.body as Listing).daily);
      expect(errors.mock.calls.map((c) => String(c[0]))).toContainEqual(
        expect.stringContaining("quest_pin_failed"),
      );
    } finally {
      errors.mockRestore();
    }
  });

  it("limits nothing against a database from before migration 0061", async () => {
    const ctx = setup();
    await newPlayer(ctx);
    ctx.repository.questStateBefore0061 = true;
    const body = (await ctx.get("/quests")).body as Listing;
    expect(body.unlocks).toBeNull();
    expect(ctx.repository.pinQuestCalls).toBe(0);
    const pulse = await ctx.world();
    const expected = generateQuests({
      period: "daily",
      seed: pulse.state.day.seed,
      playerId: USER,
      periodIndex: questDay(START),
    });
    expect(body.daily.map((q) => q.templateId)).toEqual(expected.map((q) => q.templateId));
  });
});

describe("POST /quests/claim", () => {
  it("refuses an incomplete quest and malformed claims", async () => {
    const ctx = setup();
    await signUp(ctx);
    const incomplete = await ctx.post("/quests/claim", { period: "daily", slot: 0 });
    expect(incomplete.status).toBe(409);
    const body = incomplete.body as ErrorBody & { progress: number; goal: number };
    expect(body.error.code).toBe("quest_incomplete");
    expect(body.progress).toBe(0);
    expect(body.goal).toBeGreaterThan(0);
    expect(ctx.repository.questClaims).toHaveLength(0);
    expect(ctx.repository.awards).toHaveLength(0);

    for (const bad of [
      { period: "daily" },
      { period: "monthly", slot: 0 },
      { period: "daily", slot: 3 },
      { period: "daily", slot: "0" },
    ]) {
      expect((await ctx.post("/quests/claim", bad)).status).toBe(400);
    }
    expect((await ctx.post("/quests/claim", { period: "daily", slot: 0 }, null)).status).toBe(401);
    const limited = setup({ rateLimited: true });
    await signUp(limited);
    expect((await limited.post("/quests/claim", { period: "daily", slot: 0 })).status).toBe(429);
  });

  it("claims once: grants the template's XP to the partner through award_progress", async () => {
    const ctx = setup();
    const profile = await signUp(ctx);
    const listing = (await ctx.get("/quests")).body as Listing;
    const quest = first(listing.daily);
    const starter = first(ctx.repository.creatures);
    const preview = progressPreview(starter);
    await satisfy(ctx, quest);
    // A catch or scout quest pays XP while it is satisfied; only the claim's
    // award is under test here.
    ctx.repository.awards.length = 0;
    const energyBefore = energyAt(profile.energy, Date.parse(profile.energyUpdatedAt), ctx.now());

    const res = await ctx.post("/quests/claim", { period: "daily", slot: quest.slot });
    expect(res.status, `${JSON.stringify(quest)} -> ${res.text}`).toBe(200);
    const claim = res.body as ClaimResponse;
    expect(claim.outcome).toBe("claimed");
    expect(claim.alreadyClaimed).toBe(false);
    expect(claim.reward).toEqual({
      shells: quest.reward.shells,
      energy: quest.reward.energy,
      xp: quest.reward.xp,
      tp: quest.reward.tp,
      eggSpecies: quest.reward.eggSpecies,
      material: quest.reward.material ?? null,
      scroll: null,
      scrollShells: 0,
    });
    expect(claim.shells).toBe(quest.reward.shells);
    expect(claim.bonus).toBeNull();
    expect(claim.quest.claimed).toBe(true);
    // The claim pays the partner once, plus camp XP for any other healthy
    // creature on the roster (ADR-0140): a gauge quest's helper adds one while
    // it is satisfied, so the roster is not always the starter alone.
    const claimedAwards = ctx.repository.awards.flatMap((call) => call.awards);
    expect(claimedAwards.filter((award) => "partner" in award.target)).toEqual([
      { target: { partner: true }, source: "quest", xp: quest.reward.xp, tp: quest.reward.tp },
    ]);
    expect(claimedAwards.filter((award) => award.source !== "camp")).toHaveLength(1);
    expect(ctx.repository.awards.every((call) => call.userId === USER)).toBe(true);
    const expected = preview.grant(quest.reward.xp);
    expect(claim.progress).toEqual({
      creatureId: starter.id,
      xp: expected.xp,
      tpUnspent: expected.tpUnspent,
      level: expected.level,
    });
    expect(starter.xp).toBe(expected.xp);
    // Energy is granted after banking regen, never past the cap.
    expect(profile.energy).toBe(Math.min(ENERGY.cap, energyBefore + quest.reward.energy));

    // A retry answers the same claim and grants nothing again.
    const again = await ctx.post("/quests/claim", { period: "daily", slot: quest.slot });
    expect(again.status).toBe(200);
    const repeat = again.body as ClaimResponse;
    expect(repeat.outcome).toBe("already_claimed");
    expect(repeat.alreadyClaimed).toBe(true);
    expect(repeat.reward).toEqual(claim.reward);
    expect(repeat.progress).toBeNull();
    expect(repeat.shells).toBe(claim.shells);
    expect(ctx.repository.awards.flatMap((call) => call.awards)).toHaveLength(claimedAwards.length);
    expect(ctx.repository.questClaims).toHaveLength(1);
  });

  it("grants a weekly quest's XP and puts its egg under a site-less quest domain", async () => {
    const ctx = setup();
    await signUp(ctx);
    const listing = (await ctx.get("/quests")).body as Listing;
    const quest = at(listing.weekly, 1);
    const starter = first(ctx.repository.creatures);
    const preview = progressPreview(starter);
    await satisfy(ctx, quest);

    const res = await ctx.post("/quests/claim", { period: "weekly", slot: quest.slot });
    expect(res.status).toBe(200);
    const claim = res.body as ClaimResponse;
    expect(claim.outcome).toBe("claimed");
    expect(quest.reward.egg).toBe(true);
    expect(quest.reward.eggSpecies).not.toBeNull();
    expect(claim.reward.eggSpecies).toBe(quest.reward.eggSpecies);
    expect(ctx.repository.awards[0]?.awards[0]).toEqual({
      target: { partner: true },
      source: "quest",
      xp: quest.reward.xp,
      tp: quest.reward.tp,
    });
    expect(claim.progress?.xp).toBe(preview.grant(quest.reward.xp).xp);
    expect(ctx.repository.eggs).toHaveLength(1);
    expect(ctx.repository.eggs[0]).toMatchObject({
      ownerId: USER,
      speciesId: quest.reward.eggSpecies,
      domain: `quest:w${quest.periodIndex}`,
    });
  });

  it("answers 200 with progress null when the XP award fails, and keeps the claim", async () => {
    const ctx = setup();
    await signUp(ctx);
    const listing = (await ctx.get("/quests")).body as Listing;
    const quest = at(listing.daily, 1);
    await satisfy(ctx, quest);
    ctx.repository.failAwards = true;
    const errors: unknown[][] = [];
    const spy = vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
      errors.push(args);
    });
    try {
      const res = await ctx.post("/quests/claim", { period: "daily", slot: quest.slot });
      expect(res.status).toBe(200);
      const claim = res.body as ClaimResponse;
      expect(claim.outcome).toBe("claimed");
      expect(claim.progress).toBeNull();
      expect(claim.shells).toBe(quest.reward.shells);
      expect(ctx.repository.questClaims).toHaveLength(1);
      expect(ctx.repository.profiles.get(USER)?.shells).toBe(quest.reward.shells);
      expect(errors.map((args) => String(args[0]))).toContainEqual(
        expect.stringContaining("award_progress_failed"),
      );
    } finally {
      spy.mockRestore();
    }
  });

  it("pays the streak bonus and its XP on the 7th full daily set, with cumulative progress", async () => {
    const ctx = setup();
    await signUp(ctx);
    const starter = first(ctx.repository.creatures);
    const preview = progressPreview(starter);
    let shells = 0;
    let bonusClaim: ClaimResponse | null = null;
    for (let dayOffset = 0; dayOffset < 7; dayOffset++) {
      ctx.setNow(START + dayOffset * DAY_MS);
      const listing = (await ctx.get("/quests")).body as Listing;
      for (const quest of listing.daily) await satisfy(ctx, quest);
      for (const quest of listing.daily) {
        const res = await ctx.post("/quests/claim", { period: "daily", slot: quest.slot });
        expect(res.status, `${JSON.stringify(quest)} -> ${res.text}`).toBe(200);
        const claim = res.body as ClaimResponse;
        expect(claim.outcome, `${JSON.stringify(quest)} -> ${res.text}`).toBe("claimed");
        shells += quest.reward.shells;
        const expected = preview.grant(quest.reward.xp);
        if (dayOffset === 6 && quest === listing.daily[2]) {
          // The third daily claim of the 7th consecutive full day pays the bonus.
          expect(claim.bonus).toEqual({ days: 7, shells: 100, eggSpecies: expect.any(String) });
          shells += 100;
          const bonus = preview.grant(150);
          expect(claim.progress).toEqual({
            creatureId: starter.id,
            xp: bonus.xp,
            tpUnspent: bonus.tpUnspent,
            level: bonus.level,
          });
          expect(claim.streak).toMatchObject({
            current: 7,
            best: 7,
            doneToday: true,
            toBonus: 7,
          });
          bonusClaim = claim;
        } else {
          expect(claim.bonus).toBeNull();
          expect(claim.progress).toEqual({
            creatureId: starter.id,
            xp: expected.xp,
            tpUnspent: expected.tpUnspent,
            level: expected.level,
          });
        }
      }
    }
    expect(bonusClaim).not.toBeNull();
    expect(bonusClaim?.shells).toBe(shells);
    // 21 daily quest awards plus one streak-bonus award of 150 XP, all to the partner.
    const awards = ctx.repository.awards
      .flatMap((entry) => entry.awards)
      .filter((award) => "partner" in award.target);
    expect(awards).toHaveLength(22);
    expect(awards.filter((award) => award.xp === 150)).toHaveLength(1);
    expect(
      ctx.repository.eggs.some((e) => e.domain === `quest:streak:${questDay(START) + 6}`),
    ).toBe(true);
  });
});

describe("POST /quests/reroll", () => {
  it("rerolls one unclaimed daily slot once a day", async () => {
    const ctx = setup();
    await signUp(ctx);
    const before = (await ctx.get("/quests")).body as Listing;
    const res = await ctx.post("/quests/reroll", { slot: 0 });
    expect(res.status).toBe(200);
    const after = res.body as Listing;
    expect(after.rerolledSlot).toBe(0);
    expect(after.rerollAvailable).toBe(false);
    const rerolled = first(after.daily);
    const was = first(before.daily);
    expect(rerolled.rerolled).toBe(true);
    expect(rerolled.templateId).not.toBe(was.templateId);
    expect(rerolled.family).not.toBe(was.family);
    expect(after.daily[1]).toEqual(before.daily[1]);
    expect(after.daily[2]).toEqual(before.daily[2]);

    // A second reroll the same day is refused.
    const again = await ctx.post("/quests/reroll", { slot: 1 });
    expect(again.status).toBe(409);
    expect((again.body as ErrorBody).error.code).toBe("quest_reroll_used");

    // A claimed slot cannot be rerolled; the next day gets a fresh reroll.
    ctx.setNow(START + DAY_MS);
    const day2 = (await ctx.get("/quests")).body as Listing;
    const claimed = first(day2.daily);
    await satisfy(ctx, claimed);
    expect((await ctx.post("/quests/claim", { period: "daily", slot: claimed.slot })).status).toBe(
      200,
    );
    const claimedReroll = await ctx.post("/quests/reroll", { slot: claimed.slot });
    expect(claimedReroll.status).toBe(409);
    expect((claimedReroll.body as ErrorBody).error.code).toBe("quest_claimed");

    expect((await ctx.post("/quests/reroll", { slot: 5 })).status).toBe(400);
    expect((await ctx.post("/quests/reroll", { slot: 0 }, null)).status).toBe(401);
    const limited = setup({ rateLimited: true });
    await signUp(limited);
    expect((await limited.post("/quests/reroll", { slot: 0 })).status).toBe(429);
  });
});

describe("noteQuest after verified actions", () => {
  it("records scout and guard counters only after the action succeeded", async () => {
    const ctx = setup();
    const profile = await signUp(ctx);
    const site = "github.com";
    const biome = lookupBiome(site) as BiomeId;
    const day = questDay(ctx.now());

    const scout = await ctx.post("/scout", { site });
    expect(scout.status).toBe(200);
    expect(ctx.repository.questNotes).toBe(1);
    expect(ctx.repository.questActivity.get(`${USER}:${day}`)).toMatchObject({
      scout: 1,
      [`scout.biome.${biome}`]: 1,
    });

    // Out of energy: the refusal records nothing.
    profile.energy = 0;
    profile.energyUpdatedAt = new Date(ctx.now()).toISOString();
    const refusedScout = await ctx.post("/scout", { site });
    expect(refusedScout.status).toBe(409);
    expect(ctx.repository.questNotes).toBe(1);
    expect(ctx.repository.questActivity.get(`${USER}:${day}`)?.scout).toBe(1);

    profile.energy = 12;
    profile.energyUpdatedAt = new Date(ctx.now()).toISOString();
    const starter = first(ctx.repository.creatures);
    const guard = await ctx.post("/guard", { site, creatureId: starter.id });
    expect(guard.status).toBe(200);
    expect(ctx.repository.questNotes).toBe(2);
    expect(ctx.repository.questActivity.get(`${USER}:${day}`)).toMatchObject({
      guard: 1,
      [`guard.biome.${biome}`]: 1,
    });

    // Unknown creature: refused, nothing recorded.
    const refusedGuard = await ctx.post("/guard", { site, creatureId: crypto.randomUUID() });
    expect(refusedGuard.status).toBe(404);
    expect(ctx.repository.questNotes).toBe(2);
    expect(ctx.repository.questActivity.get(`${USER}:${day}`)?.guard).toBe(1);

    // A wild site's scout also notes the wilds tag (and stores no domain).
    const wild = await ctx.post("/scout", { site: SITE });
    expect(wild.status).toBe(200);
    expect(ctx.repository.questNotes).toBe(3);
    expect(ctx.repository.questActivity.get(`${USER}:${day}`)).toMatchObject({
      scout: 2,
      "scout.biome.reef": 1,
      "scout.wilds": 1,
    });
    expect(JSON.stringify([...ctx.repository.questActivity])).not.toContain("heron");
  });

  it("records catch counters only after a catch attempt succeeded", async () => {
    const ctx = setup();
    await signUp(ctx);
    const pulse = await ctx.world();
    const biomeOf = (domain: string) => DOMAIN_BIOMES[domain] as BiomeId;
    type Spawn = NonNullable<ReturnType<typeof rollWorldSpawn>>;
    const caughtOutcome = (domain: string, spawn: Spawn) =>
      rollCatch(
        catchSeed(GAME_SEED, USER, domain, spawn.slot),
        spawn.rarity,
        spawn.blighted ? BLIGHT.catchChanceFactor : 1,
      );
    let caughtDen: { domain: string; spawn: Spawn } | null = null;
    let escapedDen: { domain: string; spawn: Spawn } | null = null;
    for (const domain of Object.keys(DOMAIN_BIOMES)) {
      const spawn = rollWorldSpawn({
        playerId: USER,
        denKey: domain,
        biome: biomeOf(domain),
        pulse,
      });
      if (!spawn) continue;
      if (!caughtDen && caughtOutcome(domain, spawn)) {
        caughtDen = { domain, spawn };
      }
      if (
        !escapedDen &&
        !caughtOutcome(domain, spawn) &&
        spawn.rarity === "common" &&
        !spawn.genome.shiny
      ) {
        escapedDen = { domain, spawn };
      }
      if (caughtDen && escapedDen) break;
    }
    expect(caughtDen).not.toBeNull();
    expect(escapedDen).not.toBeNull();

    const day = questDay(ctx.now());
    const caught = caughtDen;
    if (!caught) throw new Error("the test expected a caught den");
    const res = await ctx.post("/encounter/catch", { site: caught.domain });
    expect(res.status).toBe(200);
    expect((res.body as { outcome: string }).outcome).toBe("caught");
    expect(ctx.repository.questNotes).toBe(1);
    const counters = ctx.repository.questActivity.get(`${USER}:${day}`);
    if (!counters) throw new Error("the test expected a quest counter row");
    const biome = biomeOf(caught.domain);
    expect(counters.catch).toBe(1);
    expect(counters[`catch.biome.${biome}`]).toBe(1);
    expect(counters["catch.curated"]).toBe(1);
    expect(counters[`catch.phase.${phaseAtHour(biome, pulse.hour)}`]).toBe(1);
    expect(counters[`catch.weather.${biome}.${weatherAt(pulse, biome).id}`]).toBe(1);
    expect(counters[`catch.rarity.${caught.spawn.rarity}`]).toBe(1);
    expect(Object.keys(counters).some((tag) => tag.startsWith("catch.type."))).toBe(true);

    // The same spawn cannot be attempted twice: no extra counter.
    const again = await ctx.post("/encounter/catch", { site: caught.domain });
    expect(again.status).toBe(409);
    expect(ctx.repository.questNotes).toBe(1);
    expect(ctx.repository.questActivity.get(`${USER}:${day}`)?.catch).toBe(1);

    // A common, non-shiny escape succeeded but adds no tags to count.
    const escaped = escapedDen;
    if (!escaped) throw new Error("the test expected an escaped den");
    const esc = await ctx.post("/encounter/catch", { site: escaped.domain });
    expect(esc.status).toBe(200);
    expect((esc.body as { outcome: string }).outcome).toBe("escaped");
    expect(ctx.repository.questActivity.get(`${USER}:${day}`)?.catch).toBe(1);
    expect(ctx.repository.questNotes).toBe(1);
  });

  it("records a cleanse counter only after a cleanse succeeded", async () => {
    const ctx = setup();
    await signUp(ctx);
    const pulse = await ctx.world();
    const grid = decodeBlightGrid(pulse.state.blight?.grid) as Uint8Array;
    const heartCells = new Set(pulse.state.blight?.hearts.map((h) => h.cell));
    const land = blightCells().land;
    const blighted = land.find((c) => grid[c] === 1 && !heartCells.has(c)) as number;
    const biome = cellBiome(blighted) as BiomeId;
    const den = named(LANDMARKS.find((landmark) => landmark.biome === biome)).domain;
    const day = questDay(ctx.now());

    const res = await ctx.post("/cleanse", { site: den, cell: blighted });
    expect(res.status).toBe(200);
    expect((res.body as { outcome: string }).outcome).toBe("cleansed");
    expect(ctx.repository.questNotes).toBe(1);
    expect(ctx.repository.questActivity.get(`${USER}:${day}`)).toMatchObject({
      cleanse: 1,
      [`cleanse.biome.${biome}`]: 1,
    });

    // A clean cell is refused and records nothing.
    const clean = land.find((c) => grid[c] === 0) as number;
    const cleanBiome = cellBiome(clean) as BiomeId;
    const cleanDen = named(LANDMARKS.find((landmark) => landmark.biome === cleanBiome)).domain;
    const refused = await ctx.post("/cleanse", { site: cleanDen, cell: clean });
    expect(refused.status).toBe(409);
    expect(ctx.repository.questNotes).toBe(1);
    expect(ctx.repository.questActivity.get(`${USER}:${day}`)?.cleanse).toBe(1);
  });

  it("records a tend counter only when a KO'd creature was tended", async () => {
    const ctx = setup();
    await signUp(ctx);
    const day = questDay(ctx.now());
    const koCreature: CreatureRecord = {
      id: crypto.randomUUID(),
      ownerId: USER,
      speciesId: "bognewt",
      stats: { vigor: 5, bite: 5, guard: 5, wits: 5 },
      care: 0,
      careDay: null,
      status: "ko",
      koUntil: new Date(ctx.now() + 8 * HOUR_MS).toISOString(),
      createdAt: new Date(ctx.now()).toISOString(),
      koTends: 0,
      lastTendedAt: null,
    };
    ctx.repository.creatures.push(koCreature);
    const res = await ctx.post("/tend", { creatureId: koCreature.id });
    expect(res.status).toBe(200);
    expect(ctx.repository.questNotes).toBe(1);
    expect(ctx.repository.questActivity.get(`${USER}:${day}`)?.tend).toBe(1);

    // A creature that is not KO: refused, nothing recorded.
    const starter = first(ctx.repository.creatures);
    const refused = await ctx.post("/tend", { creatureId: starter.id });
    expect(refused.status).toBe(409);
    expect(ctx.repository.questNotes).toBe(1);
    expect(ctx.repository.questActivity.get(`${USER}:${day}`)?.tend).toBe(1);
  });

  it("keeps the action working when quest_note fails, logging no site", async () => {
    const ctx = setup();
    await signUp(ctx);
    ctx.repository.failQuestNotes = true;
    const errors: unknown[][] = [];
    const spy = vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
      errors.push(args);
    });
    try {
      const res = await ctx.post("/scout", { site: SITE });
      expect(res.status).toBe(200);
      expect(errors.map((args) => String(args[0]))).toContainEqual(
        expect.stringContaining("quest_note_failed"),
      );
      expect(JSON.stringify(errors)).not.toContain("heron");
      expect(res.text).not.toContain("heron");
    } finally {
      spy.mockRestore();
    }
  });
});

describe("quests keep the site out of storage", () => {
  it("stores counters and claims without any domain", async () => {
    const ctx = setup();
    await signUp(ctx);
    const res = await ctx.post("/scout", { site: SITE });
    expect(res.status).toBe(200);
    const stored = JSON.stringify({
      activity: [...ctx.repository.questActivity.entries()],
      weeks: [...ctx.repository.questWeeks.entries()],
      rerolls: [...ctx.repository.questRerolls.entries()],
      claims: ctx.repository.questClaims,
      streaks: [...ctx.repository.questStreaks.entries()],
      responses: res.text,
    });
    for (const fragment of [SITE, "quiet-heron", "heron", "birding"]) {
      expect(stored).not.toContain(fragment);
    }
    expect(ctx.repository.questActivity.get(`${USER}:${questDay(START)}`)?.scout).toBe(1);
  });
});

describe("quests 2.0 (ADR-0255): material rewards and the new counters", () => {
  it("records forage, trade and breed counters through noteQuest", async () => {
    const ctx = setup();
    await signUp(ctx);
    const now = ctx.now();
    await noteQuest(ctx.repository, USER, now, {
      kind: "forage",
      material: "peat",
      biome: "swamp",
    });
    await noteQuest(ctx.repository, USER, now, { kind: "trade", tradeKind: "item" });
    await noteQuest(ctx.repository, USER, now, { kind: "breed" });
    const res = await ctx.get("/quests");
    expect(res.status).toBe(200);
    const state = await ctx.repository.questState({
      userId: USER,
      day: questDay(now),
      week: questWeek(questDay(now)),
      weekStartDay: weekStartDay(questWeek(questDay(now))),
      weekSeed: "seed",
      now,
    });
    expect(state?.dayCounters.forage).toBe(1);
    expect(state?.dayCounters["forage.material.peat"]).toBe(1);
    expect(state?.dayCounters["forage.biome.swamp"]).toBe(1);
    expect(state?.dayCounters.trade).toBe(1);
    expect(state?.dayCounters["trade.item"]).toBe(1);
    expect(state?.dayCounters.breed).toBe(1);
  });

  it("pays the quest's material with its claim, once", async () => {
    const ctx = setup();
    await signUp(ctx);
    const now = ctx.now();
    const result = await ctx.repository.claimQuest({
      userId: USER,
      periodKind: "daily",
      period: questDay(now),
      slot: 0,
      templateId: "forage-biome",
      shells: 15,
      energy: 0,
      xp: 30,
      tp: 0,
      eggSpecies: null,
      material: "peat",
      materialCount: 1,
      day: questDay(now),
      now,
      bonusShells: 100,
      bonusEggSpecies: null,
    });
    expect(result.outcome).toBe("claimed");
    if (result.outcome === "claimed") {
      expect(result.reward.material).toEqual({ id: "peat", count: 1 });
    }
    const again = await ctx.repository.claimQuest({
      userId: USER,
      periodKind: "daily",
      period: questDay(now),
      slot: 0,
      templateId: "forage-biome",
      shells: 15,
      energy: 0,
      xp: 30,
      tp: 0,
      eggSpecies: null,
      material: "peat",
      materialCount: 1,
      day: questDay(now),
      now,
      bonusShells: 100,
      bonusEggSpecies: null,
    });
    expect(again.outcome).toBe("already_claimed");
    const held = await ctx.repository.listMaterials(USER);
    expect(held.find((row) => row.material === "peat")?.count).toBe(1);
  });
});

describe("scroll quest rewards (ADR-0705)", () => {
  async function scrollQuest(ctx: ReturnType<typeof setup>) {
    for (let week = 0; week < 16; week++) {
      ctx.setNow(START + week * 7 * DAY_MS);
      const listing = (await ctx.get("/quests")).body as Listing;
      const quest = listing.weekly.find((q) => q.reward.scroll === "type");
      if (quest) return quest;
    }
    throw new Error("no scroll weekly quest drawn in 16 weeks");
  }

  it("claiming w-win/w-rare/w-dex adds a partner-type scroll that teaches", async () => {
    const ctx = setup();
    await signUp(ctx);
    const quest = await scrollQuest(ctx);
    expect(["w-win", "w-rare", "w-dex"]).toContain(quest.templateId);
    await satisfy(ctx, quest);
    const res = await ctx.post("/quests/claim", { period: "weekly", slot: quest.slot });
    expect(res.status, res.text).toBe(200);
    const claim = res.body as ClaimResponse;
    expect(claim.outcome).toBe("claimed");
    const scrollId = claim.reward.scroll;
    expect(scrollId).toMatch(/^scroll-/);
    expect(claim.reward.scrollShells).toBe(0);
    const profile = ctx.repository.profiles.get(USER);
    expect(profile?.scrolls).toEqual([scrollId]);
    // The starter partner is a mire Bognewt: the scroll must teach it
    // (taught true, or already known from its learnset -- never a refusal).
    const starter = first(ctx.repository.creatures);
    const teach = await ctx.post("/creatures/teach", { creatureId: starter.id, scrollId });
    expect(teach.status, teach.text).toBe(200);
    // A retry grants no second scroll.
    const again = await ctx.post("/quests/claim", { period: "weekly", slot: quest.slot });
    expect((again.body as ClaimResponse).outcome).toBe("already_claimed");
    expect(profile?.scrolls).toEqual([scrollId]);
  });

  it("pays 20 Shells instead when every partner-type scroll is owned", async () => {
    const ctx = setup();
    await signUp(ctx);
    const quest = await scrollQuest(ctx);
    const profile = ctx.repository.profiles.get(USER);
    if (!profile) throw new Error("profile missing");
    profile.scrolls = [
      "scroll-sludge-spit",
      "scroll-mudslap",
      "scroll-bog-surge",
      "scroll-miasma",
      "scroll-mirefield",
      "scroll-leech-mire",
    ];
    const shellsBefore = profile.shells ?? 0;
    await satisfy(ctx, quest);
    const res = await ctx.post("/quests/claim", { period: "weekly", slot: quest.slot });
    expect(res.status, res.text).toBe(200);
    const claim = res.body as ClaimResponse;
    expect(claim.reward.scroll).toBeNull();
    expect(claim.reward.scrollShells).toBe(20);
    expect(profile.shells).toBe(shellsBefore + quest.reward.shells + 20);
    expect(profile.scrolls).toHaveLength(6);
  });
});
