import type { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createProfile, createTestDb } from "./helpers";

// Migration 0045 (ADR-0142): fair knockouts — one creature stays home on a
// first loss, so a first loss never knocks out the whole roster. A repeat loss
// (the previous challenge was also a loss) knocks the team out as before.

const ATTACKER = "11111111-1111-4111-8111-111111111111";
const DEFENDER = "22222222-2222-4222-8222-222222222222";
const T0 = "2027-01-01T00:00:00.000Z";
const T_1M = "2027-01-01T00:01:00.000Z";
const T_5M = "2027-01-01T00:05:00.000Z";
const _T_11M = "2027-01-01T00:11:00.000Z";
const _T_12M = "2027-01-01T00:12:00.000Z";
const _T_20M = "2027-01-01T00:20:00.000Z";
const KO_UNTIL = "2027-01-01T08:01:00.000Z";
const DEN = "youtube.com";
const STATS = JSON.stringify({ vigor: 5, bite: 5, guard: 3, wits: 4 });

async function rpc<T>(db: PGlite, sql: string, params: unknown[]): Promise<T> {
  const res = await db.query<{ result: T }>(sql, params);
  return res.rows[0]?.result as T;
}

async function seedPlayer(db: PGlite, userId: string, tribe: string): Promise<void> {
  await createProfile(db, userId);
  await db.query("update public.profiles set tribe_id = $2, energy_updated_at = $3 where id = $1", [
    userId,
    tribe,
    T0,
  ]);
}

async function seedCreature(db: PGlite, userId: string): Promise<string> {
  const res = await db.query<{ id: string }>(
    "insert into public.creatures (owner_id, species_id, stats) values ($1, 'bognewt', $2) returning id",
    [userId, STATS],
  );
  return res.rows[0]?.id as string;
}

async function guard(db: PGlite, userId: string, creatureId: string): Promise<void> {
  const res = await rpc<{ outcome: string }>(
    db,
    "select public.guard_den($1, $2, $3, 'jungle', 2, $4::timestamptz) as result",
    [userId, creatureId, DEN, T0],
  );
  expect(res.outcome).toBe("guarded");
}

type Prepared = {
  outcome: string;
  guards?: Array<{ creature_id: string; posted_at: string }>;
};

type Applied = {
  outcome: string;
  stayed_home?: string | null;
  battle?: { id: string; knocked_out?: string[]; winner: string };
};

async function prepare(db: PGlite, ids: string[], requestId: string, at: string) {
  const res = await rpc<Prepared>(
    db,
    "select public.challenge_prepare($1, $2, $3::uuid[], $4, $5::timestamptz) as result",
    [ATTACKER, DEN, ids, requestId, at],
  );
  expect(res.outcome).toBe("ok");
  return res;
}

async function lose(
  db: PGlite,
  options: {
    ids: string[];
    requestId: string;
    guards: Array<{ creature_id: string; posted_at: string }>;
    knockedOut: string[];
    at: string;
  },
): Promise<Applied> {
  return rpc<Applied>(
    db,
    `select public.challenge_apply(
       $1, $2, $3::uuid[], $4, $5::timestamptz, $6, $7::jsonb, 'defender', $8::uuid[],
       'seed-abc', '{"v":1}'::jsonb, 3, $9::timestamptz
     ) as result`,
    [
      ATTACKER,
      DEN,
      options.ids,
      options.requestId,
      options.at,
      "emberclaw",
      JSON.stringify(options.guards),
      options.knockedOut,
      KO_UNTIL,
    ],
  );
}

async function statusOf(db: PGlite, id: string) {
  const res = await db.query<{ status: string; ko_until: Date | null }>(
    "select status, ko_until from public.creatures where id = $1",
    [id],
  );
  return res.rows[0];
}

async function battleKo(db: PGlite, requestId: string) {
  const res = await db.query<{ knocked_out: string[] }>(
    "select knocked_out from public.battles where request_id = $1",
    [requestId],
  );
  return res.rows[0]?.knocked_out;
}

describe("fair knockouts (0045, ADR-0142)", () => {
  let db: PGlite;
  let attackerIds: string[];
  let guardId: string;

  beforeEach(async () => {
    db = await createTestDb();
    await seedPlayer(db, ATTACKER, "mossborn");
    await seedPlayer(db, DEFENDER, "emberclaw");
    attackerIds = [
      await seedCreature(db, ATTACKER),
      await seedCreature(db, ATTACKER),
      await seedCreature(db, ATTACKER),
    ];
    guardId = await seedCreature(db, DEFENDER);
    await guard(db, DEFENDER, guardId);
  });

  afterEach(async () => {
    await db.close();
  });

  it("spares one creature (last in squad order) on a first loss with a 3-creature squad", async () => {
    const prep = await prepare(db, attackerIds, "fair-00000001", T_1M);
    const res = await lose(db, {
      ids: attackerIds,
      requestId: "fair-00000001",
      guards: prep.guards ?? [],
      knockedOut: attackerIds,
      at: T_1M,
    });
    expect(res.outcome).toBe("resolved");
    expect(res.stayed_home).toBe(attackerIds[2]);
    // Two are knocked out for 8 h; the reserve went home and is ready.
    for (const id of attackerIds.slice(0, 2)) {
      expect(await statusOf(db, id)).toMatchObject({ status: "ko" });
      expect((await statusOf(db, id))?.ko_until).not.toBeNull();
    }
    expect(await statusOf(db, attackerIds[2] as string)).toMatchObject({
      status: "home",
      ko_until: null,
    });
    // The stored battle records who was actually knocked out.
    expect(await battleKo(db, "fair-00000001")).toEqual(attackerIds.slice(0, 2));
  });

  it("knocks the whole team out on a repeat loss", async () => {
    const first = await prepare(db, attackerIds, "fair-00000002", T_1M);
    await lose(db, {
      ids: attackerIds,
      requestId: "fair-00000002",
      guards: first.guards ?? [],
      knockedOut: attackerIds,
      at: T_1M,
    });
    const last = attackerIds[2] as string;
    const second = await prepare(db, [last], "fair-00000003", T_5M);
    const res = await lose(db, {
      ids: [last],
      requestId: "fair-00000003",
      guards: second.guards ?? [],
      knockedOut: [last],
      at: T_5M,
    });
    expect(res.outcome).toBe("resolved");
    expect(res.stayed_home).toBeNull();
    expect(await statusOf(db, last)).toMatchObject({ status: "ko" });
  });

  it("spares nobody when another healthy creature is already at home", async () => {
    const extra = await seedCreature(db, ATTACKER);
    const prep = await prepare(db, attackerIds, "fair-00000004", T_1M);
    const res = await lose(db, {
      ids: attackerIds,
      requestId: "fair-00000004",
      guards: prep.guards ?? [],
      knockedOut: attackerIds,
      at: T_1M,
    });
    expect(res.outcome).toBe("resolved");
    expect(res.stayed_home).toBeNull();
    for (const id of attackerIds) {
      expect(await statusOf(db, id)).toMatchObject({ status: "ko" });
    }
    expect(await statusOf(db, extra)).toMatchObject({ status: "home" });
  });

  it("does not spare anyone on a win or on a defender's creature", async () => {
    const prep = await prepare(db, attackerIds, "fair-00000005", T_1M);
    const won = await rpc<Applied>(
      db,
      `select public.challenge_apply(
         $1, $2, $3::uuid[], $4, $5::timestamptz, $6, $7::jsonb, 'attacker', $8::uuid[],
         'seed-abc', '{"v":1}'::jsonb, 3, $9::timestamptz
       ) as result`,
      [
        ATTACKER,
        DEN,
        attackerIds,
        "fair-00000005",
        T_1M,
        "emberclaw",
        JSON.stringify(prep.guards ?? []),
        [guardId],
        KO_UNTIL,
      ],
    );
    expect(won.outcome).toBe("resolved");
    expect(won.stayed_home).toBeNull();
    expect(await statusOf(db, guardId)).toMatchObject({ status: "ko" });
    // The three surviving attackers now guard the flipped den.
    for (const id of attackerIds) {
      expect(await statusOf(db, id)).toMatchObject({ status: "posted" });
    }
  });
});
