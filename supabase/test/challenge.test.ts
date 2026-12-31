import type { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createProfile, createTestDb } from "./helpers";

// challenge_prepare / challenge_apply / battle_cleanup (0007, ADR-0031).

const ATTACKER = "11111111-1111-4111-8111-111111111111";
const DEFENDER = "22222222-2222-4222-8222-222222222222";
const T0 = "2027-01-01T00:00:00.000Z";
const T_1M = "2027-01-01T00:01:00.000Z";
const T_5M = "2027-01-01T00:05:00.000Z";
const T_11M = "2027-01-01T00:11:00.000Z";
const T_12M = "2027-01-01T00:12:00.000Z";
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

async function guard(db: PGlite, userId: string, creatureId: string, at = T0): Promise<void> {
  const res = await rpc<{ outcome: string }>(
    db,
    "select public.guard_den($1, $2, $3, 'jungle', 2, $4::timestamptz) as result",
    [userId, creatureId, DEN, at],
  );
  expect(res.outcome).toBe("guarded");
}

type Prepared = {
  outcome: string;
  den?: { owner_tribe: string; domain: string };
  attacker_tribe?: string;
  attackers?: Array<{ creature_id: string }>;
  guards?: Array<{ creature_id: string; posted_at: string; player_id: string }>;
  retry_at?: string;
  battle?: { id: string; winner: string };
};

function prepare(db: PGlite, ids: string[], requestId: string, at = T_1M) {
  return rpc<Prepared>(
    db,
    "select public.challenge_prepare($1, $2, $3::uuid[], $4, $5::timestamptz) as result",
    [ATTACKER, DEN, ids, requestId, at],
  );
}

type Applied = {
  outcome: string;
  battle?: {
    id: string;
    winner: string;
    flipped: boolean;
    defender_tribe: string;
    attacker_tribe: string;
    den_domain: string;
    seed: string;
  };
  den?: { owner_tribe: string; flipped_at: string | null; strength: number };
  energy?: number;
};

function apply(
  db: PGlite,
  options: {
    ids: string[];
    requestId: string;
    guards: Array<{ creature_id: string; posted_at: string }>;
    winner: string;
    knockedOut: string[];
    expectedOwner?: string;
    at?: string;
  },
) {
  return rpc<Applied>(
    db,
    `select public.challenge_apply(
       $1, $2, $3::uuid[], $4, $5::timestamptz, $6, $7::jsonb, $8, $9::uuid[],
       'seed-abc', '{"v":1}'::jsonb, 3, $10::timestamptz
     ) as result`,
    [
      ATTACKER,
      DEN,
      options.ids,
      options.requestId,
      options.at ?? T_1M,
      options.expectedOwner ?? "emberclaw",
      JSON.stringify(options.guards),
      options.winner,
      options.knockedOut,
      KO_UNTIL,
    ],
  );
}

async function creatureRow(db: PGlite, id: string) {
  const res = await db.query<{ status: string; ko_until: Date | null; owner_id: string }>(
    "select status, ko_until, owner_id from public.creatures where id = $1",
    [id],
  );
  return res.rows[0];
}

describe("challenges (0007)", () => {
  let db: PGlite;
  let attackerIds: string[];
  let guardId: string;

  beforeEach(async () => {
    db = await createTestDb();
    await seedPlayer(db, ATTACKER, "mossborn");
    await seedPlayer(db, DEFENDER, "emberclaw");
    attackerIds = [await seedCreature(db, ATTACKER), await seedCreature(db, ATTACKER)];
    guardId = await seedCreature(db, DEFENDER);
    await guard(db, DEFENDER, guardId);
  });

  afterEach(async () => {
    await db.close();
  });

  it("prepares combatants without spending energy", async () => {
    const res = await prepare(db, attackerIds, "req-00000001");
    expect(res.outcome).toBe("ok");
    expect(res.attacker_tribe).toBe("mossborn");
    expect(res.den?.owner_tribe).toBe("emberclaw");
    expect(res.attackers?.map((a) => a.creature_id)).toEqual(attackerIds);
    expect(res.guards?.map((g) => g.creature_id)).toEqual([guardId]);
    const energy = await db.query<{ energy: number }>(
      "select energy from public.profiles where id = $1",
      [ATTACKER],
    );
    expect(energy.rows[0]?.energy).toBe(12);
  });

  it("refuses the attacker's own tribe's den and an unowned den", async () => {
    const own = await seedCreature(db, DEFENDER);
    const res = await rpc<Prepared>(
      db,
      "select public.challenge_prepare($1, $2, $3::uuid[], 'req-00000002', $4::timestamptz) as result",
      [DEFENDER, DEN, [own], T_1M],
    );
    expect(res.outcome).toBe("own_den");

    const unowned = await rpc<Prepared>(
      db,
      "select public.challenge_prepare($1, 'github.com', $2::uuid[], 'req-00000003', $3::timestamptz) as result",
      [ATTACKER, attackerIds, T_1M],
    );
    expect(unowned.outcome).toBe("den_unowned");
  });

  it("refuses KO'd, posted, foreign and duplicate creatures, and the post cap", async () => {
    await db.query(
      "update public.creatures set status = 'ko', ko_until = $2::timestamptz where id = $1",
      [attackerIds[0], "2027-01-01T05:00:00Z"],
    );
    expect((await prepare(db, attackerIds, "req-00000004")).outcome).toBe("creature_ko");

    // A KO whose time has passed is healthy again (computed on read).
    await db.query("update public.creatures set ko_until = $2::timestamptz where id = $1", [
      attackerIds[0],
      "2027-01-01T00:00:30Z",
    ]);
    expect((await prepare(db, attackerIds, "req-00000005")).outcome).toBe("ok");

    expect((await prepare(db, [guardId], "req-00000006")).outcome).toBe("creature_not_found");
    const first = attackerIds[0] as string;
    expect((await prepare(db, [first, first], "req-00000007")).outcome).toBe("creature_not_found");
    expect((await prepare(db, [], "req-00000008")).outcome).toBe("creature_not_found");

    const posted = await seedCreature(db, ATTACKER);
    await rpc(
      db,
      "select public.guard_den($1, $2, 'github.com', 'caverns', 2, $3::timestamptz) as result",
      [ATTACKER, posted, T0],
    );
    expect((await prepare(db, [posted], "req-00000009")).outcome).toBe("creature_posted");

    // 1 post + 3 attackers would exceed the 3-post cap after a win.
    const third = await seedCreature(db, ATTACKER);
    expect((await prepare(db, [...attackerIds, third], "req-00000010")).outcome).toBe("post_cap");
  });

  it("flips the den on an attacker win: guards KO'd and sent home, survivors posted", async () => {
    const prep = await prepare(db, attackerIds, "req-00000011");
    const res = await apply(db, {
      ids: attackerIds,
      requestId: "req-00000011",
      guards: prep.guards ?? [],
      winner: "attacker",
      knockedOut: [guardId, attackerIds[1] as string],
    });
    expect(res.outcome).toBe("resolved");
    expect(res.battle).toMatchObject({
      winner: "attacker",
      flipped: true,
      attacker_tribe: "mossborn",
      defender_tribe: "emberclaw",
      den_domain: DEN,
      seed: "seed-abc",
    });
    expect(res.den?.owner_tribe).toBe("mossborn");
    expect(res.den?.flipped_at).not.toBeNull();
    expect(res.energy).toBe(9);

    // The defender's guard is KO'd, off the den, still owned by its player.
    const g = await creatureRow(db, guardId);
    expect(g?.status).toBe("ko");
    expect(g?.owner_id).toBe(DEFENDER);
    expect(g?.ko_until?.toISOString()).toBe(KO_UNTIL);
    const knockedAttacker = await creatureRow(db, attackerIds[1] as string);
    expect(knockedAttacker?.status).toBe("ko");
    const survivor = await creatureRow(db, attackerIds[0] as string);
    expect(survivor?.status).toBe("posted");

    const guards = await db.query<{ creature_id: string; player_id: string }>(
      "select creature_id, player_id from public.den_guards where den_domain = $1",
      [DEN],
    );
    expect(guards.rows).toEqual([{ creature_id: attackerIds[0], player_id: ATTACKER }]);
    const count = await db.query<{ n: number }>("select count(*)::int as n from public.creatures");
    expect(count.rows[0]?.n).toBe(3);

    const snapshot = await db.query("select * from public.den_snapshot($1::timestamptz)", [T_1M]);
    expect(snapshot.rows).toEqual([{ domain: DEN, owner_tribe: "mossborn", tier: 0 }]);
  });

  it("keeps the den on a defender win and KOs only knocked-out attackers", async () => {
    const prep = await prepare(db, attackerIds, "req-00000012");
    const res = await apply(db, {
      ids: attackerIds,
      requestId: "req-00000012",
      guards: prep.guards ?? [],
      winner: "defender",
      knockedOut: [attackerIds[0] as string],
    });
    expect(res.outcome).toBe("resolved");
    expect(res.battle?.flipped).toBe(false);
    expect(res.den?.owner_tribe).toBe("emberclaw");
    expect((await creatureRow(db, attackerIds[0] as string))?.status).toBe("ko");
    expect((await creatureRow(db, attackerIds[1] as string))?.status).toBe("home");
    expect((await creatureRow(db, guardId))?.status).toBe("posted");
  });

  it("is idempotent: the same request id resolves once and replays the stored battle", async () => {
    const prep = await prepare(db, attackerIds, "req-00000013");
    const options = {
      ids: attackerIds,
      requestId: "req-00000013",
      guards: prep.guards ?? [],
      winner: "attacker",
      knockedOut: [guardId],
    };
    const first = await apply(db, options);
    expect(first.outcome).toBe("resolved");
    const second = await apply(db, options);
    expect(second.outcome).toBe("duplicate");
    expect(second.battle?.id).toBe(first.battle?.id);
    const again = await prepare(db, attackerIds, "req-00000013");
    expect(again.outcome).toBe("duplicate");

    const energy = await db.query<{ energy: number }>(
      "select energy from public.profiles where id = $1",
      [ATTACKER],
    );
    expect(energy.rows[0]?.energy).toBe(9);
    const battles = await db.query<{ n: number }>("select count(*)::int as n from public.battles");
    expect(battles.rows[0]?.n).toBe(1);
  });

  it("reports stale when the den changed after prepare", async () => {
    const prep = await prepare(db, attackerIds, "req-00000014");
    const extra = await seedCreature(db, DEFENDER);
    await guard(db, DEFENDER, extra, T_1M);
    const res = await apply(db, {
      ids: attackerIds,
      requestId: "req-00000014",
      guards: prep.guards ?? [],
      winner: "attacker",
      knockedOut: [guardId],
    });
    expect(res.outcome).toBe("stale");
    const wrongOwner = await apply(db, {
      ids: attackerIds,
      requestId: "req-00000014",
      guards: [...(prep.guards ?? []), { creature_id: extra, posted_at: T_1M }],
      winner: "attacker",
      knockedOut: [guardId, extra],
      expectedOwner: "tidewalkers",
    });
    expect(wrongOwner.outcome).toBe("stale");
    // Nothing was charged or written.
    const battles = await db.query<{ n: number }>("select count(*)::int as n from public.battles");
    expect(battles.rows[0]?.n).toBe(0);
  });

  it("rejects results the battle could not have produced", async () => {
    const prep = await prepare(db, attackerIds, "req-00000015");
    const base = { ids: attackerIds, requestId: "req-00000015", guards: prep.guards ?? [] };
    // Attackers cannot win while a guard is still standing.
    expect((await apply(db, { ...base, winner: "attacker", knockedOut: [] })).outcome).toBe(
      "invalid_result",
    );
    // Nor win with every attacker knocked out.
    expect(
      (await apply(db, { ...base, winner: "attacker", knockedOut: [guardId, ...attackerIds] }))
        .outcome,
    ).toBe("invalid_result");
    // Defenders cannot win with every guard knocked out.
    expect((await apply(db, { ...base, winner: "defender", knockedOut: [guardId] })).outcome).toBe(
      "invalid_result",
    );
    // A KO for a creature that was not in the battle.
    const outsider = await seedCreature(db, DEFENDER);
    expect((await apply(db, { ...base, winner: "defender", knockedOut: [outsider] })).outcome).toBe(
      "invalid_result",
    );
  });

  it("refuses insufficient energy without writing anything", async () => {
    await db.query(
      "update public.profiles set energy = 2, energy_updated_at = $2::timestamptz where id = $1",
      [ATTACKER, T_1M],
    );
    const prep = await prepare(db, attackerIds, "req-00000016");
    const res = await apply(db, {
      ids: attackerIds,
      requestId: "req-00000016",
      guards: prep.guards ?? [],
      winner: "attacker",
      knockedOut: [guardId],
    });
    expect(res.outcome).toBe("insufficient_energy");
    expect((await creatureRow(db, guardId))?.status).toBe("posted");
  });

  it("puts a just-flipped den on a 10-minute cooldown and throttles rapid challenges", async () => {
    const prep = await prepare(db, attackerIds, "req-00000017");
    await apply(db, {
      ids: attackerIds,
      requestId: "req-00000017",
      guards: prep.guards ?? [],
      winner: "attacker",
      knockedOut: [guardId],
    });

    const retaker = await seedCreature(db, DEFENDER);
    const during = await rpc<Prepared>(
      db,
      "select public.challenge_prepare($1, $2, $3::uuid[], 'req-00000018', $4::timestamptz) as result",
      [DEFENDER, DEN, [retaker], T_5M],
    );
    expect(during.outcome).toBe("den_cooldown");
    expect(new Date(during.retry_at as string).toISOString()).toBe(T_11M);

    const after = await rpc<Prepared>(
      db,
      "select public.challenge_prepare($1, $2, $3::uuid[], 'req-00000019', $4::timestamptz) as result",
      [DEFENDER, DEN, [retaker], T_12M],
    );
    expect(after.outcome).toBe("ok");

    // The attacker's own next challenge within 5 seconds is throttled.
    await db.query(
      "update public.dens set owner_tribe = 'tidewalkers', flipped_at = null where domain = $1",
      [DEN],
    );
    const fresh = await seedCreature(db, ATTACKER);
    const throttled = await prepare(db, [fresh], "req-00000020", "2027-01-01T00:01:02.000Z");
    expect(throttled.outcome).toBe("throttled");
  });

  it("battle_cleanup deletes only records older than the cutoff", async () => {
    const prep = await prepare(db, attackerIds, "req-00000021");
    await apply(db, {
      ids: attackerIds,
      requestId: "req-00000021",
      guards: prep.guards ?? [],
      winner: "defender",
      knockedOut: [],
    });
    expect(
      await rpc<number>(db, "select public.battle_cleanup($1::timestamptz) as result", [T0]),
    ).toBe(0);
    expect(
      await rpc<number>(db, "select public.battle_cleanup($1::timestamptz) as result", [T_5M]),
    ).toBe(1);
  });

  it("is executable only by service_role", async () => {
    for (const role of ["anon", "authenticated"]) {
      const res = await db.query<{ ok: boolean }>(
        "select has_function_privilege($1, 'public.challenge_apply(uuid, text, uuid[], text, timestamptz, text, jsonb, text, uuid[], text, jsonb, int, timestamptz, int, int, int)', 'execute') as ok",
        [role],
      );
      expect(res.rows[0]?.ok, role).toBe(false);
      const table = await db.query<{ ok: boolean }>(
        "select has_table_privilege($1, 'public.battles', 'select') as ok",
        [role],
      );
      expect(table.rows[0]?.ok, role).toBe(false);
    }
  });
});
