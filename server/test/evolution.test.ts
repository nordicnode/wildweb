import {
  BIOME_IDS,
  DEX_SPECIES_IDS,
  type EvolutionBranch,
  evolutionBranches,
  phaseAtHour,
  speciesBiome,
  weatherAt,
  worldHour,
  xpForLevel,
} from "@wildweb/shared";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app";
import type { CreatureRecord } from "../src/repository";
import { MemoryGameRepository, TEST_EXTENSION_ORIGIN } from "./helpers";

// POST /evolve (ADR-0176): the Worker never reads a biome from the body.
// Weather and phase come from the species' home biome in the stored pulse;
// a biome branch needs a den action by the player in that biome in the
// last 24 h (EVOLUTION.recentDenActionMs), from the server's own records.

const START = Date.UTC(2027, 0, 1, 12);
const USER = "user-1";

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

/**
 * A species and branch whose world condition holds right now in the species'
 * home biome: the pulse weather or the hour's phase there matches the branch.
 */
async function matchingBranch(
  ctx: ReturnType<typeof setup>,
): Promise<{ speciesId: string; branch: EvolutionBranch }> {
  const pulse = await ctx.repository.worldTick(START);
  for (const speciesId of DEX_SPECIES_IDS) {
    const home = speciesBiome(speciesId) ?? "swamp";
    const weather = weatherAt(pulse as never, home).id;
    const phase = phaseAtHour(home, worldHour(START));
    for (const branch of evolutionBranches(speciesId)) {
      if (branch.kind === "weather" && branch.value === weather) {
        return { speciesId, branch };
      }
      if (branch.kind === "phase" && branch.value === phase) {
        return { speciesId, branch };
      }
    }
  }
  throw new Error("no branch matches the current world");
}

/** Records a catch attempt by the player at a wild den of `biome`, `agoMs` ago. */
function denAction(ctx: ReturnType<typeof setup>, biome: string, agoMs: number): void {
  ctx.repository.encounterAttempts.push({
    playerId: USER,
    denKey: `wilds:${biome}:abcd`, // catch rows store wilds:<biome>:<bucket> (ADR-0043)
    slotStart: START - agoMs,
    speciesId: "bognewt",
    rarity: "common",
    caught: true,
    attemptedAt: START - agoMs,
  });
}

const HOUR = 60 * 60 * 1000;

describe("POST /evolve (ADR-0176)", () => {
  it("needs auth, a creature id and a branch", async () => {
    const ctx = setup();
    const friend = await creature(ctx);
    const branch = evolutionBranches("bognewt")[0]?.key;
    expect((await ctx.post({ creatureId: friend.id, branch }, null)).status).toBe(401);
    expect((await ctx.post({ creatureId: "nope", branch })).status).toBe(400);
    expect((await ctx.post({ creatureId: friend.id, branch: "nope" })).status).toBe(400);
  });

  it("evolves when every gate is met and answers the evolved creature", async () => {
    const ctx = setup();
    const { speciesId, branch } = await matchingBranch(ctx);
    const friend = await creature(ctx, {
      speciesId,
      xp: xpForLevel(branch.minLevel),
      bond: branch.minBond,
    });
    const res = await ctx.post({ creatureId: friend.id, branch: branch.key });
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

  it("refuses a level or a bond that is not there yet", async () => {
    const ctx = setup();
    const { speciesId, branch } = await matchingBranch(ctx);
    const lowLevel = await creature(ctx, { speciesId, xp: 0, bond: 100 });
    expect((await ctx.post({ creatureId: lowLevel.id, branch: branch.key })).status).toBe(409);
    const lowBond = await creature(ctx, { speciesId, xp: xpForLevel(branch.minLevel), bond: 0 });
    const refused = await ctx.post({ creatureId: lowBond.id, branch: branch.key });
    expect(refused.status).toBe(409);
    const denied = (await refused.json()) as { error: { code: string; message: string } };
    expect(denied.error.code).toBe("evolution_unmet");
    expect(denied.error.message).toContain("bond");
  });

  it("is idempotent: a repeat answers already_evolved without a second change", async () => {
    const ctx = setup();
    const { speciesId, branch } = await matchingBranch(ctx);
    const friend = await creature(ctx, {
      speciesId,
      xp: xpForLevel(branch.minLevel),
      bond: branch.minBond,
    });
    const first = await ctx.post({ creatureId: friend.id, branch: branch.key });
    expect(first.status).toBe(200);
    const second = await ctx.post({ creatureId: friend.id, branch: branch.key });
    expect(second.status).toBe(200);
    expect(((await second.json()) as { outcome: string }).outcome).toBe("already_evolved");
  });

  it("answers already_evolved on a repeat even after the gates move on", async () => {
    const ctx = setup();
    const { speciesId, branch } = await matchingBranch(ctx);
    const friend = await creature(ctx, {
      speciesId,
      xp: 0,
      bond: 0,
      stage: 1,
      evolution: branch.key,
    });
    const repeat = await ctx.post({ creatureId: friend.id, branch: branch.key });
    expect(repeat.status).toBe(200);
    expect(((await repeat.json()) as { outcome: string }).outcome).toBe("already_evolved");
    const other = evolutionBranches(speciesId).find((b) => b.key !== branch.key);
    const different = await ctx.post({ creatureId: friend.id, branch: other?.key });
    expect(different.status).toBe(409);
    expect(((await different.json()) as { error: { code: string } }).error.code).toBe(
      "already_evolved",
    );
  });

  it("refuses a creature that does not exist and a branch that is not its own", async () => {
    const ctx = setup();
    const { speciesId, branch } = await matchingBranch(ctx);
    const friend = await creature(ctx, { speciesId, xp: 10000, bond: 100 });
    expect(
      (await ctx.post({ creatureId: "11111111-1111-4111-8111-111111111111", branch: branch.key }))
        .status,
    ).toBe(404);
    const foreign = DEX_SPECIES_IDS.filter((id) => id !== speciesId)
      .flatMap((id) => evolutionBranches(id))
      .find((b) => b.key !== branch.key);
    const res = await ctx.post({ creatureId: friend.id, branch: foreign?.key });
    expect([409, 400]).toContain(res.status);
  });

  it("refuses a weather path when the pulse says otherwise, whatever the body claims", async () => {
    const ctx = setup();
    const pulse = await ctx.repository.worldTick(START);
    const species = DEX_SPECIES_IDS.find((id) => {
      const home = speciesBiome(id) ?? "swamp";
      const weather = weatherAt(pulse as never, home).id;
      return evolutionBranches(id).some((b) => b.kind === "weather" && b.value !== weather);
    });
    const home = species ? (speciesBiome(species) ?? "swamp") : "swamp";
    const weather = weatherAt(pulse as never, home).id;
    const branch = species
      ? evolutionBranches(species).find((b) => b.kind === "weather" && b.value !== weather)
      : undefined;
    if (!species || !branch) throw new Error("no mismatching weather branch");
    const friend = await creature(ctx, {
      speciesId: species,
      xp: xpForLevel(branch.minLevel),
      bond: branch.minBond,
    });
    const res = await ctx.post({
      creatureId: friend.id,
      branch: branch.key,
      biome: home,
      weather: branch.value,
    });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("evolution_unmet");
  });

  it("ignores a claimed biome whose weather or phase would satisfy the branch", async () => {
    const ctx = setup();
    const pulse = await ctx.repository.worldTick(START);
    // A weather/phase branch that fails in the species' home biome right now
    // but would pass in some other biome the client could claim to stand in.
    let found: { speciesId: string; branch: EvolutionBranch; claimed: string } | null = null;
    for (const speciesId of DEX_SPECIES_IDS) {
      const home = speciesBiome(speciesId) ?? "swamp";
      for (const branch of evolutionBranches(speciesId)) {
        if (branch.kind !== "weather" && branch.kind !== "phase") continue;
        const at = (biome: (typeof BIOME_IDS)[number]) =>
          branch.kind === "weather"
            ? weatherAt(pulse as never, biome).id
            : phaseAtHour(biome, worldHour(START));
        if (at(home) === branch.value) continue;
        const claimed = BIOME_IDS.find((biome) => biome !== home && at(biome) === branch.value);
        if (claimed) {
          found = { speciesId, branch, claimed };
          break;
        }
      }
      if (found) break;
    }
    if (!found) throw new Error("no branch a claimed biome could satisfy");
    const friend = await creature(ctx, {
      speciesId: found.speciesId,
      xp: xpForLevel(found.branch.minLevel),
      bond: found.branch.minBond,
    });
    const res = await ctx.post({
      creatureId: friend.id,
      branch: found.branch.key,
      biome: found.claimed,
    });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("evolution_unmet");
  });

  it("refuses a biome path on a claimed biome alone, with no recent den action there", async () => {
    const ctx = setup();
    // Hark's case: a swamp creature with a reef branch, claiming biome reef.
    const speciesId =
      DEX_SPECIES_IDS.find(
        (id) =>
          speciesBiome(id) === "swamp" &&
          evolutionBranches(id).some((b) => b.kind === "biome" && b.value === "reef"),
      ) ?? DEX_SPECIES_IDS[0];
    if (!speciesId) throw new Error("no species");
    const branch = evolutionBranches(speciesId).find((b) => b.kind === "biome");
    if (!branch) throw new Error("no biome branch");
    const friend = await creature(ctx, {
      speciesId,
      xp: xpForLevel(branch.minLevel),
      bond: branch.minBond,
    });
    const claimed = await ctx.post({
      creatureId: friend.id,
      branch: branch.key,
      biome: branch.value,
    });
    expect(claimed.status).toBe(409);
    expect(((await claimed.json()) as { error: { code: string } }).error.code).toBe(
      "evolution_unmet",
    );

    // A stale den action (25 h ago, outside the 24 h window) does not count.
    denAction(ctx, branch.value, 25 * HOUR);
    expect((await ctx.post({ creatureId: friend.id, branch: branch.key })).status).toBe(409);

    // A recent den action in another biome does not count either.
    const other = BIOME_IDS.find((biome) => biome !== branch.value) ?? "swamp";
    denAction(ctx, other, HOUR);
    expect((await ctx.post({ creatureId: friend.id, branch: branch.key })).status).toBe(409);

    // A den action in the branch biome inside the window opens the path,
    // with no biome claimed in the body at all.
    denAction(ctx, branch.value, HOUR);
    const res = await ctx.post({ creatureId: friend.id, branch: branch.key });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { outcome: string; creature: CreatureRecord };
    expect(body.outcome).toBe("evolved");
    expect(body.creature.evolution).toBe(branch.key);
  });
});
