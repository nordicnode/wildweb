import { RENOWN_AWARDS, SEASON_RULES } from "@wildweb/shared";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app";
import { noteRenown } from "../src/seasons";
import { MemoryGameRepository, TEST_EXTENSION_ORIGIN } from "./helpers";

// Seasons v1 on the Worker (ADR-0161): the public /season feed, the Renown
// hook with the underdog and final-72h multipliers, and the daily tick mirror.

const DAY = 86_400_000;
const HOUR = 3_600_000;
// Season 1 starts 2027-01-04 00:00 UTC; pick a moment in the open phase.
const OPEN_AT = Date.UTC(2027, 1, 10, 12); // in season 1's final 72h (ends 2027-02-01? no: season 1 ends 2027-02-01)
const SEASON_ONE_OPEN = Date.UTC(2027, 0, 15, 12);
const SEASON_ONE_FINAL = Date.UTC(2027, 0, 31, 12);
const SEASON_TWO_START = Date.UTC(2027, 1, 1, 0, 5);

function setup(nowStart = SEASON_ONE_OPEN) {
  let nowMs = nowStart;
  const now = () => nowMs;
  const repository = new MemoryGameRepository(now);
  const app = createApp({
    tokenVerifier: async () => ({ userId: "ada", displayName: "Ada" }),
    repository,
    logger: { info: () => {}, warn: () => {}, error: () => {} },
    now,
    rateLimiter: { consume: async () => ({ allowed: true, retryAfterSeconds: 0 }) },
  });
  const env = { EXTENSION_ORIGIN: TEST_EXTENSION_ORIGIN };
  return { repository, app, env, now, setNow: (ms: number) => (nowMs = ms) };
}

describe("GET /season", () => {
  it("serves the clock, standings, top players and archive publicly", async () => {
    const ctx = setup();
    await ctx.repository.createProfileIfMissing("ada", "Ada");
    await ctx.repository.pickTribe("ada", "mossborn");
    const profile = ctx.repository.profiles.get("ada");
    if (profile) {
      profile.renown = 42;
    }
    const res = await ctx.app.request("/season", {}, ctx.env);
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("public, max-age=300");
    const body = (await res.json()) as {
      number: number;
      phase: string;
      renownDailyCap: number;
      top: Array<{ name: string; renown: number; tribe: string | null }>;
    };
    expect(body.number).toBe(1);
    expect(body.phase).toBe("open");
    expect(body.renownDailyCap).toBe(60);
    expect(body.top[0]).toEqual({ name: "Ada", renown: 42, tribe: "mossborn" });
  });
});

describe("Renown", () => {
  it("pays the base award and x1.25 for the underdog", async () => {
    const ctx = setup();
    await ctx.repository.createProfileIfMissing("ada", "Ada");
    await ctx.repository.pickTribe("ada", "mossborn");
    // Another tribe holds every den: Mossborn is the underdog.
    await ctx.repository.createProfileIfMissing("bo", "Bo");
    await ctx.repository.pickTribe("bo", "emberclaw");
    const guard = {
      id: crypto.randomUUID(),
      ownerId: "bo",
      speciesId: "bognewt" as const,
      stats: { vigor: 4, bite: 2, guard: 12, wits: 2 },
      care: 0,
      careDay: null,
      status: "home" as const,
      koUntil: null,
      createdAt: new Date(ctx.now()).toISOString(),
    };
    ctx.repository.creatures.push(guard);
    await ctx.repository.guardDen({
      userId: "bo",
      creatureId: guard.id,
      domain: "youtube.com",
      biome: "jungle",
      cost: 0,
      now: ctx.now(),
    });
    const repo = ctx.repository;
    const underdog = await noteRenown(repo, "ada", ctx.now(), "catch");
    expect(underdog).toBe(Math.floor((RENOWN_AWARDS.catch * 12_500) / 10_000));
    // Bo is the controller, so its award is the plain base amount.
    const controller = await noteRenown(repo, "bo", ctx.now(), "catch");
    expect(controller).toBe(RENOWN_AWARDS.catch);
  });

  it("pays x1.5 for the underdog in the final 72 hours and caps at 60 a day", async () => {
    const ctx = setup(SEASON_ONE_FINAL);
    await ctx.repository.createProfileIfMissing("ada", "Ada");
    await ctx.repository.pickTribe("ada", "mossborn");
    await ctx.repository.createProfileIfMissing("bo", "Bo");
    await ctx.repository.pickTribe("bo", "emberclaw");
    const guard = {
      id: crypto.randomUUID(),
      ownerId: "bo",
      speciesId: "bognewt" as const,
      stats: { vigor: 4, bite: 2, guard: 12, wits: 2 },
      care: 0,
      careDay: null,
      status: "home" as const,
      koUntil: null,
      createdAt: new Date(ctx.now()).toISOString(),
    };
    ctx.repository.creatures.push(guard);
    await ctx.repository.guardDen({
      userId: "bo",
      creatureId: guard.id,
      domain: "youtube.com",
      biome: "jungle",
      cost: 0,
      now: ctx.now(),
    });
    const first = await noteRenown(ctx.repository, "ada", ctx.now(), "catch");
    expect(first).toBe(Math.floor((RENOWN_AWARDS.catch * 15_000) / 10_000));
    let total = first;
    for (let i = 0; i < 40; i++) {
      total += await noteRenown(ctx.repository, "ada", ctx.now(), "catch");
    }
    expect(total).toBe(SEASON_RULES.dailyCap);
    expect(ctx.repository.profiles.get("ada")?.renown).toBe(60);
    // A new UTC day refills the cap.
    const next = await noteRenown(ctx.repository, "ada", ctx.now() + DAY, "catch");
    expect(next).toBeGreaterThan(0);
  });

  it("archives the season and resets dens and Renown when the next one opens", async () => {
    const ctx = setup();
    await ctx.repository.seasonApplyTick(ctx.now());
    await ctx.repository.createProfileIfMissing("ada", "Ada");
    await ctx.repository.pickTribe("ada", "mossborn");
    const profile = ctx.repository.profiles.get("ada");
    if (profile) {
      profile.renown = 80;
    }
    const guard = {
      id: crypto.randomUUID(),
      ownerId: "ada",
      speciesId: "bognewt" as const,
      stats: { vigor: 4, bite: 2, guard: 12, wits: 2 },
      care: 0,
      careDay: null,
      status: "home" as const,
      koUntil: null,
      createdAt: new Date(ctx.now()).toISOString(),
    };
    ctx.repository.creatures.push(guard);
    ctx.setNow(SEASON_TWO_START - HOUR);
    await ctx.repository.guardDen({
      userId: "ada",
      creatureId: guard.id,
      domain: "youtube.com",
      biome: "jungle",
      cost: 0,
      now: ctx.now(),
    });
    ctx.setNow(SEASON_TWO_START);
    const tick = await ctx.repository.seasonApplyTick(ctx.now());
    expect(tick).toEqual({ season: 2, started: true, archived: [1] });
    const state = await ctx.repository.seasonState(ctx.now());
    expect(state.number).toBe(2);
    expect(state.phase).toBe("land-rush");
    expect(state.archive[0]?.winnerTribe).toBe("mossborn");
    expect(ctx.repository.profiles.get("ada")?.renown).toBe(0);
    expect([...ctx.repository.dens.values()].every((den) => den.ownerTribe === null)).toBe(true);
    expect(guard.status).toBe("home");
  });
});
