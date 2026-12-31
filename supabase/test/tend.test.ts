import type { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createProfile, createTestDb, STATS } from "./helpers";

// Migration 0010 (ADR-0036): tending KO'd creatures, and a fully KO'd team can
// still scout and catch.
const USER_A = "11111111-1111-4111-8111-111111111111";
const USER_B = "22222222-2222-4222-8222-222222222222";
const HOUR = 60 * 60 * 1000;
const BASE = Date.UTC(2027, 0, 1, 12);
const at = (ms: number) => new Date(BASE + ms).toISOString();

type TendResult = {
  outcome: string;
  retry_at?: string;
  tends_left?: number;
  creature?: { status: string; ko_until: string | null; ko_tends: number };
};

async function seedPlayer(db: PGlite, userId: string): Promise<string> {
  await createProfile(db, userId);
  await db.query(
    "update public.profiles set tribe_id = 'mossborn', energy_updated_at = $2 where id = $1",
    [userId, at(0)],
  );
  const res = await db.query<{ id: string }>(
    "insert into public.creatures (owner_id, species_id, stats) values ($1, 'bognewt', $2) returning id",
    [userId, STATS],
  );
  return res.rows[0]?.id as string;
}

async function knockOut(db: PGlite, creatureId: string, atMs: number): Promise<void> {
  await db.query("update public.creatures set status = 'ko', ko_until = $2 where id = $1", [
    creatureId,
    at(atMs + 8 * HOUR),
  ]);
}

async function tend(db: PGlite, userId: string, creatureId: string, atMs: number) {
  const res = await db.query<{ result: TendResult }>(
    "select public.tend_creature($1, $2, $3::timestamptz) as result",
    [userId, creatureId, at(atMs)],
  );
  return res.rows[0]?.result as TendResult;
}

async function koUntilOf(db: PGlite, creatureId: string): Promise<number> {
  const res = await db.query<{ ko_until: Date | string }>(
    "select ko_until from public.creatures where id = $1",
    [creatureId],
  );
  return new Date(res.rows[0]?.ko_until as string).getTime();
}

describe("tending KO'd creatures (0010)", () => {
  let db: PGlite;

  beforeEach(async () => {
    db = await createTestDb();
  });

  afterEach(async () => {
    await db.close();
  });

  it("cuts 30 minutes per tend, once an hour, at most 2h per KO (8h -> 6h)", async () => {
    const id = await seedPlayer(db, USER_A);
    await knockOut(db, id, 0);

    const first = await tend(db, USER_A, id, 0);
    expect(first.outcome).toBe("tended");
    expect(first.tends_left).toBe(3);
    expect(await koUntilOf(db, id)).toBe(BASE + 7.5 * HOUR);

    const tooSoon = await tend(db, USER_A, id, 30 * 60_000);
    expect(tooSoon.outcome).toBe("tend_cooldown");
    expect(new Date(tooSoon.retry_at as string).getTime()).toBe(BASE + HOUR);

    expect((await tend(db, USER_A, id, HOUR)).outcome).toBe("tended");
    expect((await tend(db, USER_A, id, 2 * HOUR)).outcome).toBe("tended");
    const fourth = await tend(db, USER_A, id, 3 * HOUR);
    expect(fourth.outcome).toBe("tended");
    expect(fourth.tends_left).toBe(0);
    expect(await koUntilOf(db, id)).toBe(BASE + 6 * HOUR);

    expect((await tend(db, USER_A, id, 4 * HOUR)).outcome).toBe("tend_cap");
    expect(await koUntilOf(db, id)).toBe(BASE + 6 * HOUR);
  });

  it("costs no energy", async () => {
    const id = await seedPlayer(db, USER_A);
    await knockOut(db, id, 0);
    const before = await db.query<{ energy: number }>(
      "select energy from public.profiles where id = $1",
      [USER_A],
    );
    await tend(db, USER_A, id, 0);
    const after = await db.query<{ energy: number }>(
      "select energy from public.profiles where id = $1",
      [USER_A],
    );
    expect(after.rows[0]?.energy).toBe(before.rows[0]?.energy);
  });

  it("refuses healthy creatures, recovered KOs and other players' creatures", async () => {
    const id = await seedPlayer(db, USER_A);
    const theirs = await seedPlayer(db, USER_B);
    expect((await tend(db, USER_A, id, 0)).outcome).toBe("not_ko");
    await knockOut(db, theirs, 0);
    expect((await tend(db, USER_A, theirs, 0)).outcome).toBe("creature_not_found");
    await knockOut(db, id, 0);
    expect((await tend(db, USER_A, id, 9 * HOUR)).outcome).toBe("not_ko");
    const ghost = "99999999-9999-4999-8999-999999999999";
    expect((await tend(db, ghost, id, 0)).outcome).toBe("profile_missing");
  });

  it("sends a creature home when a tend finishes its rest", async () => {
    const id = await seedPlayer(db, USER_A);
    await knockOut(db, id, 0);
    const result = await tend(db, USER_A, id, 7.75 * HOUR);
    expect(result.outcome).toBe("tended");
    expect(result.creature).toMatchObject({ status: "home", ko_until: null });
  });

  it("gives a fresh allowance on a new KO", async () => {
    const id = await seedPlayer(db, USER_A);
    await knockOut(db, id, 0);
    for (const h of [0, 1, 2, 3]) {
      expect((await tend(db, USER_A, id, h * HOUR)).outcome).toBe("tended");
    }
    // Recovered at +6h, knocked out again at +10h.
    await knockOut(db, id, 10 * HOUR);
    const row = await db.query<{ ko_tends: number; last_tended_at: string | null }>(
      "select ko_tends, last_tended_at from public.creatures where id = $1",
      [id],
    );
    expect(row.rows[0]).toEqual({ ko_tends: 0, last_tended_at: null });
    expect((await tend(db, USER_A, id, 10 * HOUR)).outcome).toBe("tended");
  });

  it("lets a player whose whole team is KO'd still scout and catch", async () => {
    const id = await seedPlayer(db, USER_A);
    await knockOut(db, id, 0);

    const scout = await db.query<{ result: { outcome: string } }>(
      "select public.scout_den($1, 'youtube.com', 'jungle', 1, $2::timestamptz, null) as result",
      [USER_A, at(0)],
    );
    expect(scout.rows[0]?.result.outcome).toBe("scouted");

    const caught = await db.query<{
      result: { outcome: string; creature: { id: string; status: string } };
    }>(
      `select public.attempt_catch($1, 'wilds:caverns:1234', $2::timestamptz, 'glowmoth', 'common', true,
              $3::jsonb, 1, $4::timestamptz, 20, 200) as result`,
      [USER_A, at(0), STATS, at(60_000)],
    );
    expect(caught.rows[0]?.result.outcome).toBe("caught");
    // The new catch is healthy and can fight straight away.
    expect(caught.rows[0]?.result.creature.status).toBe("home");
  });

  it("denies anon/authenticated direct access to tend_creature", async () => {
    for (const role of ["anon", "authenticated"]) {
      const res = await db.query<{ allowed: boolean }>(
        "select has_function_privilege($1, 'public.tend_creature(uuid, uuid, timestamptz, int, int, int, int)', 'execute') as allowed",
        [role],
      );
      expect(res.rows[0]?.allowed).toBe(false);
    }
    // 0021 replaced the 6-argument function with the 7-argument one (ADR-0108).
    const old = await db.query<{ old: string | null }>(
      "select to_regprocedure('public.tend_creature(uuid, uuid, timestamptz, int, int, int)')::text as old",
    );
    expect(old.rows[0]?.old).toBeNull();
  });
});
