import {
  battleLogV2For,
  CHALLENGE,
  DEN_HELD_AWARD,
  KO_RECOVERY_MS,
  knownTechniques,
  type StatBlock,
  type StoredBattleInputV2,
  TECHNIQUE_IDS,
  type TribeId,
  XP_AWARDS,
  xpForLevel,
} from "@wildweb/shared";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app";
import type { CreatureRecord } from "../src/repository";
import { MemoryGameRepository, TEST_EXTENSION_ORIGIN } from "./helpers";

const T0 = Date.UTC(2027, 0, 1);
const MINUTE = 60_000;
const DEN = "youtube.com";
const SEED = "fixed-battle-seed";
const STRONG: StatBlock = { vigor: 10, bite: 12, guard: 6, wits: 8 };
const WEAK: StatBlock = { vigor: 1, bite: 1, guard: 1, wits: 1 };

type Body = Record<string, unknown> & { error?: { code: string } };

function setup(options: { rateLimited?: boolean } = {}) {
  let nowMs = T0;
  const now = () => nowMs;
  const repository = new MemoryGameRepository(now);
  const principals = new Map([
    ["token-attacker", { userId: "attacker", displayName: "Ada" }],
    ["token-defender", { userId: "defender", displayName: "Bo" }],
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

  function creature(
    ownerId: string,
    stats: StatBlock,
    speciesId: CreatureRecord["speciesId"] = "bognewt",
  ) {
    // D2 fields (ADR-0040): tests use the 4-stat blocks as strong/weak dials.
    const strong = stats.bite >= 10 || stats.vigor >= 10;
    const weak = stats.bite <= 1;
    const record: CreatureRecord = {
      id: crypto.randomUUID(),
      ownerId,
      speciesId,
      stats: { ...stats },
      care: 0,
      careDay: null,
      status: "home",
      koUntil: null,
      createdAt: new Date(T0).toISOString(),
      genes: strong ? "fffffff" : weak ? "0000000" : "8888888",
      temperament: "steady",
      xp: xpForLevel(strong ? 50 : weak ? 1 : 10),
      tp: { vigor: 0, stamina: 0, bite: 0, guard: 0, spark: 0, ward: 0, wits: 0 },
      tpUnspent: 0,
    };
    repository.creatures.push(record);
    return record;
  }

  async function player(userId: string, tribe: TribeId) {
    await repository.createProfileIfMissing(userId, userId);
    await repository.pickTribe(userId, tribe);
  }

  async function postGuard(userId: string, record: CreatureRecord) {
    const result = await repository.guardDen({
      userId,
      creatureId: record.id,
      domain: DEN,
      biome: "jungle",
      cost: 0,
      now: nowMs,
    });
    expect(result.outcome).toBe("guarded");
  }

  async function challenge(body: Record<string, unknown>, token: string | null = "token-attacker") {
    const headers = new Headers({ "Content-Type": "application/json" });
    if (token) {
      headers.set("Authorization", `Bearer ${token}`);
    }
    const res = await app.request(
      "/challenge",
      { method: "POST", headers, body: JSON.stringify(body) },
      env,
    );
    return { res, body: (await res.json()) as Body };
  }

  async function me(token = "token-attacker") {
    const res = await app.request("/me", { headers: { Authorization: `Bearer ${token}` } }, env);
    return (await res.json()) as {
      creatures: Array<CreatureRecord & { koRemainingMs: number }>;
    };
  }

  /** Attacker (mossborn) vs a den held by the defender (emberclaw) with one guard. */
  async function standard(guardStats: StatBlock = WEAK, attackerStats: StatBlock = STRONG) {
    await player("attacker", "mossborn");
    await player("defender", "emberclaw");
    const guard = creature("defender", guardStats);
    await postGuard("defender", guard);
    const attackers = [creature("attacker", attackerStats), creature("attacker", attackerStats)];
    return { guard, attackers };
  }

  return {
    repository,
    creature,
    player,
    postGuard,
    challenge,
    me,
    standard,
    setNow: (ms: number) => {
      nowMs = ms;
    },
    getNow: () => nowMs,
  };
}

function energyOf(ctx: ReturnType<typeof setup>, userId: string): number {
  return ctx.repository.profiles.get(userId)?.energy ?? -1;
}

describe("POST /challenge validation", () => {
  it("requires auth and rejects malformed requests before spending energy", async () => {
    const ctx = setup();
    const { attackers } = await ctx.standard();
    const ids = attackers.map((a) => a.id);

    expect(
      (await ctx.challenge({ denKey: DEN, creatureIds: ids, requestId: "req-00000001" }, null)).res
        .status,
    ).toBe(401);

    const bad: Array<Record<string, unknown>> = [
      { denKey: "not-listed.example", creatureIds: ids, requestId: "req-00000001" },
      { denKey: DEN, creatureIds: [], requestId: "req-00000001" },
      { denKey: DEN, creatureIds: ["nope"], requestId: "req-00000001" },
      { denKey: DEN, creatureIds: [ids[0], ids[0]], requestId: "req-00000001" },
      {
        denKey: DEN,
        creatureIds: [...ids, crypto.randomUUID(), crypto.randomUUID()],
        requestId: "req-00000001",
      },
      { denKey: DEN, creatureIds: ids },
      { denKey: DEN, creatureIds: ids, requestId: "short" },
      { denKey: DEN, creatureIds: ids, requestId: "has spaces in it" },
    ];
    for (const body of bad) {
      const { res } = await ctx.challenge(body);
      expect(res.status, JSON.stringify(body)).toBe(400);
    }
    expect(energyOf(ctx, "attacker")).toBe(12);
    expect(ctx.repository.battles).toHaveLength(0);
  });

  it("is behind the per-account rate limit", async () => {
    const ctx = setup({ rateLimited: true });
    await ctx.standard();
    const { res } = await ctx.challenge({
      denKey: DEN,
      creatureIds: [crypto.randomUUID()],
      requestId: "req-00000001",
    });
    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toBe("17");
  });
});

describe("POST /challenge rules", () => {
  it("refuses challenging your own tribe's den and an unowned den", async () => {
    const ctx = setup();
    await ctx.standard();
    const mine = ctx.creature("defender", STRONG);
    const own = await ctx.challenge(
      { denKey: DEN, creatureIds: [mine.id], requestId: "req-00000001" },
      "token-defender",
    );
    expect(own.res.status).toBe(409);
    expect(own.body.error?.code).toBe("own_den");

    const attacker = ctx.creature("attacker", STRONG);
    const unowned = await ctx.challenge({
      denKey: "github.com",
      creatureIds: [attacker.id],
      requestId: "req-00000002",
    });
    expect(unowned.res.status).toBe(409);
    expect(unowned.body.error?.code).toBe("den_unowned");
    expect(energyOf(ctx, "attacker")).toBe(12);
  });

  it("refuses KO'd, posted and other players' creatures, and enforces the post cap", async () => {
    const ctx = setup();
    const { guard, attackers } = await ctx.standard();
    const [first, second] = attackers as [CreatureRecord, CreatureRecord];
    first.status = "ko";
    first.koUntil = new Date(T0 + 60 * MINUTE).toISOString();
    const ko = await ctx.challenge({
      denKey: DEN,
      creatureIds: [first.id],
      requestId: "req-00000001",
    });
    expect(ko.res.status).toBe(409);
    expect(ko.body.error?.code).toBe("creature_ko");

    const foreign = await ctx.challenge({
      denKey: DEN,
      creatureIds: [guard.id],
      requestId: "req-00000002",
    });
    expect(foreign.res.status).toBe(404);

    await ctx.repository.guardDen({
      userId: "attacker",
      creatureId: second.id,
      domain: "github.com",
      biome: "caverns",
      cost: 0,
      now: T0,
    });
    const posted = await ctx.challenge({
      denKey: DEN,
      creatureIds: [second.id],
      requestId: "req-00000003",
    });
    expect(posted.res.status).toBe(409);
    expect(posted.body.error?.code).toBe("creature_posted");

    const three = [
      ctx.creature("attacker", STRONG),
      ctx.creature("attacker", STRONG),
      ctx.creature("attacker", STRONG),
    ];
    const cap = await ctx.challenge({
      denKey: DEN,
      creatureIds: three.map((c) => c.id),
      requestId: "req-00000004",
    });
    expect(cap.res.status).toBe(409);
    expect(cap.body.error?.code).toBe("post_cap");
    expect(energyOf(ctx, "attacker")).toBe(12);
  });

  it("refuses without enough energy and changes nothing", async () => {
    const ctx = setup();
    const { guard, attackers } = await ctx.standard();
    const profile = ctx.repository.profiles.get("attacker");
    if (profile) {
      profile.energy = 2;
      profile.energyUpdatedAt = new Date(T0).toISOString();
    }
    const { res, body } = await ctx.challenge({
      denKey: DEN,
      creatureIds: attackers.map((a) => a.id),
      requestId: "req-00000001",
    });
    expect(res.status).toBe(409);
    expect(body.error?.code).toBe("insufficient_energy");
    expect(guard.status).toBe("posted");
    expect(ctx.repository.dens.get(DEN)?.ownerTribe).toBe("emberclaw");
    expect(ctx.repository.battles).toHaveLength(0);
  });
});

describe("POST /challenge results", () => {
  it("fights only with techniques the creature knows, never a stale stored loadout", async () => {
    const ctx = setup();
    const { attackers } = await ctx.standard();
    const attacker = attackers[0] as CreatureRecord;
    const known = knownTechniques({ speciesId: attacker.speciesId, level: 50 });
    const unknown = TECHNIQUE_IDS.filter((id) => !known.includes(id));
    expect(unknown.length).toBeGreaterThan(1);
    attacker.loadout = [unknown[0] as string, unknown[1] as string];
    const ids = attackers.map((a) => a.id);
    const { res, body } = await ctx.challenge({
      denKey: DEN,
      creatureIds: ids,
      requestId: "req-00000001",
    });
    expect(res.status, JSON.stringify(body)).toBe(200);
    const stored = ctx.repository.battles[0]?.input as StoredBattleInputV2;
    const mine = stored.sides[0].creatures.find((c) => c.id === attacker.id);
    expect(mine?.techniques.length).toBeGreaterThan(0);
    for (const id of mine?.techniques ?? []) {
      expect(known).toContain(id);
    }
    expect(mine?.techniques).not.toContain(unknown[0]);
  });

  it("flips the den on a win, KOs and returns the guards home, posts the attackers", async () => {
    const ctx = setup();
    const { guard, attackers } = await ctx.standard();
    const ids = attackers.map((a) => a.id);
    const { res, body } = await ctx.challenge({
      denKey: DEN,
      creatureIds: ids,
      requestId: "req-00000001",
    });
    expect(res.status).toBe(200);
    expect(body).toMatchObject({
      denKey: DEN,
      winner: "attacker",
      flipped: true,
      attackerTribe: "mossborn",
      defenderTribe: "emberclaw",
      ownerTribe: "mossborn",
      replayed: false,
      energy: 9,
      koUntil: new Date(T0 + KO_RECOVERY_MS).toISOString(),
      cooldownUntil: new Date(T0 + CHALLENGE.denCooldownMs).toISOString(),
    });
    expect(body.knockedOut).toContain(guard.id);

    // The log is engine v2's replay of the stored snapshot with the server seed.
    const stored = ctx.repository.battles[0]?.input as StoredBattleInputV2;
    expect(stored.v).toBe(2);
    expect(stored.sides[0].creatures.map((c) => c.id)).toEqual(ids);
    expect(stored.sides[1].creatures.map((c) => c.id)).toEqual([guard.id]);
    expect(body.log).toEqual(battleLogV2For(SEED, stored));
    expect(Array.isArray(body.summary)).toBe(true);
    expect((body.summary as string[]).length).toBeGreaterThan(0);
    expect((body.log as { v: number }).v).toBe(2);
    expect(ctx.repository.battles[0]?.version).toBe(2);
    const knockedOut = (body.log as { events: Array<[number, string, ...unknown[]]> }).events
      .filter((event) => event[1] === "ko")
      .map((event) => stored.sides.flatMap((side) => side.creatures)[event[2] as number]?.id);
    expect(knockedOut).toEqual(body.knockedOut);

    // Guard: KO'd for 8h, off the den, still the defender's creature.
    expect(guard.status).toBe("ko");
    expect(guard.koUntil).toBe(new Date(T0 + KO_RECOVERY_MS).toISOString());
    expect(guard.ownerId).toBe("defender");
    expect(ctx.repository.creatures).toHaveLength(3);
    const den = ctx.repository.dens.get(DEN);
    expect(den?.ownerTribe).toBe("mossborn");
    const guardsNow = ctx.repository.denGuards.filter((g) => g.denDomain === DEN);
    const knockedIds = body.knockedOut as string[];
    expect(guardsNow.map((g) => g.creatureId).sort()).toEqual(
      ids.filter((id) => !knockedIds.includes(id)).sort(),
    );
    expect(guardsNow.every((g) => g.playerId === "attacker")).toBe(true);
    expect(ctx.repository.battles).toHaveLength(1);
    expect(ctx.repository.battles[0]).toMatchObject({
      attackerId: "attacker",
      defenderTribe: "emberclaw",
      denDomain: DEN,
      winner: "attacker",
      seed: SEED,
    });
  });

  it("keeps the den on a loss; KO'd attackers show a countdown on /me and recover after 8h", async () => {
    const ctx = setup();
    const { guard, attackers } = await ctx.standard(STRONG, WEAK);
    const ids = attackers.map((a) => a.id);
    const { res, body } = await ctx.challenge({
      denKey: DEN,
      creatureIds: ids,
      requestId: "req-00000001",
    });
    expect(res.status).toBe(200);
    expect(body).toMatchObject({
      winner: "defender",
      flipped: false,
      ownerTribe: "emberclaw",
      cooldownUntil: null,
    });
    expect(guard.status).toBe("posted");
    expect(ctx.repository.dens.get(DEN)?.ownerTribe).toBe("emberclaw");
    // Fair knockouts (ADR-0142): the reserve stays home on a first loss.
    const reserve = ids[ids.length - 1] as string;
    expect(body.stayedHome).toEqual([reserve]);

    ctx.setNow(T0 + 3 * 60 * MINUTE);
    const during = await ctx.me();
    for (const creature of during.creatures) {
      if (creature.id === reserve) {
        expect(creature).toMatchObject({ status: "home", koUntil: null, koRemainingMs: 0 });
      } else {
        expect(creature.status).toBe("ko");
        expect(creature.koRemainingMs).toBe(KO_RECOVERY_MS - 3 * 60 * MINUTE);
      }
    }

    // Recovery is computed on read: no cron, no write.
    ctx.setNow(T0 + KO_RECOVERY_MS);
    const after = await ctx.me();
    for (const creature of after.creatures) {
      expect(creature).toMatchObject({ status: "home", koUntil: null, koRemainingMs: 0 });
    }
    // ...and they can fight again.
    const again = await ctx.challenge({ denKey: DEN, creatureIds: ids, requestId: "req-00000002" });
    expect(again.res.status).toBe(200);
  });

  it("pays the guards' owner XP and Shells when a challenge fails (ADR-0155)", async () => {
    const ctx = setup();
    await ctx.player("attacker", "mossborn");
    await ctx.player("defender", "emberclaw");
    const guard = ctx.creature("defender", STRONG);
    // Below the level cap so the den-held XP shows on the guard.
    guard.xp = xpForLevel(20);
    await ctx.postGuard("defender", guard);
    const attackers = [ctx.creature("attacker", WEAK)];
    const before = guard.xp ?? 0;
    const { res, body } = await ctx.challenge({
      denKey: DEN,
      creatureIds: attackers.map((a) => a.id),
      requestId: "req-00000011",
    });
    expect(res.status).toBe(200);
    expect(body).toMatchObject({ winner: "defender", flipped: false, flipCount: 0 });
    // The holding guard earns its battle win XP plus the den-held bonus.
    expect(guard.xp).toBe(before + XP_AWARDS.battleWin.xp + XP_AWARDS.denHeld.xp);
    expect(ctx.repository.profiles.get("defender")?.shells).toBe(DEN_HELD_AWARD.shells);
    // The attacker is paid nothing extra.
    expect(ctx.repository.profiles.get("attacker")?.shells ?? 0).toBe(0);
  });

  it("reports the trophy count on the challenge that wins a den (ADR-0155)", async () => {
    const ctx = setup();
    const { attackers } = await ctx.standard();
    const { res, body } = await ctx.challenge({
      denKey: DEN,
      creatureIds: attackers.map((a) => a.id),
      requestId: "req-00000012",
    });
    expect(res.status).toBe(200);
    expect(body).toMatchObject({ winner: "attacker", flipped: true, flipCount: 1 });
  });

  it("chronicles a den flip with the two tribes (ADR-0170)", async () => {
    const ctx = setup();
    const { attackers } = await ctx.standard();
    const { res } = await ctx.challenge({
      denKey: DEN,
      creatureIds: attackers.map((a) => a.id),
      requestId: "req-00000013",
    });
    expect(res.status).toBe(200);
    const flip = ctx.repository.chronicle.find((entry) => entry.kind === "den_flip");
    expect(flip).toBeDefined();
    expect(flip?.text).toContain("Mossborn");
    expect(flip?.text).toContain("Emberclaw");
    expect(flip?.text).not.toContain(DEN);
    expect(flip?.biome).toBe("jungle");
  });

  it("is idempotent: a resubmitted request id replays the stored battle and charges once", async () => {
    const ctx = setup();
    const { attackers } = await ctx.standard();
    const request = {
      denKey: DEN,
      creatureIds: attackers.map((a) => a.id),
      requestId: "req-00000001",
    };
    const first = await ctx.challenge(request);
    ctx.setNow(T0 + 30_000);
    const second = await ctx.challenge(request);
    expect(second.res.status).toBe(200);
    expect(second.body.replayed).toBe(true);
    expect(second.body.battleId).toBe(first.body.battleId);
    expect(second.body.log).toEqual(first.body.log);
    expect(second.body.winner).toBe(first.body.winner);
    expect(energyOf(ctx, "attacker")).toBe(9);
    expect(ctx.repository.battles).toHaveLength(1);
  });

  it("puts a just-flipped den on a 10-minute cooldown", async () => {
    const ctx = setup();
    const { attackers } = await ctx.standard();
    await ctx.challenge({
      denKey: DEN,
      creatureIds: attackers.map((a) => a.id),
      requestId: "req-00000001",
    });

    const retaker = ctx.creature("defender", STRONG);
    ctx.setNow(T0 + 4 * MINUTE);
    const during = await ctx.challenge(
      { denKey: DEN, creatureIds: [retaker.id], requestId: "req-00000002" },
      "token-defender",
    );
    expect(during.res.status).toBe(409);
    expect(during.body.error?.code).toBe("den_cooldown");
    expect(during.res.headers.get("Retry-After")).toBe(String(6 * 60));
    expect(energyOf(ctx, "defender")).toBe(12);

    ctx.setNow(T0 + CHALLENGE.denCooldownMs);
    const after = await ctx.challenge(
      { denKey: DEN, creatureIds: [retaker.id], requestId: "req-00000003" },
      "token-defender",
    );
    expect(after.res.status).toBe(200);
  });

  it("throttles a second challenge from the same player within 5 seconds", async () => {
    const ctx = setup();
    const { attackers } = await ctx.standard(STRONG, WEAK);
    await ctx.challenge({
      denKey: DEN,
      creatureIds: [attackers[0]?.id],
      requestId: "req-00000001",
    });
    ctx.setNow(T0 + 2_000);
    const fast = await ctx.challenge({
      denKey: DEN,
      creatureIds: [attackers[1]?.id],
      requestId: "req-00000002",
    });
    expect(fast.res.status).toBe(429);
    expect(fast.res.headers.get("Retry-After")).toBe("3");
  });

  it("re-runs the battle once when the den changes before the result is applied", async () => {
    const ctx = setup();
    const { attackers } = await ctx.standard();
    const reinforcement = ctx.creature("defender", WEAK, "glowmoth");
    let changed = false;
    ctx.repository.beforeApply = () => {
      if (!changed) {
        changed = true;
        void ctx.postGuard("defender", reinforcement);
      }
    };
    const { res, body } = await ctx.challenge({
      denKey: DEN,
      creatureIds: attackers.map((a) => a.id),
      requestId: "req-00000001",
    });
    expect(res.status).toBe(200);
    // The re-run saw the reinforcement and fought it.
    const log = body.log as { v: number; combatants: Array<{ id: string }> };
    expect(log.v).toBe(2);
    expect(log.combatants.map((f) => f.id)).toContain(reinforcement.id);
    expect(ctx.repository.battles).toHaveLength(1);
  });

  it("gives up with 409 when the den keeps changing", async () => {
    const ctx = setup();
    const { attackers } = await ctx.standard();
    ctx.repository.beforeApply = () => {
      const g = ctx.repository.denGuards.find((x) => x.denDomain === DEN);
      if (g) {
        g.postedAt = new Date(Date.parse(g.postedAt) + 1).toISOString();
      }
    };
    const { res, body } = await ctx.challenge({
      denKey: DEN,
      creatureIds: attackers.map((a) => a.id),
      requestId: "req-00000001",
    });
    expect(res.status).toBe(409);
    expect(body.error?.code).toBe("conflict");
    expect(energyOf(ctx, "attacker")).toBe(12);
  });
});
