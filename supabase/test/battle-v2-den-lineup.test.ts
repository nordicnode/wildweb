import type { PGlite } from "@electric-sql/pglite";
import {
  denChallengeLevel,
  levelForXp,
  wardenFreshnessBp,
  wardenOrder,
  xpForLevel,
} from "@wildweb/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createProfile, createTestDb } from "./helpers";

// Migration 0027 (ADR-0118): v2 den lineup (top three warden order), level
// curve parity, flip only when no active owner-tribe guard is left, and
// battles.data_version / version derived from the stored v2 input.

const ATTACKER = "11111111-1111-4111-8111-111111111111";
const DEFENDER_A = "22222222-2222-4222-8222-222222222222";
const DEFENDER_B = "33333333-3333-4333-8333-333333333333";
const DEN = "youtube.com";
const T0 = Date.UTC(2027, 0, 1);
const MINUTE = 60_000;
const HOUR = 3_600_000;
const iso = (ms: number) => new Date(ms).toISOString();
const STATS = JSON.stringify({ vigor: 5, bite: 5, guard: 3, wits: 4 });

async function rpc<T>(db: PGlite, sql: string, params: unknown[]): Promise<T> {
  const res = await db.query<{ result: T }>(sql, params);
  return res.rows[0]?.result as T;
}

async function seedPlayer(db: PGlite, userId: string, tribe: string, createdAt = T0) {
  await createProfile(db, userId);
  await db.query(
    "update public.profiles set tribe_id = $2, energy_updated_at = $3, created_at = $4 where id = $1",
    [userId, tribe, iso(T0), iso(createdAt)],
  );
}

async function seedCreature(
  db: PGlite,
  userId: string,
  options: { xp?: number; loadout?: string[]; heldItem?: string | null; orders?: unknown } = {},
): Promise<string> {
  const res = await db.query<{ id: string }>(
    `insert into public.creatures (owner_id, species_id, stats, xp, loadout, held_item, orders)
     values ($1, 'bognewt', $2, $3, $4::text[], $5, $6::jsonb) returning id`,
    [
      userId,
      STATS,
      options.xp ?? 0,
      options.loadout ?? [],
      options.heldItem ?? null,
      JSON.stringify(options.orders ?? { rules: [] }),
    ],
  );
  return res.rows[0]?.id as string;
}

async function postGuard(db: PGlite, userId: string, creatureId: string, atMs: number) {
  const res = await rpc<{ outcome: string }>(
    db,
    "select public.guard_den($1, $2, $3, 'jungle', 0, $4::timestamptz) as result",
    [userId, creatureId, DEN, iso(atMs)],
  );
  expect(res.outcome).toBe("guarded");
}

async function setPostedAt(db: PGlite, creatureId: string, atMs: number) {
  await db.query(
    "update public.den_guards set posted_at = $2::timestamptz where creature_id = $1",
    [creatureId, iso(atMs)],
  );
}

type Prepared = {
  outcome: string;
  profile_created_at?: string;
  guards?: Array<{
    creature_id: string;
    posted_at: string;
    player_id: string;
    owner_created_at?: string;
  }>;
  attackers?: Array<{ creature_id: string }>;
};

type Applied = {
  outcome: string;
  battle?: { winner: string; flipped: boolean; version: number; data_version: string | null };
  den?: { owner_tribe: string };
};

function prepare(db: PGlite, ids: string[], requestId: string, atMs: number) {
  return rpc<Prepared>(
    db,
    "select public.challenge_prepare($1, $2, $3::uuid[], $4, $5::timestamptz) as result",
    [ATTACKER, DEN, ids, requestId, iso(atMs)],
  );
}

function apply(
  db: PGlite,
  options: {
    ids: string[];
    requestId: string;
    guards: Array<{ creature_id: string; posted_at: string }>;
    winner: string;
    knockedOut: string[];
    atMs: number;
    input?: unknown;
  },
) {
  return rpc<Applied>(
    db,
    `select public.challenge_apply(
       $1, $2, $3::uuid[], $4, $5::timestamptz, 'emberclaw', $6::jsonb, $7, $8::uuid[],
       'seed-abc', $9::jsonb, 3, $10::timestamptz
     ) as result`,
    [
      ATTACKER,
      DEN,
      options.ids,
      options.requestId,
      iso(options.atMs),
      JSON.stringify(options.guards),
      options.winner,
      options.knockedOut,
      JSON.stringify(options.input ?? { v: 2, dataVersion: "battle-v2:techniques-80" }),
      iso(options.atMs + 8 * HOUR),
    ],
  );
}

describe("battle v2 den lineup (0027, ADR-0118)", () => {
  let db: PGlite;

  beforeEach(async () => {
    db = await createTestDb();
    await seedPlayer(db, ATTACKER, "mossborn");
    await seedPlayer(db, DEFENDER_A, "emberclaw", T0 - 30 * 24 * HOUR);
    await seedPlayer(db, DEFENDER_B, "emberclaw", T0 - 30 * 24 * HOUR);
  });

  afterEach(async () => {
    await db.close();
  });

  it("keeps creature_level_for_xp in parity with the shared XP curve", async () => {
    const samples = [0, 1, 665, 666, 1000, 5000, 20000, 59206];
    for (let level = 1; level <= 50; level++) {
      samples.push(xpForLevel(level));
      if (level < 50) samples.push(xpForLevel(level + 1) - 1);
    }
    for (const xp of samples) {
      const res = await rpc<number>(db, "select public.creature_level_for_xp($1) as result", [xp]);
      expect(res, `xp ${xp}`).toBe(levelForXp(xp));
    }
  });

  it("keeps warden_freshness_bp and warden_score in parity with shared den helpers", async () => {
    for (const elapsed of [0, 1, 1000, 36 * HOUR, 71 * HOUR, 72 * HOUR]) {
      const res = await rpc<number>(
        db,
        "select public.warden_freshness_bp($1::timestamptz, $2::timestamptz) as result",
        [iso(T0 - elapsed), iso(T0)],
      );
      expect(res, `elapsed ${elapsed}`).toBe(wardenFreshnessBp(T0 - elapsed, T0));
    }
    const score = await rpc<number>(
      db,
      "select public.warden_score(40, $1::timestamptz, $2::timestamptz) as result",
      [iso(T0 - 36 * HOUR), iso(T0)],
    );
    expect(score).toBe(40 * 5000);
  });

  it("prepares the top three owner-tribe guards in warden order with owner age", async () => {
    const guards: Array<{ id: string; player: string; xp: number; postedAt: number }> = [];
    const g1 = await seedCreature(db, DEFENDER_A, { xp: xpForLevel(10) });
    await postGuard(db, DEFENDER_A, g1, T0 - 2 * HOUR);
    guards.push({ id: g1, player: DEFENDER_A, xp: xpForLevel(10), postedAt: T0 - 2 * HOUR });
    const g2 = await seedCreature(db, DEFENDER_A, { xp: xpForLevel(40) });
    await postGuard(db, DEFENDER_A, g2, T0 - 36 * HOUR);
    await setPostedAt(db, g2, T0 - 36 * HOUR);
    guards.push({ id: g2, player: DEFENDER_A, xp: xpForLevel(40), postedAt: T0 - 36 * HOUR });
    const g3 = await seedCreature(db, DEFENDER_A, { xp: xpForLevel(20) });
    await postGuard(db, DEFENDER_A, g3, T0 - HOUR);
    guards.push({ id: g3, player: DEFENDER_A, xp: xpForLevel(20), postedAt: T0 - HOUR });
    const g4 = await seedCreature(db, DEFENDER_B, { xp: xpForLevel(50) });
    await postGuard(db, DEFENDER_B, g4, T0 - 60 * HOUR);
    await setPostedAt(db, g4, T0 - 60 * HOUR);
    guards.push({ id: g4, player: DEFENDER_B, xp: xpForLevel(50), postedAt: T0 - 60 * HOUR });
    const attacker = await seedCreature(db, ATTACKER, { xp: xpForLevel(10) });
    const expected = wardenOrder(
      guards.map((g) => ({
        creatureId: g.id,
        level: levelForXp(g.xp),
        postedAt: iso(g.postedAt),
      })),
      T0,
    ).map((g) => g.creatureId);
    expect(expected).toHaveLength(3);
    const prep = await prepare(db, [attacker], "req-v2-00000001", T0);
    expect(prep.outcome).toBe("ok");
    expect(prep.guards?.map((g) => g.creature_id)).toEqual(expected);
    expect(
      prep.guards?.every((g) => Date.parse(g.owner_created_at ?? "") === T0 - 30 * 24 * HOUR),
    ).toBe(true);
    expect(Date.parse(prep.profile_created_at ?? "")).toBe(T0);
  });

  it("flips only when no active owner-tribe guard is left; big dens take several attacks", async () => {
    const guardIds: string[] = [];
    for (let i = 0; i < 3; i++) {
      const id = await seedCreature(db, DEFENDER_A, { xp: xpForLevel(10) });
      await postGuard(db, DEFENDER_A, id, T0 - 2 * HOUR);
      await setPostedAt(db, id, T0 - (i + 1) * HOUR);
      guardIds.push(id);
    }
    const fourth = await seedCreature(db, DEFENDER_B, { xp: xpForLevel(10) });
    await postGuard(db, DEFENDER_B, fourth, T0 - 4 * HOUR);
    await setPostedAt(db, fourth, T0 - 4 * HOUR);
    const attackerA = await seedCreature(db, ATTACKER, { xp: xpForLevel(10) });
    const prep = await prepare(db, [attackerA], "req-v2-00000002", T0);
    expect(prep.outcome).toBe("ok");
    expect(prep.guards).toHaveLength(3);
    const top3 = (prep.guards ?? []).map((g) => g.creature_id);
    expect(top3).not.toContain(fourth);
    const applied = await apply(db, {
      ids: [attackerA],
      requestId: "req-v2-00000002",
      guards: prep.guards ?? [],
      winner: "attacker",
      knockedOut: top3,
      atMs: T0,
    });
    expect(applied.outcome).toBe("resolved");
    expect(applied.battle).toMatchObject({
      winner: "attacker",
      flipped: false,
      version: 2,
      data_version: "battle-v2:techniques-80",
    });
    expect(applied.den?.owner_tribe).toBe("emberclaw");
    const survivor = await db.query<{ status: string }>(
      "select status from public.creatures where id = $1",
      [attackerA],
    );
    expect(survivor.rows[0]?.status).toBe("home");
    const left = await db.query<{ creature_id: string }>(
      "select creature_id from public.den_guards where den_domain = $1",
      [DEN],
    );
    expect(left.rows.map((r) => r.creature_id)).toEqual([fourth]);
    const rows = await db.query<{ version: number; data_version: string }>(
      "select version, data_version from public.battles where request_id = 'req-v2-00000002'",
    );
    expect(rows.rows[0]).toEqual({ version: 2, data_version: "battle-v2:techniques-80" });

    // The next challenge faces the remaining guard and flips the den.
    const attackerB = await seedCreature(db, ATTACKER, { xp: xpForLevel(10) });
    const at2 = T0 + 6 * 1000;
    const prep2 = await prepare(db, [attackerB], "req-v2-00000003", at2);
    expect(prep2.outcome).toBe("ok");
    expect(prep2.guards?.map((g) => g.creature_id)).toEqual([fourth]);
    const applied2 = await apply(db, {
      ids: [attackerB],
      requestId: "req-v2-00000003",
      guards: prep2.guards ?? [],
      winner: "attacker",
      knockedOut: [fourth],
      atMs: at2,
    });
    expect(applied2.outcome).toBe("resolved");
    expect(applied2.battle?.flipped).toBe(true);
    expect(applied2.den?.owner_tribe).toBe("mossborn");
  });

  it("derives version 1 and a null data_version from a v1 stored input", async () => {
    const guard = await seedCreature(db, DEFENDER_A, { xp: xpForLevel(10) });
    await postGuard(db, DEFENDER_A, guard, T0 - MINUTE);
    const attacker = await seedCreature(db, ATTACKER, { xp: xpForLevel(10) });
    const prep = await prepare(db, [attacker], "req-v2-00000004", T0);
    const applied = await apply(db, {
      ids: [attacker],
      requestId: "req-v2-00000004",
      guards: prep.guards ?? [],
      winner: "attacker",
      knockedOut: [guard],
      atMs: T0,
      input: { v: 1, denBiome: "jungle", attackers: [], defenders: [] },
    });
    expect(applied.outcome).toBe("resolved");
    expect(applied.battle).toMatchObject({ version: 1, data_version: null });
  });

  it("soft-sync and newcomer floor helpers stay consistent with the SQL level curve", async () => {
    expect(denChallengeLevel(10, 30 * 24 * HOUR)).toBe(30);
    expect(denChallengeLevel(10, 2 * 24 * HOUR)).toBe(35);
    expect(denChallengeLevel(50, 2 * 24 * HOUR)).toBe(50);
  });
});
