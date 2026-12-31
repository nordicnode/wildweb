import {
  BATTLE_CONTENT_VERSION,
  type BattleLogV2,
  phaseAt,
  type StoredBattleInputV2,
  type TribeId,
  weatherAt,
  xpForLevel,
} from "@wildweb/shared";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app";
import { battleLogFor, denBattleField } from "../src/challenge";
import type { CreatureRecord } from "../src/repository";
import { createPulseSource } from "../src/world";
import { MemoryGameRepository, TEST_EXTENSION_ORIGIN } from "./helpers";

// B4/D6 server slice (ADR-0118): /challenge on engine v2 behind the named
// battle-v2 rule flag, formation (`active` pair), den warden-order top three,
// big-dens flipping only when no active guard remains, soft-synced levels and
// the newcomer floor.

const T0 = Date.UTC(2027, 0, 1);
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const DEN = "youtube.com";

type Body = Record<string, unknown> & { error?: { code: string } };

function setup() {
  let nowMs = T0;
  const repository = new MemoryGameRepository(() => nowMs);
  const principals = new Map([
    ["token-a", { userId: "attacker", displayName: "Ada" }],
    ["token-d1", { userId: "defender1", displayName: "Bo" }],
    ["token-d2", { userId: "defender2", displayName: "Cy" }],
  ]);
  const app = createApp({
    tokenVerifier: async (token) => principals.get(token) ?? null,
    repository,
    logger: { info: () => {}, warn: () => {}, error: () => {} },
    gameSeed: "test-game-seed",
    battleSeed: () => "fixed-v2-seed",
    now: () => nowMs,
    rateLimiter: { consume: async () => ({ allowed: true, retryAfterSeconds: 0 }) },
  });
  const env = { EXTENSION_ORIGIN: TEST_EXTENSION_ORIGIN };

  function creature(
    ownerId: string,
    options: {
      xp?: number;
      genes?: string;
      speciesId?: CreatureRecord["speciesId"];
      loadout?: string[];
      heldItem?: string | null;
      orders?: CreatureRecord["orders"];
      createdAt?: string;
    } = {},
  ): CreatureRecord {
    const record: CreatureRecord = {
      id: crypto.randomUUID(),
      ownerId,
      speciesId: options.speciesId ?? "bognewt",
      stats: { vigor: 5, bite: 5, guard: 5, wits: 5 },
      care: 0,
      careDay: null,
      status: "home",
      koUntil: null,
      createdAt: options.createdAt ?? new Date(T0).toISOString(),
      genes: options.genes ?? "8888888",
      temperament: "steady",
      xp: options.xp ?? xpForLevel(10),
      tp: { vigor: 0, stamina: 0, bite: 0, guard: 0, spark: 0, ward: 0, wits: 0 },
      tpUnspent: 0,
      ...(options.loadout ? { loadout: options.loadout } : {}),
      ...(options.heldItem !== undefined ? { heldItem: options.heldItem } : {}),
      ...(options.orders ? { orders: options.orders } : {}),
    };
    repository.creatures.push(record);
    return record;
  }

  async function player(userId: string, tribe: TribeId, createdAtMs = T0 - 30 * DAY) {
    await repository.createProfileIfMissing(userId, userId);
    await repository.pickTribe(userId, tribe);
    const profile = repository.profiles.get(userId);
    if (profile) {
      profile.createdAt = new Date(createdAtMs).toISOString();
    }
  }

  async function postGuard(userId: string, creatureId: string, postedAtMs = T0) {
    const result = await repository.guardDen({
      userId,
      creatureId,
      domain: DEN,
      biome: "jungle",
      cost: 0,
      now: postedAtMs,
    });
    expect(result.outcome).toBe("guarded");
  }

  async function challenge(body: Record<string, unknown>, token = "token-a") {
    const res = await app.request(
      "/challenge",
      {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify(body),
      },
      env,
    );
    return { res, body: (await res.json()) as Body };
  }

  async function denBattle(denKey = DEN, token = "token-a") {
    const res = await app.request(
      `/dens/battle?denKey=${encodeURIComponent(denKey)}`,
      { headers: { Authorization: `Bearer ${token}` } },
      env,
    );
    return { res, body: (await res.json()) as Body };
  }

  return {
    repository,
    app,
    env,
    creature,
    player,
    postGuard,
    challenge,
    denBattle,
    setNow: (ms: number) => {
      nowMs = ms;
    },
  };
}

const STRONG = { xp: xpForLevel(50), genes: "fffffff" };
const WEAK = { xp: 0, genes: "0000000" };

describe("POST /challenge on v2 (ADR-0118)", () => {
  it("uses the active pair formation, top three defenders and stores a v2 snapshot", async () => {
    const ctx = setup();
    await ctx.player("attacker", "mossborn");
    await ctx.player("defender1", "emberclaw");
    await ctx.player("defender2", "emberclaw");
    const guard1 = ctx.creature("defender1", { ...WEAK });
    const guard2 = ctx.creature("defender1", { ...WEAK });
    const guard3 = ctx.creature("defender2", { ...WEAK });
    await ctx.postGuard("defender1", guard1.id);
    await ctx.postGuard("defender1", guard2.id);
    await ctx.postGuard("defender2", guard3.id);
    const guards = ctx.repository.denGuards;
    // Make guard2 the oldest and guard3 the freshest to exercise warden order.
    (guards.find((g) => g.creatureId === guard1.id) as { postedAt: string }).postedAt = new Date(
      T0 - 2 * HOUR,
    ).toISOString();
    (guards.find((g) => g.creatureId === guard2.id) as { postedAt: string }).postedAt = new Date(
      T0 - 10 * HOUR,
    ).toISOString();
    (guards.find((g) => g.creatureId === guard3.id) as { postedAt: string }).postedAt = new Date(
      T0 - HOUR,
    ).toISOString();
    const a = ctx.creature("attacker", { ...STRONG, loadout: ["mudslap", "bog-surge"] });
    const b = ctx.creature("attacker", { ...STRONG });
    const c = ctx.creature("attacker", { ...STRONG });
    const { res, body } = await ctx.challenge({
      denKey: DEN,
      creatureIds: [a.id, b.id, c.id],
      active: [c.id, a.id],
      requestId: "req-v2-00000001",
    });
    expect(res.status).toBe(200);
    expect((body.log as { v: number }).v).toBe(2);
    expect(body.flipped).toBe(true);
    const battle = ctx.repository.battles[0];
    expect(battle?.version).toBe(2);
    expect(battle?.dataVersion).toBe(BATTLE_CONTENT_VERSION);
    const stored = battle?.input as StoredBattleInputV2;
    expect(stored.v).toBe(2);
    expect(stored.sides[0].active).toEqual([c.id, a.id]);
    expect(stored.sides[0].reserve).toEqual([b.id]);
    expect(stored.sides[1].creatures.map((x) => x.id)).toEqual([guard3.id, guard1.id, guard2.id]);
    expect(stored.sides[1].active).toEqual([guard3.id, guard1.id]);
    expect(stored.sides[1].reserve).toEqual([guard2.id]);
    expect(stored.sides[0].creatures[0]?.techniques).toEqual(["mudslap", "bog-surge"]);
    expect(stored.sides[0].creatures[0]?.level).toBe(50);
    // GET /dens/battle returns the same v2 replay.
    const history = await ctx.denBattle();
    expect(history.res.status).toBe(200);
    expect((history.body.log as BattleLogV2).v).toBe(2);
    expect(history.body.log).toEqual(battle ? battleLogFor(battle) : null);
  });

  it("rejects malformed or mismatched active formations", async () => {
    const ctx = setup();
    await ctx.player("attacker", "mossborn");
    await ctx.player("defender1", "emberclaw");
    const guard = ctx.creature("defender1", { ...WEAK });
    await ctx.postGuard("defender1", guard.id);
    const a = ctx.creature("attacker", { ...STRONG });
    const b = ctx.creature("attacker", { ...STRONG });
    const c = ctx.creature("attacker", { ...STRONG });
    const bad: Array<Record<string, unknown>> = [
      { denKey: DEN, creatureIds: [a.id, b.id], active: [a.id], requestId: "req-v2-00000010" },
      {
        denKey: DEN,
        creatureIds: [a.id, b.id, c.id],
        active: [a.id],
        requestId: "req-v2-00000010",
      },
      {
        denKey: DEN,
        creatureIds: [a.id, b.id, c.id],
        active: [a.id, a.id],
        requestId: "req-v2-00000010",
      },
      {
        denKey: DEN,
        creatureIds: [a.id, b.id, c.id],
        active: [a.id, guard.id],
        requestId: "req-v2-00000010",
      },
      { denKey: DEN, creatureIds: [a.id, b.id], active: "nope", requestId: "req-v2-00000010" },
    ];
    for (const body of bad) {
      const { res } = await ctx.challenge(body);
      expect(res.status, JSON.stringify(body)).toBe(400);
    }
    expect(ctx.repository.battles).toHaveLength(0);
  });

  it("applies soft-synced levels and the level 35 newcomer floor", async () => {
    const ctx = setup();
    await ctx.player("attacker", "mossborn", T0 - 2 * DAY);
    await ctx.player("defender1", "emberclaw");
    const guard = ctx.creature("defender1", { xp: xpForLevel(10), genes: "8888888" });
    await ctx.postGuard("defender1", guard.id);
    const low = ctx.creature("attacker", { xp: xpForLevel(10), genes: "8888888" });
    const high = ctx.creature("attacker", { xp: xpForLevel(50), genes: "8888888" });
    const { res } = await ctx.challenge({
      denKey: DEN,
      creatureIds: [low.id, high.id],
      requestId: "req-v2-00000020",
    });
    expect(res.status).toBe(200);
    const stored = ctx.repository.battles[0]?.input as StoredBattleInputV2;
    expect(stored.sides[0].creatures[0]?.level).toBe(35);
    expect(stored.sides[0].creatures[1]?.level).toBe(50);
    expect(stored.sides[1].creatures[0]?.level).toBe(30);

    // The same low creature on an old account soft-syncs to 30 instead.
    const old = setup();
    await old.player("attacker", "mossborn", T0 - 30 * DAY);
    await old.player("defender1", "emberclaw");
    const oldGuard = old.creature("defender1", { xp: xpForLevel(10), genes: "8888888" });
    await old.postGuard("defender1", oldGuard.id);
    const oldLow = old.creature("attacker", { xp: xpForLevel(10), genes: "8888888" });
    const result = await old.challenge({
      denKey: DEN,
      creatureIds: [oldLow.id],
      requestId: "req-v2-00000021",
    });
    expect(result.res.status).toBe(200);
    const oldStored = old.repository.battles[0]?.input as StoredBattleInputV2;
    expect(oldStored.sides[0].creatures[0]?.level).toBe(30);
  });

  it("keeps a big den until its last active guard is gone", async () => {
    const ctx = setup();
    await ctx.player("attacker", "mossborn");
    await ctx.player("defender1", "emberclaw");
    await ctx.player("defender2", "emberclaw");
    const g1 = ctx.creature("defender1", { ...WEAK });
    const g2 = ctx.creature("defender1", { ...WEAK });
    const g3 = ctx.creature("defender1", { ...WEAK });
    const g4 = ctx.creature("defender2", { ...WEAK });
    await ctx.postGuard("defender1", g1.id);
    await ctx.postGuard("defender1", g2.id);
    await ctx.postGuard("defender1", g3.id);
    await ctx.postGuard("defender2", g4.id);
    for (const [i, guard] of [g1, g2, g3, g4].entries()) {
      const row = ctx.repository.denGuards.find((g) => g.creatureId === guard.id);
      if (row) row.postedAt = new Date(T0 - (i + 1) * HOUR).toISOString();
    }
    const attacker = ctx.creature("attacker", { ...STRONG });
    const first = await ctx.challenge({
      denKey: DEN,
      creatureIds: [attacker.id],
      requestId: "req-v2-00000030",
    });
    expect(first.res.status).toBe(200);
    expect(first.body).toMatchObject({
      winner: "attacker",
      flipped: false,
      ownerTribe: "emberclaw",
    });
    expect(ctx.repository.dens.get(DEN)?.ownerTribe).toBe("emberclaw");
    expect(attacker.status).toBe("home");
    const left = ctx.repository.denGuards.filter((g) => g.denDomain === DEN);
    expect(left.map((g) => g.creatureId)).toEqual([g4.id]);

    ctx.setNow(T0 + 6_000);
    const second = await ctx.challenge({
      denKey: DEN,
      creatureIds: [attacker.id],
      requestId: "req-v2-00000031",
    });
    expect(second.res.status).toBe(200);
    expect(second.body).toMatchObject({ winner: "attacker", flipped: true });
    expect(ctx.repository.dens.get(DEN)?.ownerTribe).toBe("mossborn");
  });

  it("takes ambient weather from the stored pulse and the den biome as homeground", async () => {
    const ctx = setup();
    const pulse = await ctx.repository.worldTick(T0);
    if (!pulse) {
      throw new Error("pulse not written");
    }
    const field = await denBattleField(ctx.repository, createPulseSource(), "jungle", T0);
    expect(field).toEqual({
      biome: "jungle",
      weather: weatherAt(pulse, "jungle").id,
      phase: phaseAt("jungle", T0).phase,
      homeground: "jungle",
    });
    expect(await denBattleField(ctx.repository, undefined, "reef", T0)).toEqual({
      biome: "reef",
      weather: "clear",
      phase: phaseAt("reef", T0).phase,
      homeground: "reef",
    });
  });

  it("uses stored loadout, held item and effective orders for v2 combatants", async () => {
    const ctx = setup();
    await ctx.player("attacker", "mossborn");
    await ctx.player("defender1", "emberclaw");
    const guard = ctx.creature("defender1", { ...WEAK });
    await ctx.postGuard("defender1", guard.id);
    const attacker = ctx.creature("attacker", {
      ...STRONG,
      loadout: ["mudslap", "bog-surge"],
      heldItem: "storm-totem",
      orders: { rules: [{ do: "bog-surge" }] },
    });
    const { res } = await ctx.challenge({
      denKey: DEN,
      creatureIds: [attacker.id],
      requestId: "req-v2-00000040",
    });
    expect(res.status).toBe(200);
    const stored = ctx.repository.battles[0]?.input as StoredBattleInputV2;
    const combatant = stored.sides[0].creatures[0];
    expect(combatant?.techniques).toEqual(["mudslap", "bog-surge"]);
    expect(combatant?.item).toBe("storm-totem");
    expect(combatant?.orders).toEqual({ rules: [{ do: "bog-surge" }] });
  });
});
