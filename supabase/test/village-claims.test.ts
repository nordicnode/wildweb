import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createProfile, createTestDb, STATS } from "./helpers";

// Migrations 0132-0134 (living villages C9, ADR-0537/0538): village_claim caps
// claims at one per village per day and five a day, spends delivery materials
// without going negative, verifies show/catch conditions against server state,
// pays Shells and records only the player, day and 16-bit bucket; village_donate
// caps Shells at 50 per player per day; village_cleanup prunes both ledgers.

const DAY = "2027-01-04";
const NEXT_DAY = "2027-01-05";
const NOW = "2027-01-04T12:00:00.000Z";
const USER_A = "11111111-1111-4111-8111-111111111111";
const USER_B = "22222222-2222-4222-8222-222222222222";
const BUCKET_A = "wilds:swamp:0a1b";
const BUCKET_B = "wilds:reef:2c3d";

async function rpc<T>(db: PGlite, sql: string, params: unknown[] = []): Promise<T> {
  const res = await db.query<{ r: T }>(sql, params);
  return res.rows[0]?.r as T;
}

function claim(
  db: PGlite,
  user: string,
  options: {
    day?: string;
    bucket?: string;
    kind?: string;
    shells?: number;
    material?: string | null;
    materialCount?: number | null;
    bonusMaterial?: string | null;
    speciesId?: string | null;
    creatureId?: string | null;
    now?: string;
  } = {},
) {
  return rpc<Record<string, unknown>>(
    db,
    `select public.village_claim(
       p_user_id => $1::uuid,
       p_utc_day => $2::date,
       p_bucket16 => $3,
       p_kind => $4,
       p_shells => $5::int,
       p_material => $6,
       p_material_count => $7::int,
       p_bonus_material => $8,
       p_species_id => $9,
       p_creature_id => $10::uuid,
       p_now => $11::timestamptz
     ) as r`,
    [
      user,
      options.day ?? DAY,
      options.bucket ?? BUCKET_A,
      options.kind ?? "show",
      options.shells ?? 15,
      options.material ?? null,
      options.materialCount ?? null,
      options.bonusMaterial ?? null,
      options.speciesId ?? null,
      options.creatureId ?? null,
      options.now ?? NOW,
    ],
  );
}

async function addCreature(db: PGlite, user: string, speciesId: string): Promise<string> {
  const res = await db.query<{ id: string }>(
    "insert into public.creatures (owner_id, species_id, stats) values ($1, $2, $3::jsonb) returning id",
    [user, speciesId, STATS],
  );
  return res.rows[0]?.id as string;
}

describe("0132-0134 village claims and donations (ADR-0537/0538)", () => {
  let db: PGlite;
  let creature: string;

  beforeEach(async () => {
    db = await createTestDb();
    await createProfile(db, USER_A, "A");
    await createProfile(db, USER_B, "B");
    creature = await addCreature(db, USER_A, "bognewt");
  });

  afterEach(async () => {
    await db.close();
  });

  it("claims a show request once per village per day and pays Shells", async () => {
    const res = await claim(db, USER_A, {
      kind: "show",
      speciesId: "bognewt",
      creatureId: creature,
      shells: 15,
    });
    expect(res).toMatchObject({ outcome: "claimed", reward_shells: 15, claims_today: 1 });
    const profile = await db.query<{ shells: number; village_helps: number }>(
      "select shells, village_helps from public.profiles where id = $1",
      [USER_A],
    );
    expect(profile.rows[0]).toMatchObject({ shells: 15, village_helps: 1 });

    const again = await claim(db, USER_A, {
      kind: "show",
      speciesId: "bognewt",
      creatureId: creature,
    });
    expect(again.outcome).toBe("already_helped");

    // Another village the same day is fine; another player is independent.
    const otherVillage = await claim(db, USER_A, {
      bucket: BUCKET_B,
      kind: "show",
      speciesId: "bognewt",
      creatureId: creature,
    });
    expect(otherVillage.outcome).toBe("claimed");
    const otherPlayer = await claim(db, USER_B, {
      kind: "show",
      speciesId: "bognewt",
      creatureId: creature,
    });
    expect(otherPlayer.outcome).toBe("condition_not_met");
  });

  it("caps paid claims at five per player per UTC day", async () => {
    for (let i = 0; i < 5; i++) {
      const bucket = `wilds:swamp:000${i}`;
      const res = await claim(db, USER_A, {
        bucket,
        kind: "show",
        speciesId: "bognewt",
        creatureId: creature,
      });
      expect(res.outcome).toBe("claimed");
    }
    const sixth = await claim(db, USER_A, {
      bucket: "wilds:swamp:0005",
      kind: "show",
      speciesId: "bognewt",
      creatureId: creature,
    });
    expect(sixth.outcome).toBe("daily_limit");
    const nextDay = await claim(db, USER_A, {
      day: NEXT_DAY,
      bucket: "wilds:swamp:0005",
      kind: "show",
      speciesId: "bognewt",
      creatureId: creature,
      now: "2027-01-05T09:00:00.000Z",
    });
    expect(nextDay.outcome).toBe("claimed");
  });

  it("spends delivery materials and never goes negative", async () => {
    await db.query(
      `update public.profiles set materials = '{"peat": 1, "slate": 4}'::jsonb where id = $1`,
      [USER_A],
    );
    const short = await claim(db, USER_A, {
      bucket: BUCKET_A,
      kind: "delivery",
      material: "peat",
      materialCount: 2,
      bonusMaterial: "reed",
    });
    expect(short).toMatchObject({
      outcome: "materials_missing",
      material: "peat",
      have: 1,
      need: 2,
    });
    const held = await db.query<{ materials: Record<string, number> }>(
      "select materials from public.profiles where id = $1",
      [USER_A],
    );
    expect(held.rows[0]?.materials).toEqual({ peat: 1, slate: 4 });
    expect(
      (
        await db.query<{ n: number }>(
          "select count(*)::int as n from public.village_claims where player_id = $1",
          [USER_A],
        )
      ).rows[0]?.n,
    ).toBe(0);

    const ok = await claim(db, USER_A, {
      bucket: BUCKET_A,
      kind: "delivery",
      material: "peat",
      materialCount: 2,
      bonusMaterial: "reed",
      now: "2027-01-04T12:05:00.000Z",
    });
    // Still short; now add the missing material and claim.
    expect(ok.outcome).toBe("materials_missing");
    await db.query(
      `update public.profiles set materials = '{"peat": 2, "slate": 4}'::jsonb where id = $1`,
      [USER_A],
    );
    const paid = await claim(db, USER_A, {
      bucket: BUCKET_A,
      kind: "delivery",
      material: "peat",
      materialCount: 2,
      bonusMaterial: "reed",
    });
    expect(paid.outcome).toBe("claimed");
    const after = await db.query<{ materials: Record<string, number> }>(
      "select materials from public.profiles where id = $1",
      [USER_A],
    );
    expect(after.rows[0]?.materials.peat).toBe(0);
    expect(after.rows[0]?.materials.reed).toBe(1);
  });

  it("verifies a catch request against a caught patron row at this bucket today", async () => {
    const missing = await claim(db, USER_A, {
      bucket: BUCKET_B,
      kind: "catch",
      speciesId: "bognewt",
    });
    expect(missing.outcome).toBe("condition_not_met");
    await db.query(
      `insert into public.encounter_attempts (player_id, den_key, slot_start, species_id, rarity, caught, attempted_at)
       values ($1, $2, $3::timestamptz, 'bognewt', 'common', true, $3::timestamptz)`,
      [USER_A, BUCKET_B, NOW],
    );
    const met = await claim(db, USER_A, {
      bucket: BUCKET_B,
      kind: "catch",
      speciesId: "bognewt",
    });
    expect(met.outcome).toBe("claimed");
  });

  it("stores only the player, day and 16-bit bucket in a claim row", async () => {
    const columns = await db.query<{ column_name: string }>(
      `select column_name from information_schema.columns
        where table_schema = 'public' and table_name = 'village_claims'
        order by column_name`,
    );
    expect(columns.rows.map((row) => row.column_name)).toEqual([
      "bucket16",
      "claimed_at",
      "player_id",
      "utc_day",
    ]);
    await claim(db, USER_A, {
      kind: "show",
      speciesId: "bognewt",
      creatureId: creature,
    });
    const bad = await claim(db, USER_A, {
      bucket: "swamp.example.com",
      kind: "show",
      speciesId: "bognewt",
      creatureId: creature,
    });
    expect(bad.outcome).toBe("invalid");
  });

  it("caps donations at 50 Shells per player per day", async () => {
    await db.query("update public.profiles set shells = 100 where id = $1", [USER_A]);
    const first = await rpc<Record<string, unknown>>(
      db,
      "select public.village_donate($1::uuid, $2::date, $3, 40, $4::timestamptz) as r",
      [USER_A, DAY, BUCKET_A, NOW],
    );
    expect(first).toMatchObject({
      outcome: "donated",
      spent_shells: 40,
      donated_today: 40,
      remaining: 10,
      shells: 60,
    });
    const trimmed = await rpc<Record<string, unknown>>(
      db,
      "select public.village_donate($1::uuid, $2::date, $3, 20, $4::timestamptz) as r",
      [USER_A, DAY, BUCKET_A, NOW],
    );
    expect(trimmed).toMatchObject({ outcome: "donated", spent_shells: 10, remaining: 0 });
    const capped = await rpc<Record<string, unknown>>(
      db,
      "select public.village_donate($1::uuid, $2::date, $3, 5, $4::timestamptz) as r",
      [USER_A, DAY, BUCKET_B, NOW],
    );
    expect(capped.outcome).toBe("daily_cap");
    await db.query("update public.profiles set shells = 2 where id = $1", [USER_A]);
    const short = await rpc<Record<string, unknown>>(
      db,
      "select public.village_donate($1::uuid, $2::date, $3, 5, $4::timestamptz) as r",
      [USER_A, NEXT_DAY, BUCKET_A, "2027-01-05T10:00:00.000Z"],
    );
    expect(short.outcome).toBe("insufficient_shells");
    const still = await db.query<{ shells: number }>(
      "select shells from public.profiles where id = $1",
      [USER_A],
    );
    expect(still.rows[0]?.shells).toBe(2);
  });

  it("credits the chartered village's pending prosperity when C7's table exists", async () => {
    // C9 runs on its own first (no villages table): a donation still succeeds.
    // Main now carries 0127, so drop C7's table to stage the standalone case.
    await db.exec("drop table if exists public.villages");
    await db.query("update public.profiles set shells = 100 where id = $1", [USER_A]);
    const standalone = await rpc<Record<string, unknown>>(
      db,
      "select public.village_donate($1::uuid, $2::date, $3, 10, $4::timestamptz, $5) as r",
      [USER_A, DAY, BUCKET_A, NOW, "github.com"],
    );
    expect(standalone).toMatchObject({ outcome: "donated", pending_credited: false });

    // With C7's villages table (migration 0127) present, the donation lands in pending_d.
    await db.exec(`create table public.villages (
      key text primary key check (char_length(key) between 1 and 200 and key !~ '^wilds:'),
      prosperity smallint not null default 0 check (prosperity between 0 and 1000),
      fort smallint not null default 0 check (fort between 0 and 5),
      stage smallint not null default 0 check (stage between 0 and 3),
      pending_d int not null default 0 check (pending_d >= 0),
      updated_hour int not null,
      changed_hour int not null default 0
    )`);
    const first = await rpc<Record<string, unknown>>(
      db,
      "select public.village_donate($1::uuid, $2::date, $3, 20, $4::timestamptz, $5) as r",
      [USER_A, NEXT_DAY, BUCKET_A, "2027-01-05T10:00:00.000Z", "github.com"],
    );
    expect(first).toMatchObject({ outcome: "donated", pending_credited: true });
    const second = await rpc<Record<string, unknown>>(
      db,
      "select public.village_donate($1::uuid, $2::date, $3, 25, $4::timestamptz, $5) as r",
      [USER_A, NEXT_DAY, BUCKET_B, "2027-01-05T11:00:00.000Z", "github.com"],
    );
    expect(second).toMatchObject({ outcome: "donated", pending_credited: true });
    const row = await db.query<{ pending_d: number; updated_hour: number }>(
      "select pending_d, updated_hour from public.villages where key = $1",
      ["github.com"],
    );
    expect(row.rows[0]?.pending_d).toBe(45);
    expect(row.rows[0]?.updated_hour).toBeGreaterThan(0);

    // A wild key is never accepted as a chartered village; null skips the row.
    const wild = await rpc<Record<string, unknown>>(
      db,
      "select public.village_donate($1::uuid, $2::date, $3, 5, $4::timestamptz, $5) as r",
      [USER_A, NEXT_DAY, BUCKET_A, "2027-01-05T12:00:00.000Z", "wilds:swamp:0a1b"],
    );
    expect(wild.outcome).toBe("invalid");
    const noVillage = await rpc<Record<string, unknown>>(
      db,
      "select public.village_donate($1::uuid, $2::date, $3, 5, $4::timestamptz, null) as r",
      [USER_A, NEXT_DAY, BUCKET_A, "2027-01-05T12:00:00.000Z"],
    );
    expect(noVillage).toMatchObject({ outcome: "donated", pending_credited: false });
    const rows = await db.query<{ n: number }>("select count(*)::int as n from public.villages");
    expect(rows.rows[0]?.n).toBe(1);
  });

  it("prunes claim and donation rows older than the cutoff", async () => {
    await db.query("update public.profiles set shells = 100 where id = $1", [USER_A]);
    await claim(db, USER_A, {
      day: "2027-01-02",
      kind: "show",
      speciesId: "bognewt",
      creatureId: creature,
      now: "2027-01-02T08:00:00.000Z",
    });
    await claim(db, USER_A, {
      bucket: BUCKET_B,
      kind: "show",
      speciesId: "bognewt",
      creatureId: creature,
      now: "2027-01-04T08:00:00.000Z",
    });
    await rpc(
      db,
      "select public.village_donate($1::uuid, $2::date, $3, 10, $4::timestamptz) as r",
      [USER_A, "2027-01-02", BUCKET_A, "2027-01-02T08:00:00.000Z"],
    );
    const deleted = await rpc<number>(db, "select public.village_cleanup($1::timestamptz) as r", [
      "2027-01-03T00:00:00.000Z",
    ]);
    expect(Number(deleted)).toBe(2);
    const claims = await db.query<{ n: number }>(
      "select count(*)::int as n from public.village_claims where player_id = $1",
      [USER_A],
    );
    expect(claims.rows[0]?.n).toBe(1);
    const donations = await db.query<{ n: number }>(
      "select count(*)::int as n from public.village_donations where player_id = $1",
      [USER_A],
    );
    expect(donations.rows[0]?.n).toBe(0);
  });

  it("migrations 0132-0134 are idempotent: applying them again changes nothing", async () => {
    const dir = fileURLToPath(new URL("../migrations/", import.meta.url));
    for (const file of [
      "0132_village_claims.sql",
      "0133_village_donations.sql",
      "0134_village_cleanup.sql",
    ]) {
      await db.exec(await readFile(join(dir, file), "utf8"));
      await db.exec(await readFile(join(dir, file), "utf8"));
    }
    const res = await claim(db, USER_A, { speciesId: "bognewt", creatureId: creature });
    expect(res.outcome).toBe("claimed");
  });
});
