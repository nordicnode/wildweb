import {
  type BattleLogV2,
  battleSummaryV2,
  CHALLENGE,
  type StatBlock,
  type TribeId,
} from "@wildweb/shared";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app";
import type { CreatureRecord } from "../src/repository";
import { MemoryGameRepository, TEST_EXTENSION_ORIGIN } from "./helpers";

const T0 = Date.UTC(2027, 0, 1);
const DEN = "youtube.com";
const SEED = "fixed-battle-seed";
const STRONG: StatBlock = { vigor: 10, bite: 12, guard: 6, wits: 8 };
const WEAK: StatBlock = { vigor: 1, bite: 1, guard: 1, wits: 1 };
const ATTACKER = "user-attacker-1";
const DEFENDER = "user-defender-2";
const ONLOOKER = "user-onlooker-3";

type Body = Record<string, unknown> & { error?: { code: string } };

function setup(options: { rateLimited?: boolean } = {}) {
  let nowMs = T0;
  const now = () => nowMs;
  const repository = new MemoryGameRepository(now);
  // Display names are long unique fragments on purpose: the privacy check
  // below asserts they never appear in the response, and a short name ("Bo")
  // collided with genome part ids such as "reed-heron"/"bo-…".
  const principals = new Map([
    ["token-attacker", { userId: ATTACKER, displayName: "Ada" }],
    ["token-defender", { userId: DEFENDER, displayName: "Quin" }],
    ["token-onlooker", { userId: ONLOOKER, displayName: "Rook" }],
  ]);
  const app = createApp({
    tokenVerifier: async (token) => principals.get(token) ?? null,
    repository,
    logger: { info: () => {}, warn: () => {}, error: () => {} },
    gameSeed: "test-game-seed",
    battleSeed: () => SEED,
    now,
    rateLimiter: {
      consume: async () =>
        options.rateLimited
          ? { allowed: false, retryAfterSeconds: 17 }
          : { allowed: true, retryAfterSeconds: 0 },
    },
  });
  const env = { EXTENSION_ORIGIN: TEST_EXTENSION_ORIGIN };

  function creature(ownerId: string, stats: StatBlock) {
    const record: CreatureRecord = {
      id: crypto.randomUUID(),
      ownerId,
      speciesId: "bognewt",
      stats: { ...stats },
      care: 0,
      careDay: null,
      status: "home",
      koUntil: null,
      createdAt: new Date(T0).toISOString(),
    };
    repository.creatures.push(record);
    return record;
  }

  async function player(userId: string, tribe: TribeId, displayName: string) {
    await repository.createProfileIfMissing(userId, displayName);
    await repository.pickTribe(userId, tribe);
  }

  async function challenge(body: Record<string, unknown>, token: string) {
    const res = await app.request(
      "/challenge",
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify(body),
      },
      env,
    );
    return { res, body: (await res.json()) as Body };
  }

  async function battle(denKey: string | null, token: string | null = "token-attacker") {
    const headers = new Headers();
    if (token) {
      headers.set("Authorization", `Bearer ${token}`);
    }
    const query = denKey === null ? "" : `?denKey=${encodeURIComponent(denKey)}`;
    const res = await app.request(`/dens/battle${query}`, { headers }, env);
    return { res, body: (await res.json()) as Body };
  }

  return {
    repository,
    creature,
    player,
    challenge,
    battle,
    setNow: (ms: number) => {
      nowMs = ms;
    },
  };
}

describe("GET /dens/battle (ADR-0105)", () => {
  it("returns the latest stored battle as the challenge BattleLog, with no player ids or names", async () => {
    const ctx = setup();
    await ctx.player(ATTACKER, "mossborn", "Ada");
    await ctx.player(DEFENDER, "emberclaw", "Quin");
    const guard = ctx.creature(DEFENDER, WEAK);
    const guarded = await ctx.repository.guardDen({
      userId: DEFENDER,
      creatureId: guard.id,
      domain: DEN,
      biome: "jungle",
      cost: 0,
      now: T0,
    });
    expect(guarded.outcome).toBe("guarded");
    const attackers = [ctx.creature(ATTACKER, STRONG), ctx.creature(ATTACKER, STRONG)];
    const first = await ctx.challenge(
      { denKey: DEN, creatureIds: attackers.map((a) => a.id), requestId: "req-00000001" },
      "token-attacker",
    );
    expect(first.res.status).toBe(200);
    expect(first.body.winner).toBe("attacker");
    expect(first.body.flipped).toBe(true);

    const latest = await ctx.battle(DEN);
    expect(latest.res.status).toBe(200);
    expect(latest.body).toEqual({
      denKey: DEN,
      winner: first.body.winner,
      flipped: first.body.flipped,
      attackerTribe: "mossborn",
      defenderTribe: "emberclaw",
      createdAt: first.body.createdAt,
      log: first.body.log,
      summary: first.body.summary,
    });
    const text = JSON.stringify(latest.body);
    expect(text).not.toContain(ATTACKER);
    expect(text).not.toContain(DEFENDER);
    expect(text).not.toContain("Ada");
    expect(text).not.toContain("Quin");
    expect(Object.keys(latest.body).sort()).toEqual([
      "attackerTribe",
      "createdAt",
      "defenderTribe",
      "denKey",
      "flipped",
      "log",
      "summary",
      "winner",
    ]);

    // Second battle on the same den, after the flip cooldown: the latest wins.
    ctx.setNow(T0 + CHALLENGE.denCooldownMs + 1000);
    const retaker = ctx.creature(DEFENDER, WEAK);
    const second = await ctx.challenge(
      { denKey: DEN, creatureIds: [retaker.id], requestId: "req-00000002" },
      "token-defender",
    );
    expect(second.res.status).toBe(200);
    expect(second.body.winner).toBe("defender");
    expect(second.body.flipped).toBe(false);
    const after = await ctx.battle(DEN);
    expect(after.res.status).toBe(200);
    expect(after.body).toEqual({
      denKey: DEN,
      winner: "defender",
      flipped: false,
      attackerTribe: "emberclaw",
      defenderTribe: "mossborn",
      createdAt: second.body.createdAt,
      log: second.body.log,
      summary: battleSummaryV2(second.body.log as BattleLogV2, "defender").lines,
    });
    expect(after.body.log).not.toEqual(first.body.log);
  });

  it("writes the summary in the reader's own voice: challenger, den holder, or bystander", async () => {
    const ctx = setup();
    await ctx.player(ATTACKER, "mossborn", "Ada");
    await ctx.player(DEFENDER, "emberclaw", "Quin");
    const guard = ctx.creature(DEFENDER, WEAK);
    await ctx.repository.guardDen({
      userId: DEFENDER,
      creatureId: guard.id,
      domain: DEN,
      biome: "jungle",
      cost: 0,
      now: T0,
    });
    const attackers = [ctx.creature(ATTACKER, STRONG)];
    const fought = await ctx.challenge(
      { denKey: DEN, creatureIds: attackers.map((a) => a.id), requestId: "req-00000001" },
      "token-attacker",
    );
    expect(fought.res.status).toBe(200);

    const first = (body: Body) => String(((body.summary as string[] | null) ?? [])[0] ?? "");
    const asAttacker = await ctx.battle(DEN, "token-attacker");
    const asDefender = await ctx.battle(DEN, "token-defender");
    const asOnlooker = await ctx.battle(DEN, "token-onlooker");
    const log = asAttacker.body.log as BattleLogV2;

    expect(asAttacker.body.summary).toEqual(battleSummaryV2(log, "attacker").lines);
    expect(asDefender.body.summary).toEqual(battleSummaryV2(log, "defender").lines);
    expect(asOnlooker.body.summary).toEqual(battleSummaryV2(log, "none").lines);
    expect(asAttacker.body.summary).not.toEqual(asDefender.body.summary);
    expect(first(asOnlooker.body)).toContain("the attacker's");
    expect(first(asOnlooker.body)).not.toContain("your");
    expect(JSON.stringify(asOnlooker.body.summary)).not.toContain(ONLOOKER);
  });

  it("answers 404 no_battle for an unknown den or malformed key, and reads wilds keys without a site", async () => {
    const ctx = setup();
    await ctx.player(ATTACKER, "mossborn", "Ada");
    await ctx.player(DEFENDER, "emberclaw", "Quin");
    const guard = ctx.creature(DEFENDER, WEAK);
    await ctx.repository.guardDen({
      userId: DEFENDER,
      creatureId: guard.id,
      domain: DEN,
      biome: "jungle",
      cost: 0,
      now: T0,
    });
    const attackers = [ctx.creature(ATTACKER, STRONG)];
    const first = await ctx.challenge(
      { denKey: DEN, creatureIds: attackers.map((a) => a.id), requestId: "req-00000001" },
      "token-attacker",
    );
    expect(first.res.status).toBe(200);

    const unknown = [
      "github.com",
      `wilds:jungle:${"a".repeat(64)}`,
      "not a den",
      "wilds:jungle:short",
    ];
    for (const key of unknown) {
      const res = await ctx.battle(key);
      expect(res.res.status, key).toBe(404);
      expect(res.body.error?.code, key).toBe("no_battle");
    }

    // A wilds battle is served by den key alone: no site or DNS lookup needed.
    const wildKey = `wilds:reef:${"b".repeat(64)}`;
    const stored = ctx.repository.battles[0];
    if (!stored) {
      throw new Error("expected a stored battle");
    }
    ctx.repository.battles.push({
      ...stored,
      id: "wild-battle-1",
      denDomain: wildKey,
      createdAt: new Date(T0 + 60_000).toISOString(),
    });
    const wild = await ctx.battle(wildKey);
    expect(wild.res.status).toBe(200);
    expect(wild.body).toMatchObject({ denKey: wildKey, log: first.body.log });
  });

  it("requires auth, validates denKey and rate-limits", async () => {
    const ctx = setup();
    const unauth = await ctx.battle(DEN, null);
    expect(unauth.res.status).toBe(401);
    expect(unauth.body.error?.code).toBe("unauthorized");

    const missing = await ctx.battle(null);
    expect(missing.res.status).toBe(400);
    expect(missing.body.error?.code).toBe("bad_request");
    const empty = await ctx.battle("");
    expect(empty.res.status).toBe(400);
    expect(empty.body.error?.code).toBe("bad_request");

    const limited = setup({ rateLimited: true });
    const res = await limited.battle(DEN);
    expect(res.res.status).toBe(429);
    expect(res.body.error?.code).toBe("rate_limited");
    expect(res.res.headers.get("Retry-After")).toBe("17");
  });
});
