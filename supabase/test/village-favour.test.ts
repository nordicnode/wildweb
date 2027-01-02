import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { PGlite } from "@electric-sql/pglite";
import { BLIGHT } from "@wildweb/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { applyMigrationFile, createProfile, createTestDb } from "./helpers";

// Migration 0137 + 0138 (living villages C12, ADR-0546..0548): tribe favour at a
// village with a lazy weekly reset, credited by Scout (+1) and a Cell Cleanse
// (+2), capped at 20% of the season territory score, and closed to clients.

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
// Monday 2027-01-04 12:00 UTC.
const MON = Date.UTC(2027, 0, 4, 12);
const WEEK = 7 * 86_400_000;
const at = (ms: number) => new Date(ms).toISOString();

async function rpc<T>(db: PGlite, sql: string, params: unknown[]): Promise<T> {
  const res = await db.query<{ r: T }>(sql, params);
  return res.rows[0]?.r as T;
}

async function seedDen(db: PGlite, domain: string, tribe: string | null = null): Promise<void> {
  await db.query(
    "insert into public.dens (domain, biome, owner_tribe, strength, updated_at) values ($1, 'swamp', $2, 0, $3::timestamptz) on conflict (domain) do nothing",
    [domain, tribe, at(MON)],
  );
}

async function credit(
  db: PGlite,
  den: string,
  tribe: string,
  points: number,
  now = MON,
): Promise<{ week: number; leader: string | null; leaderPoints: number; total: number } | null> {
  return rpc(db, "select public.village_favour_credit($1, $2, $3, $4::timestamptz) as r", [
    den,
    tribe,
    points,
    at(now),
  ]);
}

async function favour(
  db: PGlite,
  den: string,
  now = MON,
): Promise<{ week: number; leader: string | null; leaderPoints: number; total: number }> {
  return rpc(db, "select public.village_favour_state($1, $2::timestamptz) as r", [den, at(now)]);
}

describe("0137 village favour", () => {
  let db: PGlite;

  beforeEach(async () => {
    db = await createTestDb();
    await createProfile(db, A, "Ada");
    await createProfile(db, B, "Bo");
    await db.query("update public.profiles set tribe_id = 'mossborn' where id = $1", [A]);
    await db.query("update public.profiles set tribe_id = 'emberclaw' where id = $1", [B]);
  });

  afterEach(async () => {
    await db.close();
  });

  it("nets the week index, the tribe slot and the lazy reset helpers", async () => {
    const week = await db.query<{ w: number; s: number | null; s2: number | null }>(
      "select public.village_favour_week($1::timestamptz)::int as w, public.tribe_favour_slot('mossborn')::int as s, public.tribe_favour_slot('nobody')::int as s2",
      [at(MON)],
    );
    // Monday 2027-01-04 is the Monday of the week after 2026-12-28 (week 2976).
    expect(week.rows[0]?.w).toBe(Math.floor((Date.UTC(2027, 0, 4) / 86_400_000 - 4) / 7));
    expect(week.rows[0]?.s).toBe(1);
    expect(week.rows[0]?.s2).toBeNull();
    expect(
      await rpc<number[]>(
        db,
        "select public.village_favour_current(5::smallint, array[1,2,3]::smallint[], 5::smallint) as r",
        [],
      ),
    ).toEqual([1, 2, 3]);
    expect(
      await rpc<number[]>(
        db,
        "select public.village_favour_current(4::smallint, array[1,2,3]::smallint[], 5::smallint) as r",
        [],
      ),
    ).toEqual([0, 0, 0]);
    const json = await rpc<Record<string, unknown>>(
      db,
      "select public.village_favour_json(5::smallint, array[9, 0, 3]::smallint[], 5::smallint) as r",
      [],
    );
    expect(json).toEqual({ week: 5, leader: null, leaderPoints: 0, total: 12 });
    const led = await rpc<Record<string, unknown>>(
      db,
      "select public.village_favour_json(5::smallint, array[4, 12, 0]::smallint[], 5::smallint) as r",
      [],
    );
    expect(led).toEqual({ week: 5, leader: "emberclaw", leaderPoints: 12, total: 16 });
  });

  it("is the favoured tribe at 10 points, never on a tie, and resets lazily across a week", async () => {
    await seedDen(db, "youtube.com");
    expect(await credit(db, "youtube.com", "mossborn", 9)).toEqual({
      week: expect.any(Number),
      leader: null,
      leaderPoints: 0,
      total: 9,
    });
    expect(await credit(db, "youtube.com", "mossborn", 1)).toMatchObject({
      leader: "mossborn",
      leaderPoints: 10,
      total: 10,
    });
    // A tie at the top is nobody, even above the threshold.
    expect(await credit(db, "youtube.com", "emberclaw", 10)).toMatchObject({
      leader: null,
      leaderPoints: 0,
      total: 20,
    });
    // All three level at 10: still nobody. One more point breaks the tie.
    expect(await credit(db, "youtube.com", "tidewalkers", 10)).toMatchObject({
      leader: null,
      leaderPoints: 0,
      total: 30,
    });
    expect(await credit(db, "youtube.com", "mossborn", 1)).toMatchObject({
      leader: "mossborn",
      leaderPoints: 11,
      total: 31,
    });

    // Reading the next week answers zeros and writes nothing: the stored week stays.
    const nextWeek = MON + WEEK;
    expect(await favour(db, "youtube.com", nextWeek)).toEqual({
      week: expect.any(Number),
      leader: null,
      leaderPoints: 0,
      total: 0,
    });
    const stored = await db.query<{ favour_week: number }>(
      "select favour_week::int as favour_week from public.dens where domain = 'youtube.com'",
    );
    expect(stored.rows[0]?.favour_week).toBe(Math.floor((MON / 86_400_000 - 4) / 7));

    // The first credit of the new week starts from zero, not from last week's 11.
    expect(await credit(db, "youtube.com", "tidewalkers", 2, nextWeek)).toMatchObject({
      leader: null,
      leaderPoints: 0,
      total: 2,
    });
  });

  it("refuses bad input and an unknown den without touching favour", async () => {
    await seedDen(db, "youtube.com");
    expect(await credit(db, "youtube.com", "mossborn", 0)).toBeNull();
    expect(await credit(db, "youtube.com", "mossborn", 11)).toBeNull();
    expect(await credit(db, "youtube.com", "nobody", 3)).toBeNull();
    expect(await credit(db, "unknown.example", "mossborn", 3)).toBeNull();
    expect(await favour(db, "youtube.com")).toMatchObject({ total: 0, leader: null });
    expect(await favour(db, "unknown.example")).toMatchObject({ total: 0, leader: null });
  });

  it("credits Scout +1 once per scout and nothing on a refused scout", async () => {
    const first = await rpc<{ outcome: string; den: { favour: Record<string, unknown> } }>(
      db,
      "select public.scout_den($1, 'youtube.com', 'jungle', 1, $2::timestamptz, null) as r",
      [A, at(MON)],
    );
    expect(first.outcome).toBe("scouted");
    expect(first.den.favour).toMatchObject({ leader: null, total: 1 });

    const second = await rpc<{ den: { favour: Record<string, unknown> } }>(
      db,
      "select public.scout_den($1, 'youtube.com', 'jungle', 1, $2::timestamptz, null) as r",
      [A, at(MON + 60_000)],
    );
    expect(second.den.favour).toMatchObject({ total: 2 });

    // Out of energy: the scout is refused and adds no favour.
    await db.query("update public.profiles set energy = 0, energy_updated_at = $2 where id = $1", [
      A,
      at(MON),
    ]);
    const refused = await rpc<{ outcome: string }>(
      db,
      "select public.scout_den($1, 'youtube.com', 'jungle', 1, $2::timestamptz, null) as r",
      [A, at(MON + 120_000)],
    );
    expect(refused.outcome).toBe("insufficient_energy");
    expect((await favour(db, "youtube.com", MON + 120_000)).total).toBe(2);
  });

  it("credits Cleanse +2 per completed Cell Cleanse and nothing on a refusal", async () => {
    await seedDen(db, "youtube.com");
    await db.query("update public.profiles set energy = 12, energy_updated_at = $2 where id = $1", [
      A,
      at(MON),
    ]);
    const cellRow = await db.query<{ cell: number }>(
      "select cell from public.blight_cells where biome = 0 order by cell limit 1",
    );
    const cell = cellRow.rows[0]?.cell as number;
    const cleanse = (now: number, den: string | null) =>
      rpc<{ outcome: string; den?: string }>(
        db,
        `select public.blight_cleanse($1::uuid, $2::int, null, $3::int, $4::timestamptz,
           $5::int, $6::int, $7::int, $8::int, $9::jsonb, $10) as r`,
        [
          A,
          cell,
          BLIGHT.cleanseCost,
          at(now),
          BLIGHT.cleanseIntervalMs,
          BLIGHT.dailyCleanseCap,
          BLIGHT.cellClearPoints,
          BLIGHT.heartDamage,
          JSON.stringify({ swamp: "bognewt" }),
          den,
        ],
      );

    expect((await cleanse(MON, "youtube.com")).outcome).toBe("cleansed");
    expect((await favour(db, "youtube.com", MON)).total).toBe(2);

    // Inside the 3 s interval: throttled, so no favour.
    expect((await cleanse(MON + 500, "youtube.com")).outcome).toBe("throttled");
    expect((await favour(db, "youtube.com", MON + 500)).total).toBe(2);

    // A cleanse with no den named (or from the other tribe) stays as it was.
    expect((await cleanse(MON + 5_000, null)).outcome).toBe("cleansed");
    expect((await favour(db, "youtube.com", MON + 5_000)).total).toBe(2);
  });

  it("counts a tribe's favoured villages and caps favour at 20% of the score", async () => {
    // One held den gives mossborn a real territory score.
    await db.query(
      "insert into public.dens (domain, biome, owner_tribe, strength, updated_at) values ('held.example', 'swamp', 'mossborn', 0, $1::timestamptz)",
      [at(MON)],
    );
    const creature = await db.query<{ id: string }>(
      "insert into public.creatures (owner_id, species_id, stats, status, is_starter) values ($1, 'bognewt', $2::jsonb, 'posted', false) returning id",
      [A, JSON.stringify({ vigor: 4, bite: 2, guard: 10, wits: 2 })],
    );
    await db.query(
      "insert into public.den_guards (den_domain, creature_id, player_id, posted_at) values ('held.example', $1, $2, $3::timestamptz)",
      [creature.rows[0]?.id, A, at(MON)],
    );
    const base = await rpc<string>(
      db,
      "select coalesce(sum(s.strength), 0)::text as r from public.tribe_biome_strength($1::timestamptz) s where s.tribe = 'mossborn'",
      [at(MON)],
    );
    const baseNum = Number(base);
    expect(baseNum).toBeGreaterThan(0);

    // 100 favoured villages would add 25 points, but the cap is 20% of the base.
    await db.query(
      `insert into public.dens (domain, biome, favour_week, favour)
       select 'fav-' || i || '.example', 'swamp',
              public.village_favour_week($1::timestamptz), array[10, 0, 0]::smallint[]
         from generate_series(1, 100) i`,
      [at(MON)],
    );
    const counted = await rpc<Array<{ tribe: string; villages: number }>>(
      db,
      "select coalesce(jsonb_agg(jsonb_build_object('tribe', tribe, 'villages', villages)), '[]'::jsonb) as r from public.tribe_favoured_villages($1::timestamptz)",
      [at(MON)],
    );
    expect(counted).toEqual([{ tribe: "mossborn", villages: 100 }]);

    const capped = Number(
      await rpc<string>(
        db,
        "select public.tribe_favour_bonus('mossborn', $1::numeric, $2::timestamptz)::text as r",
        [baseNum, at(MON)],
      ),
    );
    expect(capped).toBeCloseTo(Number((baseNum * 0.2).toFixed(6)), 4);

    // Under the cap, each favoured village is worth 0.25.
    await db.query("delete from public.dens where domain like 'fav-%'");
    for (let i = 1; i <= 2; i++) {
      await db.query(
        "insert into public.dens (domain, biome, favour_week, favour) values ($1, 'swamp', public.village_favour_week($2::timestamptz), array[10, 0, 0]::smallint[])",
        [`small-${i}.example`, at(MON)],
      );
    }
    const bonus = Number(
      await rpc<string>(
        db,
        "select public.tribe_favour_bonus('mossborn', $1::numeric, $2::timestamptz)::text as r",
        [baseNum, at(MON)],
      ),
    );
    expect(bonus).toBeCloseTo(0.5, 5);

    // The season state reports base + bonus for the tribe.
    const scores = await rpc<Array<{ tribe: string; base: string; favour: string; score: string }>>(
      db,
      "select coalesce(jsonb_agg(jsonb_build_object('tribe', tribe, 'base', base, 'favour', favour, 'score', score)), '[]'::jsonb) as r from public.tribe_season_scores($1::timestamptz)",
      [at(MON)],
    );
    const moss = scores.find((entry) => entry.tribe === "mossborn");
    expect(Number(moss?.base)).toBeCloseTo(baseNum, 3);
    expect(Number(moss?.favour)).toBeCloseTo(0.5, 5);
    expect(Number(moss?.score)).toBeCloseTo(baseNum + 0.5, 3);

    // Since 0156 (ADR-0587) season_state ranks by banked season points, and
    // favour reaches the standings through the hourly share: mossborn holds
    // the only den, so one banked hour is a 100% share worth 100 points.
    await db.query(
      "insert into public.seasons (number, starts_at, ends_at) values (1, $1::timestamptz, $2::timestamptz)",
      [at(MON - 12 * 3_600_000), at(MON + 27 * 86_400_000)],
    );
    await db.query("select public.season_points_tick($1::timestamptz)", [at(MON)]);
    const season = await rpc<{ tribes: Array<{ tribe: string; score: number }> }>(
      db,
      "select public.season_state($1::timestamptz) as r",
      [at(MON)],
    );
    const standing = season.tribes.find((entry) => entry.tribe === "mossborn");
    expect(standing?.score).toBe(100);
    expect(season.tribes[0]?.tribe).toBe("mossborn");

    // A tribe holding nothing gains nothing from favour.
    expect(
      Number(
        await rpc<string>(
          db,
          "select public.tribe_favour_bonus('tidewalkers', 0, $1::timestamptz)::text as r",
          [at(MON)],
        ),
      ),
    ).toBe(0);
  });

  it("denies clients any read or credit of favour", async () => {
    await seedDen(db, "youtube.com");
    const denied = async (sql: string) => {
      await expect(
        db.exec(
          `begin; set local role ${
            sql.startsWith("select favour") ? "authenticated" : "anon"
          }; ${sql}; rollback;`,
        ),
      ).rejects.toThrow(/permission denied/i);
      await db.exec("rollback").catch(() => {});
    };
    await denied("select favour from public.dens");
    await denied("select public.village_favour_state('youtube.com', now())");
    await denied("select public.village_favour_credit('youtube.com', 'mossborn', 5, now())");
    // A user's own session cannot see another player's credit either: the only
    // way in is the service-role RPCs, and they never store a player id.
    const cols = await db.query<{ column_name: string }>(
      "select column_name from information_schema.columns where table_name = 'dens' and column_name like 'favour%' order by column_name",
    );
    expect(cols.rows.map((row) => row.column_name)).toEqual(["favour", "favour_week"]);
  });

  it("caps one tribe at 1000 points a week at one village", async () => {
    await seedDen(db, "youtube.com");
    await db.query(
      "update public.dens set favour_week = public.village_favour_week($1::timestamptz), favour = array[995, 0, 0]::smallint[] where domain = 'youtube.com'",
      [at(MON)],
    );
    expect(await credit(db, "youtube.com", "mossborn", 10)).toMatchObject({
      leader: "mossborn",
      leaderPoints: 1000,
      total: 1000,
    });
    expect(await credit(db, "youtube.com", "mossborn", 10)).toMatchObject({ total: 1000 });
    // Another tribe is capped separately, not by the village total.
    expect(await credit(db, "youtube.com", "emberclaw", 3)).toMatchObject({ total: 1003 });
  });

  it("re-running 0137 and 0138 changes nothing and never double-wraps a credit", async () => {
    await seedDen(db, "youtube.com");
    expect(await credit(db, "youtube.com", "mossborn", 10)).toMatchObject({ total: 10 });

    await applyMigrationFile(db, "0137_village_favour.sql");
    await applyMigrationFile(db, "0138_village_favour_tally.sql");

    // Stored favour survives the re-run, and a Scout still credits exactly +1
    // (an unguarded rename would wrap the wrapper and credit +2).
    expect(await favour(db, "youtube.com")).toMatchObject({
      leader: "mossborn",
      leaderPoints: 10,
      total: 10,
    });
    const scout = await rpc<{ outcome: string; den: { favour: Record<string, unknown> } }>(
      db,
      "select public.scout_den($1, 'youtube.com', 'jungle', 1, $2::timestamptz, null) as r",
      [A, at(MON)],
    );
    expect(scout.outcome).toBe("scouted");
    expect(scout.den.favour).toMatchObject({ total: 11 });
  });

  it("keeps the 0089 season rollover resets in the recreated season_apply_tick", async () => {
    // 0138 recreates season_apply_tick and applies after 0089 in the deploy
    // order, so its body must carry 0089's weekly-track resets (ADR-0361).
    await db.query(
      "insert into public.season_renown_days (player_id, day, renown) values ($1, date '2027-01-03', 5), ($1, date '2027-01-04', 7)",
      [A],
    );
    await db.query(
      `insert into public.biome_control (week_start, biome, tribe, score, share_bp)
       values (date '2026-12-28', 'swamp', 'mossborn', 10, 5000),
              (date '2027-01-04', 'swamp', 'emberclaw', 9, 5000)`,
    );
    const tick = await rpc<{ season: number; started: boolean }>(
      db,
      "select public.season_apply_tick($1::timestamptz) as r",
      [at(MON)],
    );
    expect(tick).toMatchObject({ season: 1, started: true });
    const days = await db.query<{ day: string }>(
      "select day::text as day from public.season_renown_days order by day",
    );
    expect(days.rows.map((row) => row.day)).toEqual(["2027-01-04"]);
    const control = await db.query<{ week_start: string }>(
      "select week_start::text as week_start from public.biome_control order by week_start",
    );
    expect(control.rows.map((row) => row.week_start)).toEqual(["2026-12-28"]);
  });

  it("adds no cron or scheduled sweep: the reset is lazy only", async () => {
    const migrationsDir = fileURLToPath(new URL("../migrations/", import.meta.url));
    for (const file of ["0137_village_favour.sql", "0138_village_favour_tally.sql"]) {
      const sql = await readFile(join(migrationsDir, file), "utf8");
      expect(sql).not.toMatch(/cron\.schedule|pg_cron|create extension/i);
    }
    // A row stored in a future week also reads as zero for this week: the
    // stored week must match exactly, so nothing needs to run at a boundary.
    await seedDen(db, "youtube.com");
    await credit(db, "youtube.com", "mossborn", 10, MON + WEEK);
    expect(await favour(db, "youtube.com", MON)).toMatchObject({ leader: null, total: 0 });
  });
});
