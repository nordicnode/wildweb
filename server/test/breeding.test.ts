import {
  breed,
  type CreatureGenome,
  type CreatureSpeciesId,
  encodeGenes,
  founderGenome,
  inheritTraining,
  readProgress,
  validateGenome,
} from "@wildweb/shared";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app";
import { breedSeed } from "../src/breeding";
import { createCaptureLogger, type LogRecord } from "../src/logging";
import type { CreatureRecord } from "../src/repository";
import { MemoryGameRepository, TEST_EXTENSION_ORIGIN } from "./helpers";

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const START = Date.UTC(2027, 0, 5, 12);
const GAME_SEED = "test-game-seed";
const USER = "user-1";
const OTHER = "user-2";

function setup(options: { rateLimited?: boolean } = {}) {
  let nowMs = START;
  const now = () => nowMs;
  const repository = new MemoryGameRepository(now);
  const records: LogRecord[] = [];
  let limiterCalls = 0;
  const app = createApp({
    tokenVerifier: async (token) =>
      token === "token-user"
        ? { userId: USER, displayName: "Ada" }
        : token === "token-other"
          ? { userId: OTHER, displayName: null }
          : null,
    repository,
    logger: createCaptureLogger(records),
    gameSeed: GAME_SEED,
    now,
    rateLimiter: {
      consume: async () => {
        limiterCalls += 1;
        return options.rateLimited
          ? { allowed: false, retryAfterSeconds: 7 }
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
  const breedRequest = (body: unknown, token: string | null = "token-user") =>
    request("/breed", { method: "POST", body: JSON.stringify(body) }, token);
  return {
    repository,
    records,
    request,
    breed: breedRequest,
    setNow: (ms: number) => {
      nowMs = ms;
    },
    limiterCalls: () => limiterCalls,
  };
}

async function addCreature(
  ctx: ReturnType<typeof setup>,
  options: {
    ownerId?: string;
    speciesId?: CreatureSpeciesId;
    genome?: CreatureGenome | null;
    genes?: string;
    temperament?: string;
    status?: "home" | "posted" | "ko";
    koUntil?: string | null;
    bredAt?: string | null;
  } = {},
): Promise<CreatureRecord> {
  const ownerId = options.ownerId ?? USER;
  if (!ctx.repository.profiles.has(ownerId)) {
    await ctx.repository.createProfileIfMissing(ownerId, "Ada");
  }
  const creature: CreatureRecord = {
    id: crypto.randomUUID(),
    ownerId,
    speciesId: options.speciesId ?? "bognewt",
    stats: { vigor: 5, bite: 5, guard: 4, wits: 4 },
    care: 0,
    careDay: null,
    status: options.status ?? "home",
    koUntil: options.koUntil ?? null,
    createdAt: new Date(START).toISOString(),
    ...(options.genome !== undefined ? { genome: options.genome } : {}),
    ...(options.genes !== undefined ? { genes: options.genes } : {}),
    ...(options.temperament !== undefined ? { temperament: options.temperament } : {}),
    ...(options.bredAt !== undefined ? { bredAt: options.bredAt } : {}),
  };
  ctx.repository.creatures.push(creature);
  return creature;
}

interface BreedResponse {
  egg: { id: string; speciesId: string; hatchAt: string; bred: boolean };
  replayed: boolean;
}

const codeOf = (res: { body: unknown }) => (res.body as { error: { code: string } }).error.code;

function expectedChild(a: CreatureRecord, b: CreatureRecord, requestId: string, userId = USER) {
  const seed = breedSeed(GAME_SEED, userId, requestId);
  const genome = breed(
    a.genome ?? founderGenome(a.speciesId),
    b.genome ?? founderGenome(b.speciesId),
    seed,
  ).child;
  const pa = readProgress(a);
  const pb = readProgress(b);
  const inherited = inheritTraining(
    { genes: pa.genes, temperament: pa.temperament },
    { genes: pb.genes, temperament: pb.temperament },
    seed,
  );
  return {
    genome,
    training: { genes: encodeGenes(inherited.genes), temperament: inherited.temperament },
  };
}

describe("POST /breed (ADR-0103)", () => {
  it("requires auth, valid ids and a requestId, and is rate-limited", async () => {
    const ctx = setup();
    const a = await addCreature(ctx);
    const b = await addCreature(ctx);
    expect(
      (await ctx.breed({ parentA: a.id, parentB: b.id, requestId: "req-12345678" }, null)).status,
    ).toBe(401);
    expect(
      (await ctx.breed({ parentA: "nope", parentB: b.id, requestId: "req-12345678" })).status,
    ).toBe(400);
    expect((await ctx.breed({ parentA: a.id, parentB: b.id, requestId: "short" })).status).toBe(
      400,
    );
    const same = await ctx.breed({ parentA: a.id, parentB: a.id, requestId: "req-12345678" });
    expect(same.status).toBe(400);
    expect(codeOf(same)).toBe("same_parent");

    const limited = setup({ rateLimited: true });
    const c = await addCreature(limited);
    const d = await addCreature(limited);
    const res = await limited.breed({ parentA: c.id, parentB: d.id, requestId: "req-12345678" });
    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toBe("7");
    expect(limited.limiterCalls()).toBe(1);
  });

  it("breeds two parents into an egg with the shared seed; parents only gain bred_at", async () => {
    const ctx = setup();
    const a = await addCreature(ctx, { genes: "1111111", temperament: "steady" });
    const b = await addCreature(ctx, {
      speciesId: "glowmoth",
      genes: "2222222",
      temperament: "bold",
    });
    const requestId = "req-00000001";
    const res = await ctx.breed({ parentA: a.id, parentB: b.id, requestId });
    expect(res.status).toBe(200);
    const body = res.body as BreedResponse;
    const expected = expectedChild(a, b, requestId);
    expect(body.replayed).toBe(false);
    expect(body.egg).toMatchObject({
      speciesId: expected.genome.body,
      hatchAt: new Date(START + DAY).toISOString(),
      bred: true,
    });

    expect(ctx.repository.eggs).toHaveLength(1);
    expect(ctx.repository.eggs[0]).toMatchObject({
      ownerId: USER,
      speciesId: expected.genome.body,
      domain: "breed",
      foundAt: START,
      requestId,
      genome: expected.genome,
      training: expected.training,
    });
    expect(a.bredAt).toBe(new Date(START).toISOString());
    expect(b.bredAt).toBe(new Date(START).toISOString());
    expect(a.genes).toBe("1111111");
    expect(b.temperament).toBe("bold");
    expect(ctx.repository.creatures).toHaveLength(2);

    // The egg is listed as bred and hatches into the child after 24 h.
    const me = await ctx.request("/me");
    expect((me.body as { eggs: Array<{ bred: boolean; id: string }> }).eggs).toEqual([
      expect.objectContaining({ id: body.egg.id, bred: true }),
    ]);
    ctx.setNow(START + DAY);
    const hatched = await ctx.request("/eggs/hatch", {
      method: "POST",
      body: JSON.stringify({ eggId: body.egg.id }),
    });
    expect(hatched.status).toBe(200);
    const creature = (hatched.body as { creature: CreatureRecord }).creature;
    expect(creature.genome).toEqual(expected.genome);
    expect(creature.genes).toBe(expected.training.genes);
    expect(creature.temperament).toBe(expected.training.temperament);
  });

  it("is deterministic per requestId and ignores a client-sent genome", async () => {
    const first = setup();
    const a1 = await addCreature(first, { genes: "1111111", temperament: "steady" });
    const b1 = await addCreature(first, { speciesId: "glowmoth" });
    const one = await first.breed({ parentA: a1.id, parentB: b1.id, requestId: "req-same-0001" });
    expect(one.status).toBe(200);
    const eggOne = first.repository.eggs[0];

    const second = setup();
    const a2 = await addCreature(second, { genes: "1111111", temperament: "steady" });
    const b2 = await addCreature(second, { speciesId: "glowmoth" });
    const two = await second.breed({
      parentA: a2.id,
      parentB: b2.id,
      requestId: "req-same-0001",
      // A modified client sending its own child is ignored.
      genome: { v: 1, body: "glowmoth" },
      speciesId: "glowmoth",
    });
    expect(two.status).toBe(200);
    const eggTwo = second.repository.eggs[0];
    expect(eggTwo?.genome).toEqual(eggOne?.genome);
    expect(eggTwo?.training).toEqual(eggOne?.training);
    expect((two.body as BreedResponse).egg.speciesId).toBe(eggOne?.speciesId);
  });

  it("refuses a knocked-out parent and a parent that is not yours", async () => {
    const ctx = setup();
    const a = await addCreature(ctx);
    const resting = await addCreature(ctx, {
      status: "ko",
      koUntil: new Date(START + 5 * HOUR).toISOString(),
    });
    const ko = await ctx.breed({ parentA: a.id, parentB: resting.id, requestId: "req-00000001" });
    expect(ko.status).toBe(409);
    expect(codeOf(ko)).toBe("creature_ko");

    // A KO whose time has passed reads as home and may breed.
    const recovered = await addCreature(ctx, {
      status: "ko",
      koUntil: new Date(START - 1).toISOString(),
    });
    const ok = await ctx.breed({
      parentA: a.id,
      parentB: recovered.id,
      requestId: "req-00000002",
    });
    expect(ok.status).toBe(200);

    const theirs = await addCreature(ctx, { ownerId: OTHER });
    const notMine = await ctx.breed({
      parentA: a.id,
      parentB: theirs.id,
      requestId: "req-00000003",
    });
    expect(notMine.status).toBe(404);
    expect(codeOf(notMine)).toBe("creature_not_found");

    const unknown = await ctx.breed({
      parentA: a.id,
      parentB: crypto.randomUUID(),
      requestId: "req-00000004",
    });
    expect(unknown.status).toBe(404);
    expect(codeOf(unknown)).toBe("creature_not_found");
  });

  it("enforces the 72 h cooldown per parent and the daily cap of 2", async () => {
    const ctx = setup();
    const a = await addCreature(ctx);
    const b = await addCreature(ctx);
    const c = await addCreature(ctx);
    const d = await addCreature(ctx);
    const e = await addCreature(ctx);
    const f = await addCreature(ctx);

    expect(
      (await ctx.breed({ parentA: a.id, parentB: b.id, requestId: "req-00000001" })).status,
    ).toBe(200);

    const cooling = await ctx.breed({ parentA: a.id, parentB: c.id, requestId: "req-00000002" });
    expect(cooling.status).toBe(409);
    expect(codeOf(cooling)).toBe("breed_cooldown");
    expect(cooling.headers.get("Retry-After")).toBe(String(72 * 3600));

    expect(
      (await ctx.breed({ parentA: c.id, parentB: d.id, requestId: "req-00000003" })).status,
    ).toBe(200);

    const capped = await ctx.breed({ parentA: e.id, parentB: f.id, requestId: "req-00000004" });
    expect(capped.status).toBe(409);
    expect(codeOf(capped)).toBe("breed_cap");

    // After the cooldown and on the next UTC day, the same parent may breed again.
    ctx.setNow(START + 72 * HOUR);
    const again = await ctx.breed({ parentA: a.id, parentB: c.id, requestId: "req-00000005" });
    expect(again.status).toBe(200);
  });

  it("answers a retried requestId with the same egg and lays no second one", async () => {
    const ctx = setup();
    const a = await addCreature(ctx);
    const b = await addCreature(ctx);
    const requestId = "req-retry-0001";
    const first = await ctx.breed({ parentA: a.id, parentB: b.id, requestId });
    expect(first.status).toBe(200);
    const eggId = (first.body as BreedResponse).egg.id;

    ctx.setNow(START + HOUR);
    const retry = await ctx.breed({ parentA: a.id, parentB: b.id, requestId });
    expect(retry.status).toBe(200);
    const body = retry.body as BreedResponse;
    expect(body.replayed).toBe(true);
    expect(body.egg.id).toBe(eggId);
    expect(ctx.repository.eggs).toHaveLength(1);
    expect(a.bredAt).toBe(new Date(START).toISOString());
  });

  it("falls back to the founder genome when a stored parent genome is invalid", async () => {
    const ctx = setup();
    const bad = { v: 99, body: "bognewt" } as unknown as CreatureGenome;
    const a = await addCreature(ctx, { genome: bad });
    const b = await addCreature(ctx, { speciesId: "glowmoth" });
    const res = await ctx.breed({ parentA: a.id, parentB: b.id, requestId: "req-bad-00001" });
    expect(res.status).toBe(200);
    const expected = breed(
      founderGenome("bognewt"),
      founderGenome("glowmoth"),
      breedSeed(GAME_SEED, USER, "req-bad-00001"),
    ).child;
    expect(ctx.repository.eggs[0]?.genome).toEqual(expected);
  });

  it("gives a child no features when the parents carry switched-off features", async () => {
    const ctx = setup();
    const withFeature = (): CreatureGenome => ({
      ...founderGenome("jaguar-cub"),
      features: { top: { kind: "horns-ram", size: 1 } },
    });
    const aGenome = withFeature();
    const bGenome = withFeature();
    expect(validateGenome(aGenome)).toEqual([]);
    expect(validateGenome(bGenome)).toEqual([]);
    const a = await addCreature(ctx, { speciesId: "jaguar-cub", genome: aGenome });
    const b = await addCreature(ctx, { speciesId: "jaguar-cub", genome: bGenome });
    const res = await ctx.breed({ parentA: a.id, parentB: b.id, requestId: "req-feat-0001" });
    expect(res.status).toBe(200);
    const genome = ctx.repository.eggs[0]?.genome as CreatureGenome;
    expect(genome.features === undefined || Object.keys(genome.features).length === 0).toBe(true);
  });
});
