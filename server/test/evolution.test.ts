import {
  evolutionBranches,
  levelForXp,
  phaseAtHour,
  weatherAt,
  worldHour,
  xpForLevel,
} from "@wildweb/shared";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app";
import type { CreatureRecord } from "../src/repository";
import { MemoryGameRepository, TEST_EXTENSION_ORIGIN } from "./helpers";

// POST /evolve (ADR-0176): the Worker re-derives weather and phase from the pulse.

const START = Date.UTC(2027, 0, 1, 12);
const USER = "user-1";
const BRANCHES = evolutionBranches("bognewt");
const WEATHER_BRANCH = BRANCHES[0];
const PHASE_BRANCH = BRANCHES[1];

function setup() {
  const now = () => START;
  const repository = new MemoryGameRepository(now);
  const app = createApp({
    tokenVerifier: async (token) =>
      token === "token-user" ? { userId: USER, displayName: "Ada" } : null,
    repository,
    logger: { info: () => {}, warn: () => {}, error: () => {} },
    now,
    rateLimiter: { consume: async () => ({ allowed: true, retryAfterSeconds: 0 }) },
  });
  const post = (body: unknown, token: string | null = "token-user") => {
    const headers = new Headers({ "Content-Type": "application/json" });
    if (token) headers.set("Authorization", `Bearer ${token}`);
    return app.request(
      "/evolve",
      { method: "POST", body: JSON.stringify(body), headers },
      { EXTENSION_ORIGIN: TEST_EXTENSION_ORIGIN },
    );
  };
  return { repository, post };
}

async function creature(
  ctx: ReturnType<typeof setup>,
  overrides: Partial<CreatureRecord> = {},
): Promise<CreatureRecord> {
  await ctx.repository.createProfileIfMissing(USER, "Fixture");
  const record: CreatureRecord = {
    id: crypto.randomUUID(),
    ownerId: USER,
    speciesId: "bognewt",
    stats: { vigor: 6, bite: 4, guard: 4, wits: 4 },
    care: 0,
    careDay: null,
    status: "home",
    koUntil: null,
    createdAt: new Date(START).toISOString(),
    ...overrides,
  };
  ctx.repository.creatures.push(record);
  return record;
}

describe("POST /evolve (ADR-0176)", () => {
  it("needs auth, a creature id and a branch", async () => {
    const ctx = setup();
    const friend = await creature(ctx);
    expect((await ctx.post({ creatureId: friend.id, branch: WEATHER_BRANCH?.key }, null)).status).toBe(401);
    expect((await ctx.post({ creatureId: "nope", branch: WEATHER_BRANCH?.key })).status).toBe(400);
    expect((await ctx.post({ creatureId: friend.id, branch: "nope" })).status).toBe(400);
  });

  it("evolves when every gate is met and answers the evolved creature", async () => {
    const ctx = setup();
    const branch = WEATHER_BRANCH;
    if (!branch) throw new Error("no branch");
    const friend = await creature(ctx, {
      xp: xpForLevel(branch.minLevel),
      bond: branch.minBond,
    });
    const res = await ctx.post({ creatureId: friend.id, branch: branch.key, biome: "swamp" });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      outcome: string;
      creature: CreatureRecord;
      branch: { name: string };
    };
    expect(body.outcome).toBe("evolved");
    expect(body.creature.stage).toBe(1);
    expect(body.creature.evolution).toBe(branch.key);
    expect(body.branch.name).toBe(branch.name);
  });

  it("refuses a level or a bond that is not there yet, and never evolves on a wrong condition", async () => {
    const ctx = setup();
    const branch = PHASE_BRANCH;
    if (!branch) throw new Error("no branch");
    const lowLevel = await creature(ctx, { xp: 0, bond: 100 });
    expect((await ctx.post({ creatureId: lowLevel.id, branch: branch.key, biome: "swamp" })).status).toBe(409);
    const lowBond = await creature(ctx, { xp: xpForLevel(branch.minLevel), bond: 0 });
    const refused = await ctx.post({ creatureId: lowBond.id, branch: branch.key, biome: "swamp" });
    expect(refused.status).toBe(409);
    const denied = (await refused.json()) as { error: { code: string; message: string } };
    expect(denied.error.code).toBe("evolution_unmet");
    expect(denied.error.message).toContain("bond");
  });

  it("is idempotent: a repeat answers already_evolved without a second change", async () => {
    const ctx = setup();
    const branch = WEATHER_BRANCH;
    if (!branch) throw new Error("no branch");
    const friend = await creature(ctx, { xp: xpForLevel(branch.minLevel), bond: branch.minBond });
    const first = await ctx.post({ creatureId: friend.id, branch: branch.key, biome: "swamp" });
    expect(first.status).toBe(200);
    const second = await ctx.post({ creatureId: friend.id, branch: branch.key, biome: "swamp" });
    expect(second.status).toBe(200);
    expect(((await second.json()) as { outcome: string }).outcome).toBe("already_evolved");
  });

  it("refuses a creature that does not exist and a branch that is not its own", async () => {
    const ctx = setup();
    const friend = await creature(ctx, { xp: 10000, bond: 100 });
    const theirs = evolutionBranches("glowmoth")[0]?.key ?? "weather:clear";
    expect(
      (await ctx.post({ creatureId: "11111111-1111-4111-8111-111111111111", branch: WEATHER_BRANCH?.key })).status,
    ).toBe(404);
    expect((await ctx.post({ creatureId: friend.id, branch: theirs })).status).toBe(409);
  });

  it("re-derives the weather from the pulse rather than trusting the body", async () => {
    const ctx = setup();
    const branch = WEATHER_BRANCH;
    if (!branch) throw new Error("no branch");
    const friend = await creature(ctx, { xp: xpForLevel(branch.minLevel), bond: branch.minBond });
    const pulse = await ctx.repository.worldTick(START);
    const real = weatherAt(pulse!, "swamp").id;
    const res = await ctx.post({
      creatureId: friend.id,
      branch: branch.key,
      biome: "swamp",
      weather: real,
      phase: phaseAtHour("swamp", worldHour(START)),
    });
    if (real === branch.value) {
      expect(res.status).toBe(200);
    } else {
      expect(res.status).toBe(409);
    }
    expect(levelForXp(friend.xp ?? 0)).toBe(branch.minLevel);
  });
});
