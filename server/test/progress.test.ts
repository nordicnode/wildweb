import {
  bridgeBattleStats,
  campXpFor,
  readProgress,
  STATS_BRIDGE,
  type StoredBattleInput,
  simulateBattle,
  type TribeId,
  toStoredBattleInput,
  XP_AWARDS,
  xpForLevel,
} from "@wildweb/shared";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app";
import type { CreatureRecord } from "../src/repository";
import { MemoryGameRepository, TEST_EXTENSION_ORIGIN } from "./helpers";

// Creature depth D2 (ADR-0040): XP/TP from play, training, and the stats
// bridge that feeds new challenges into the unchanged battle sim v1.

const T0 = Date.UTC(2027, 0, 1);
const DEN = "youtube.com";

type Body = Record<string, unknown> & { error?: { code: string } };

function setup() {
  const repository = new MemoryGameRepository(() => T0);
  const principals = new Map([
    ["token-a", { userId: "attacker", displayName: "Ada" }],
    ["token-d", { userId: "defender", displayName: "Bo" }],
  ]);
  const app = createApp({
    tokenVerifier: async (token) => principals.get(token) ?? null,
    repository,
    logger: { info: () => {}, warn: () => {}, error: () => {} },
    gameSeed: "test-game-seed",
    battleSeed: () => "fixed-seed",
    now: () => T0,
    rateLimiter: { consume: async () => ({ allowed: true, retryAfterSeconds: 0 }) },
  });
  // This suite pins the frozen v1 bridge path (ADR-0040/0113): turn the v2
  // rule flag off so /challenge keeps storing version-1 battles here.
  const env = { EXTENSION_ORIGIN: TEST_EXTENSION_ORIGIN, BATTLE_RULES: "" };

  function creature(
    ownerId: string,
    speciesId = "bognewt",
    extra: Partial<CreatureRecord> = {},
  ): CreatureRecord {
    const record: CreatureRecord = {
      id: crypto.randomUUID(),
      ownerId,
      speciesId,
      stats: { vigor: 5, bite: 5, guard: 5, wits: 5 },
      care: 0,
      careDay: null,
      status: "home",
      koUntil: null,
      createdAt: new Date(T0).toISOString(),
      genes: "8888888",
      temperament: "steady",
      xp: xpForLevel(10),
      tp: { vigor: 0, stamina: 0, bite: 0, guard: 0, spark: 0, ward: 0, wits: 0 },
      tpUnspent: 0,
      ...extra,
    };
    repository.creatures.push(record);
    return record;
  }

  async function player(userId: string, tribe: TribeId) {
    await repository.createProfileIfMissing(userId, userId);
    await repository.pickTribe(userId, tribe);
  }

  async function post(path: string, body: unknown, token = "token-a") {
    const res = await app.request(
      path,
      {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify(body),
      },
      env,
    );
    return { res, body: (await res.json()) as Body };
  }

  return { repository, creature, player, post };
}

describe("POST /creatures/train", () => {
  it("spends unspent points on one stat and returns the creature", async () => {
    const ctx = setup();
    await ctx.player("attacker", "mossborn");
    const c = ctx.creature("attacker", "bognewt", { tpUnspent: 5 });
    const { res, body } = await ctx.post("/creatures/train", {
      creatureId: c.id,
      stat: "spark",
      points: 3,
    });
    expect(res.status).toBe(200);
    expect(body.creature).toMatchObject({ tp: { spark: 3 }, tpUnspent: 2 });
    // points defaults to 1
    expect(
      (await ctx.post("/creatures/train", { creatureId: c.id, stat: "wits" })).body.creature,
    ).toMatchObject({ tp: { spark: 3, wits: 1 }, tpUnspent: 1 });
  });

  it("refuses bad input, someone else's creature and every cap", async () => {
    const ctx = setup();
    await ctx.player("attacker", "mossborn");
    await ctx.player("defender", "emberclaw");
    const c = ctx.creature("attacker", "bognewt", {
      tpUnspent: 4,
      tp: { vigor: 0, stamina: 0, bite: 39, guard: 40, spark: 0, ward: 40, wits: 0 },
    });
    const code = async (body: unknown, token = "token-a") =>
      (await ctx.post("/creatures/train", body, token)).body.error?.code;
    expect(await code({ creatureId: "nope", stat: "bite" })).toBe("bad_request");
    expect(await code({ creatureId: c.id, stat: "luck" })).toBe("invalid_stat");
    expect(await code({ creatureId: c.id, stat: "bite", points: 0 })).toBe("bad_request");
    expect(await code({ creatureId: c.id, stat: "bite", points: 1.5 })).toBe("bad_request");
    expect(await code({ creatureId: c.id, stat: "bite", points: 2 })).toBe("training_stat_cap");
    expect(await code({ creatureId: c.id, stat: "wits", points: 5 })).toBe("no_training_points");
    expect(await code({ creatureId: c.id, stat: "wits", points: 2 })).toBe("training_total_cap");
    expect(await code({ creatureId: c.id, stat: "bite" }, "token-d")).toBe("creature_not_found");
  });
});

describe("XP from play", () => {
  it("gives the partner full scout XP, camp XP to the healthy team, and guard XP to the guard", async () => {
    const ctx = setup();
    await ctx.player("attacker", "mossborn");
    const partner = ctx.creature("attacker", "bognewt", { xp: 0 });
    const second = ctx.creature("attacker", "glowmoth", { xp: 0 });
    const resting = ctx.creature("attacker", "bognewt", {
      xp: 0,
      status: "ko",
      koUntil: new Date(T0 + 60 * 60 * 1000).toISOString(),
    });
    expect((await ctx.post("/scout", { denKey: DEN })).res.status).toBe(200);
    expect(partner.xp).toBe(XP_AWARDS.scout.xp);
    // Camp XP (ADR-0140): 40% of the partner's award, rounded, for every healthy teammate.
    expect(second.xp).toBe(campXpFor(XP_AWARDS.scout.xp));
    expect(second.xp).toBe(4);
    // A KO'd member earns nothing while it rests, and the partner is never paid twice.
    expect(resting.xp).toBe(0);
    expect(partner.xp).toBe(XP_AWARDS.scout.xp);
    expect((await ctx.post("/guard", { denKey: DEN, creatureId: second.id })).res.status).toBe(200);
    expect(second.xp).toBe(campXpFor(XP_AWARDS.scout.xp) + XP_AWARDS.guardPosted.xp);
    expect(partner.xp).toBe(XP_AWARDS.scout.xp);
    expect(resting.xp).toBe(0);
  });

  it("pays camp XP to a squad of three once the KO has passed", async () => {
    const ctx = setup();
    await ctx.player("attacker", "mossborn");
    const partner = ctx.creature("attacker", "bognewt", { xp: 0 });
    const second = ctx.creature("attacker", "glowmoth", { xp: 0 });
    const third = ctx.creature("attacker", "bognewt", { xp: 0 });
    // A KO whose time has passed counts as recovered without any write.
    const rested = ctx.creature("attacker", "bognewt", {
      xp: 0,
      status: "ko",
      koUntil: new Date(T0 - 1000).toISOString(),
    });
    expect((await ctx.post("/scout", { denKey: DEN })).res.status).toBe(200);
    for (const member of [second, third, rested]) {
      expect(member.xp).toBe(4);
    }
    expect(partner.xp).toBe(XP_AWARDS.scout.xp);
    // Partner 10 + three camp awards 4 each: one partner award, no repeat grants.
    expect(ctx.repository.awards).toEqual([
      {
        userId: "attacker",
        awards: [{ target: { partner: true }, source: "scout", xp: 10, tp: 0 }],
      },
      {
        userId: "attacker",
        awards: [second, third, rested].map((member) => ({
          target: { creatureId: member.id },
          source: "camp",
          xp: 4,
          tp: 0,
        })),
      },
    ]);
  });

  it("never fails the action when awarding fails", async () => {
    const ctx = setup();
    await ctx.player("attacker", "mossborn");
    ctx.creature("attacker");
    ctx.repository.failAwards = true;
    expect((await ctx.post("/scout", { denKey: DEN })).res.status).toBe(200);
  });
});

describe("challenges through the stats bridge", () => {
  async function fight(
    attackerExtra: Partial<CreatureRecord>,
    guardExtra: Partial<CreatureRecord>,
  ) {
    const ctx = setup();
    await ctx.player("attacker", "mossborn");
    await ctx.player("defender", "emberclaw");
    const guard = ctx.creature("defender", "reef-puffer", guardExtra);
    const posted = await ctx.repository.guardDen({
      userId: "defender",
      creatureId: guard.id,
      domain: DEN,
      biome: "jungle",
      cost: 0,
      now: T0,
    });
    expect(posted.outcome).toBe("guarded");
    const attacker = ctx.creature("attacker", "canopy-howler", attackerExtra);
    const { res, body } = await ctx.post("/challenge", {
      denKey: DEN,
      creatureIds: [attacker.id],
      requestId: "req-bridge-0001",
    });
    expect(res.status).toBe(200);
    return { ctx, attacker, guard, body };
  }

  it("fights with bridged stats, stores them with the bridge version and replays exactly", async () => {
    const { ctx, attacker, guard, body } = await fight({}, {});
    const battle = ctx.repository.battles[0];
    const stored = battle?.input as StoredBattleInput | undefined;
    expect(stored?.bridge).toBe(STATS_BRIDGE.version);
    const aStats = bridgeBattleStats("canopy-howler", readProgress(attacker));
    const gStats = bridgeBattleStats("reef-puffer", readProgress(guard));
    expect(stored?.attackers[0]?.stats).toEqual(aStats);
    expect(stored?.defenders[0]?.stats).toEqual(gStats);
    // The stored 4-stat row is not what fought.
    expect(aStats).not.toEqual(attacker.stats);
    // Replay from the stored snapshot gives the same outcome the player saw.
    const replay = simulateBattle({
      denBiome: stored?.denBiome ?? "jungle",
      attackers: stored?.attackers ?? [],
      defenders: stored?.defenders ?? [],
      seed: battle?.seed ?? "",
    });
    expect(replay.winner).toBe(body.winner);
    expect(replay.version).toBe(1);
  });

  it("lets level and genes decide an otherwise even fight", async () => {
    const strong = await fight(
      { xp: xpForLevel(50), genes: "fffffff" },
      { xp: 0, genes: "0000000" },
    );
    expect(strong.body.winner).toBe("attacker");
    const weak = await fight({ xp: 0, genes: "0000000" }, { xp: xpForLevel(50), genes: "fffffff" });
    expect(weak.body.winner).toBe("defender");
  });

  it("awards XP and 1 TP to everyone who fought, the winners more", async () => {
    const { ctx, attacker, guard, body } = await fight(
      { xp: xpForLevel(50) - 1000, genes: "fffffff" },
      { xp: 0, genes: "0000000" },
    );
    expect(body.winner).toBe("attacker");
    expect(attacker.xp).toBe(xpForLevel(50) - 1000 + XP_AWARDS.battleWin.xp);
    expect(attacker.tpUnspent).toBe(1);
    expect(guard.xp).toBe(XP_AWARDS.battleLoss.xp);
    // The guard went 0 -> 24 XP: level 1 -> 3, so 1 battle TP + 2 x 2 level TP (ADR-0141).
    expect(guard.tpUnspent).toBe(5);
    expect(ctx.repository.awards).toHaveLength(1);
  });

  it("keeps rows without D2 fields on their stored stats (pre-0014 shape)", async () => {
    const legacy = { genes: undefined, temperament: undefined, xp: undefined, tp: undefined };
    const { ctx, attacker } = await fight(legacy as never, legacy as never);
    const stored = ctx.repository.battles[0]?.input as StoredBattleInput | undefined;
    expect(stored?.attackers[0]?.stats).toEqual(attacker.stats);
    // toStoredBattleInput itself is unchanged; the route only adds the marker.
    expect(
      toStoredBattleInput({ denBiome: "jungle", attackers: [], defenders: [], seed: "x" }),
    ).toEqual({ v: 1, denBiome: "jungle", attackers: [], defenders: [] });
  });
});
