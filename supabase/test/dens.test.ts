import type { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createProfile, createTestDb, STATS } from "./helpers";

const USER_A = "11111111-1111-4111-8111-111111111111";
const USER_B = "22222222-2222-4222-8222-222222222222";
const T0 = "2027-01-01T00:00:00.000Z";
const T_PLUS_36H = "2027-01-02T12:00:00.000Z";
const T_PLUS_72H = "2027-01-04T00:00:00.000Z";

async function rpc<T>(db: PGlite, sql: string, params: unknown[]): Promise<T> {
  const res = await db.query<{ result: T }>(sql, params);
  return res.rows[0]?.result as T;
}

async function seedPlayer(db: PGlite, userId: string, tribe: string): Promise<string> {
  await createProfile(db, userId);
  await db.query("update public.profiles set tribe_id = $2, energy_updated_at = $3 where id = $1", [
    userId,
    tribe,
    T0,
  ]);
  const res = await db.query<{ id: string }>(
    "insert into public.creatures (owner_id, species_id, stats, is_starter) values ($1, 'bognewt', $2, true) returning id",
    [userId, STATS],
  );
  return res.rows[0]?.id as string;
}

async function seedCreature(db: PGlite, userId: string): Promise<string> {
  const res = await db.query<{ id: string }>(
    "insert into public.creatures (owner_id, species_id, stats) values ($1, 'bognewt', $2) returning id",
    [userId, STATS],
  );
  return res.rows[0]?.id as string;
}

type GuardResult = {
  outcome: string;
  guards?: Array<{ creature_id: string; player_id: string }>;
  den?: { domain: string; owner_tribe: string | null; strength: number };
  energy?: number;
};

function guard(db: PGlite, userId: string, creatureId: string, domain = "youtube.com") {
  return rpc<GuardResult>(
    db,
    "select public.guard_den($1, $2, $3, 'jungle', 2, $4::timestamptz) as result",
    [userId, creatureId, domain, T0],
  );
}

describe("dens, guards and scout eggs (0003)", () => {
  let db: PGlite;

  beforeEach(async () => {
    db = await createTestDb();
  });

  afterEach(async () => {
    await db.close();
  });

  it("guards an unowned den: claims it for the tribe, adds guard-stat strength, posts the creature", async () => {
    const creatureId = await seedPlayer(db, USER_A, "mossborn");

    const result = await guard(db, USER_A, creatureId);
    expect(result.outcome).toBe("guarded");
    expect(result.den).toMatchObject({
      domain: "youtube.com",
      owner_tribe: "mossborn",
      strength: 2,
    });
    expect(result.energy).toBe(10);

    const creature = await db.query<{ status: string }>(
      "select status from public.creatures where id = $1",
      [creatureId],
    );
    expect(creature.rows[0]?.status).toBe("posted");

    const guards = await db.query<{ count: number }>(
      "select count(*)::int as count from public.den_guards where den_domain = 'youtube.com'",
    );
    expect(guards.rows[0]?.count).toBe(1);
  });

  it("returns every active guard so no re-scout is needed (0158, ADR-0713)", async () => {
    const mate = await seedPlayer(db, USER_B, "mossborn");
    const mine = await seedPlayer(db, USER_A, "mossborn");
    expect((await guard(db, USER_B, mate)).outcome).toBe("guarded");

    const result = await guard(db, USER_A, mine);
    expect(result.outcome).toBe("guarded");
    expect(result.energy).toBe(10);
    expect(result.guards?.map((g) => g.creature_id).sort()).toEqual([mate, mine].sort());
    expect(result.guards?.map((g) => g.player_id).sort()).toEqual([USER_A, USER_B].sort());
  });

  it("caps a player at 3 posts and does not spend energy on failures", async () => {
    const first = await seedPlayer(db, USER_A, "mossborn");
    const others = [
      await seedCreature(db, USER_A),
      await seedCreature(db, USER_A),
      await seedCreature(db, USER_A),
    ];

    expect((await guard(db, USER_A, first)).outcome).toBe("guarded");
    expect((await guard(db, USER_A, others[0] as string)).outcome).toBe("guarded");
    expect((await guard(db, USER_A, others[1] as string)).outcome).toBe("guarded");

    const fourth = await guard(db, USER_A, others[2] as string);
    expect(fourth.outcome).toBe("post_cap");

    const profile = await db.query<{ energy: number }>(
      "select energy from public.profiles where id = $1",
      [USER_A],
    );
    expect(profile.rows[0]?.energy).toBe(6);
  });

  it("refuses KO and other players' creatures, and banks energy regen like shared/src/energy.ts", async () => {
    const mine = await seedPlayer(db, USER_A, "mossborn");
    const theirs = await seedPlayer(db, USER_B, "emberclaw");

    expect((await guard(db, USER_A, theirs)).outcome).toBe("creature_not_found");

    await db.query("update public.creatures set status = 'ko', ko_until = $2 where id = $1", [
      mine,
      "2027-01-01T08:00:00.000Z",
    ]);
    expect((await guard(db, USER_A, mine)).outcome).toBe("creature_ko");

    // One energy 20 minutes ago becomes 2 by T0: a 1-energy scout succeeds and
    // leaves 1, proving the SQL regen mirrors the shared model.
    await db.query(
      "update public.profiles set energy = 1, energy_updated_at = '2026-12-31T23:40:00.000Z' where id = $1",
      [USER_A],
    );
    const scout = await rpc<{ outcome: string; energy: number }>(
      db,
      "select public.scout_den($1, 'youtube.com', 'jungle', 1, $2::timestamptz, null) as result",
      [USER_A, T0],
    );
    expect(scout.outcome).toBe("scouted");
    expect(scout.energy).toBe(1);

    // Zero effective energy refuses a guard without posting the creature.
    await db.query("update public.profiles set energy = 0, energy_updated_at = $2 where id = $1", [
      USER_A,
      T0,
    ]);
    await db.query("update public.creatures set status = 'home', ko_until = null where id = $1", [
      mine,
    ]);
    expect((await guard(db, USER_A, mine)).outcome).toBe("insufficient_energy");
  });

  it("scouts guards and strength, grants at most one egg per day, and does not claim ownership", async () => {
    const creatureId = await seedPlayer(db, USER_A, "mossborn");

    const first = await rpc<{
      outcome: string;
      den: { owner_tribe: string | null; strength: number };
      guards: unknown[];
      egg: { species_id: string } | null;
    }>(
      db,
      "select public.scout_den($1, 'youtube.com', 'jungle', 1, $2::timestamptz, 'canopy-howler') as result",
      [USER_A, T0],
    );
    expect(first.outcome).toBe("scouted");
    expect(first.den.owner_tribe).toBeNull();
    expect(first.egg).toEqual({ species_id: "canopy-howler" });

    const second = await rpc<{ egg: { species_id: string } | null }>(
      db,
      "select public.scout_den($1, 'youtube.com', 'jungle', 1, $2::timestamptz, 'canopy-howler') as result",
      [USER_A, T0],
    );
    expect(second.egg).toBeNull();

    await guard(db, USER_A, creatureId);
    const afterGuard = await rpc<{
      den: { owner_tribe: string; strength: number };
      guards: Array<{ creature_id: string }>;
    }>(
      db,
      "select public.scout_den($1, 'youtube.com', 'jungle', 1, $2::timestamptz, null) as result",
      [USER_A, T0],
    );
    expect(afterGuard.den).toMatchObject({ owner_tribe: "mossborn", strength: 2 });
    expect(afterGuard.guards.map((entry) => entry.creature_id)).toEqual([creatureId]);
  });

  it("refreshes a post at the same den, and reports owned dens in the snapshot", async () => {
    const creatureId = await seedPlayer(db, USER_A, "mossborn");
    await guard(db, USER_A, creatureId);

    const snapshot = await db.query<{ domain: string; owner_tribe: string; tier: number }>(
      "select * from public.den_snapshot($1::timestamptz)",
      [T0],
    );
    expect(snapshot.rows).toEqual([{ domain: "youtube.com", owner_tribe: "mossborn", tier: 0 }]);

    const refreshed = await rpc<GuardResult>(
      db,
      "select public.guard_den($1, $2, 'youtube.com', 'jungle', 2, $3::timestamptz) as result",
      [USER_A, creatureId, T_PLUS_36H],
    );
    expect(refreshed.outcome).toBe("refreshed");
    expect(refreshed.den?.strength).toBe(2);

    const guards = await db.query<{ count: number }>(
      "select count(*)::int as count from public.den_guards",
    );
    expect(guards.rows[0]?.count).toBe(1);
  });

  it("decays strength linearly to zero over 72h, unowns the den and returns (never deletes) the creature", async () => {
    const creatureId = await seedPlayer(db, USER_A, "mossborn");
    await guard(db, USER_A, creatureId);

    const halfway = await rpc<{ expired_guards: number; dens_cleared: number }>(
      db,
      "select public.decay_dens($1::timestamptz) as result",
      [T_PLUS_36H],
    );
    expect(halfway).toMatchObject({ expired_guards: 0, dens_cleared: 0 });
    const midDen = await db.query<{ owner_tribe: string; strength: number }>(
      "select owner_tribe, strength::double precision as strength from public.dens where domain = 'youtube.com'",
    );
    expect(midDen.rows[0]).toEqual({ owner_tribe: "mossborn", strength: 1 });

    const done = await rpc<{ expired_guards: number; dens_cleared: number }>(
      db,
      "select public.decay_dens($1::timestamptz) as result",
      [T_PLUS_72H],
    );
    expect(done).toMatchObject({ expired_guards: 1, dens_cleared: 1 });

    const den = await db.query<{ owner_tribe: string | null; strength: number }>(
      "select owner_tribe, strength::double precision as strength from public.dens where domain = 'youtube.com'",
    );
    expect(den.rows[0]).toEqual({ owner_tribe: null, strength: 0 });

    const creature = await db.query<{ status: string; count: number }>(
      "select status, (select count(*)::int from public.creatures where id = $1) as count from public.creatures where id = $1",
      [creatureId],
    );
    expect(creature.rows[0]).toEqual({ status: "home", count: 1 });

    const snapshot = await db.query("select * from public.den_snapshot($1::timestamptz)", [
      T_PLUS_72H,
    ]);
    expect(snapshot.rows).toEqual([]);
  });

  it("denies anon/authenticated direct access to den tables and RPCs", async () => {
    const creatureId = await seedPlayer(db, USER_A, "mossborn");
    await guard(db, USER_A, creatureId);

    await db.exec("set role authenticated");
    try {
      await expect(db.query("select * from public.dens")).rejects.toThrow(/permission denied/i);
      await expect(db.query("select * from public.den_guards")).rejects.toThrow(
        /permission denied/i,
      );
      await expect(
        db.query("insert into public.dens (domain, biome) values ('evil.com', 'jungle')"),
      ).rejects.toThrow(/permission denied/i);
    } finally {
      await db.exec("reset role");
    }

    await db.exec("set role anon");
    try {
      await expect(db.query("select * from public.eggs")).rejects.toThrow(/permission denied/i);
      await expect(db.query("select public.decay_dens($1::timestamptz)", [T0])).rejects.toThrow(
        /permission denied/i,
      );
      await expect(
        db.query("select public.guard_den($1, $2, 'youtube.com', 'jungle', 2, $3::timestamptz)", [
          USER_A,
          creatureId,
          T0,
        ]),
      ).rejects.toThrow(/permission denied/i);
    } finally {
      await db.exec("reset role");
    }
  });
});
