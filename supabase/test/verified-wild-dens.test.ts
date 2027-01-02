import type { PGlite } from "@electric-sql/pglite";
import { afterEach, describe, expect, it } from "vitest";
import { applyMigrationFile, createProfile, createTestDb, STATS } from "./helpers";

// Migration 0016 (ADR-0043): verified wild dens, the soft daily cap counter, and
// per-player rows that keep no site identity.

const USER_A = "11111111-1111-4111-8111-111111111111";
const USER_B = "22222222-2222-4222-8222-222222222222";
const T0 = "2027-01-01T12:00:00Z";
const OLD_WILD = `wilds:reef:${"a".repeat(64)}`;

let db: PGlite | null = null;

afterEach(async () => {
  await db?.close();
  db = null;
});

async function hit(d: PGlite, user: string, day: string): Promise<number> {
  const res = await d.query<{ n: number }>("select public.wild_action_hit($1, $2::date) as n", [
    user,
    day,
  ]);
  return res.rows[0]?.n as number;
}

describe("0016 re-key of old wild dens", () => {
  it("returns posted creatures home, then prunes old wild dens, battles and attempts", async () => {
    db = await createTestDb({ before: "0016" });
    await createProfile(db, USER_A);
    await createProfile(db, USER_B);
    await db.query("update public.profiles set tribe_id = 'mossborn' where id = $1", [USER_A]);
    await db.query("update public.profiles set tribe_id = 'emberclaw' where id = $1", [USER_B]);
    const created = await db.query<{ id: string }>(
      "insert into public.creatures (owner_id, species_id, stats, is_starter) values ($1, 'bognewt', $2, true) returning id",
      [USER_A, STATS],
    );
    const creatureId = created.rows[0]?.id as string;
    const guard = await db.query<{ result: { outcome: string } }>(
      "select public.guard_den($1, $2, $3, 'reef', 0, $4::timestamptz) as result",
      [USER_A, creatureId, OLD_WILD, T0],
    );
    expect(guard.rows[0]?.result.outcome).toBe("guarded");
    await db.query("select public.guard_den($1, $2, 'github.com', 'caverns', 0, $3::timestamptz)", [
      USER_B,
      (
        await db.query<{ id: string }>(
          "insert into public.creatures (owner_id, species_id, stats, is_starter) values ($1, 'glowmoth', $2, true) returning id",
          [USER_B, STATS],
        )
      ).rows[0]?.id,
      T0,
    ]);
    await db.query(
      `insert into public.battles (attacker_id, attacker_tribe, defender_tribe, den_domain, winner,
         request_id, seed, input) values ($1, 'emberclaw', 'mossborn', $2, 'defender', 'req-00000001', 's', '{}')`,
      [USER_B, OLD_WILD],
    );
    await db.query(
      "insert into public.eggs (owner_id, species_id, domain) values ($1, 'reef-puffer', $2), ($1, 'bognewt', 'bbc.com')",
      [USER_A, OLD_WILD],
    );
    await db.query(
      `select public.attempt_catch($1, $2, $3::timestamptz, 'glowmoth', 'common', true, $4::jsonb, 0, $3::timestamptz, 30, 200)`,
      [USER_A, OLD_WILD, T0, STATS],
    );

    await applyMigrationFile(db, "0016_verified_wild_dens.sql");

    const creature = await db.query<{ status: string }>(
      "select status from public.creatures where id = $1",
      [creatureId],
    );
    expect(creature.rows[0]?.status).toBe("home");
    const dens = await db.query<{ domain: string }>("select domain from public.dens order by 1");
    expect(dens.rows).toEqual([{ domain: "github.com" }]);
    expect((await db.query("select * from public.den_guards")).rows).toHaveLength(1);
    expect((await db.query("select * from public.battles")).rows).toHaveLength(0);
    expect((await db.query("select * from public.encounter_attempts")).rows).toHaveLength(0);
    const eggs = await db.query<{ domain: string }>("select domain from public.eggs order by 1");
    expect(eggs.rows).toEqual([{ domain: "bbc.com" }, { domain: "wilds:reef" }]);
    // Nothing was deleted from the roster (rule 1): two starters and the caught creature.
    expect((await db.query("select * from public.creatures")).rows).toHaveLength(3);
  });
});

describe("0016 privacy guards", () => {
  it("strips the den key from any wild egg, keeping only the biome", async () => {
    db = await createTestDb();
    await createProfile(db, USER_A);
    await db.query(
      "insert into public.eggs (owner_id, species_id, domain) values ($1, 'reef-puffer', $2)",
      [USER_A, `wilds:jungle:${"b".repeat(64)}`],
    );
    await db.query("update public.eggs set domain = $1", [`wilds:swamp:${"c".repeat(64)}`]);
    const eggs = await db.query<{ domain: string }>("select domain from public.eggs");
    expect(eggs.rows).toEqual([{ domain: "wilds:swamp" }]);
  });

  it("keeps only biome buckets in encounter attempts", async () => {
    db = await createTestDb();
    await createProfile(db, USER_A);
    await expect(
      db.query(
        `select public.attempt_catch($1, 'github.com', $2::timestamptz, 'glowmoth', 'common', true, $3::jsonb, 0, $2::timestamptz, 30, 200)`,
        [USER_A, T0, JSON.stringify(STATS)],
      ),
    ).rejects.toThrow(/check constraint/i);
  });
});

describe("wild_action_hit (soft daily cap)", () => {
  it("counts per player per UTC day and keeps nothing else", async () => {
    db = await createTestDb();
    // 0151: wild_action_days cascades from profiles, so both players exist.
    await createProfile(db, USER_A);
    await createProfile(db, USER_B);
    expect(await hit(db, USER_A, "2027-01-01")).toBe(1);
    expect(await hit(db, USER_A, "2027-01-01")).toBe(2);
    expect(await hit(db, USER_B, "2027-01-01")).toBe(1);
    expect(await hit(db, USER_A, "2027-01-02")).toBe(1);
    const columns = await db.query<{ column_name: string }>(
      `select column_name from information_schema.columns
        where table_schema = 'public' and table_name = 'wild_action_days' order by ordinal_position`,
    );
    expect(columns.rows.map((r) => r.column_name)).toEqual(["player_id", "day", "actions"]);
    const persistence = await db.query<{ relpersistence: string }>(
      "select relpersistence from pg_class where oid = 'public.wild_action_days'::regclass",
    );
    expect(persistence.rows[0]?.relpersistence).toBe("u");
  });

  it("cleans up old days", async () => {
    db = await createTestDb();
    await createProfile(db, USER_A);
    await hit(db, USER_A, "2027-01-01");
    await hit(db, USER_A, "2027-01-02");
    await hit(db, USER_A, "2027-01-03");
    const res = await db.query<{ n: number }>(
      "select public.wild_action_cleanup('2027-01-02'::date) as n",
    );
    expect(res.rows[0]?.n).toBe(1);
    const left = await db.query<{ day: string }>(
      "select to_char(day, 'YYYY-MM-DD') as day from public.wild_action_days order by day",
    );
    expect(left.rows.map((r) => r.day)).toEqual(["2027-01-02", "2027-01-03"]);
  });

  it("is not reachable by anon or authenticated clients", async () => {
    db = await createTestDb();
    await createProfile(db, USER_A);
    for (const role of ["anon", "authenticated"]) {
      await db.exec(`set role ${role}`);
      try {
        await expect(hit(db, USER_A, "2027-01-01")).rejects.toThrow(/permission denied/i);
        await expect(
          db.query("select public.wild_action_cleanup('2027-01-01'::date)"),
        ).rejects.toThrow(/permission denied/i);
        await expect(db.query("select * from public.wild_action_days")).rejects.toThrow(
          /permission denied/i,
        );
      } finally {
        await db.exec("reset role");
      }
    }
    await db.exec("set role service_role");
    try {
      expect(await hit(db, USER_A, "2027-01-01")).toBe(1);
    } finally {
      await db.exec("reset role");
    }
  });
});
