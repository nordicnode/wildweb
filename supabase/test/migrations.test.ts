import type { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createProfile, createTestDb, createUser, STATS } from "./helpers";

const USER_A = "11111111-1111-4111-8111-111111111111";
const USER_B = "22222222-2222-4222-8222-222222222222";
const USER_C = "33333333-3333-4333-8333-333333333333";

describe("migrations", () => {
  let db: PGlite;

  beforeEach(async () => {
    db = await createTestDb();
  });

  afterEach(async () => {
    await db.close();
  });

  it("applies cleanly to an empty database and creates the M1 tables", async () => {
    const tables = await db.query<{ tablename: string }>(
      "select tablename from pg_tables where schemaname = 'public' order by tablename",
    );
    expect(tables.rows.map((r) => r.tablename)).toEqual([
      "activity_events",
      "battles",
      "biome_control",
      "blight_cell_points",
      "blight_cells",
      "blight_contributions",
      "blight_heart_contributions",
      "blight_heart_strikes",
      "blight_hearts",
      "bustle_domains",
      "bustle_publications",
      "bustle_region_days",
      "bustle_runs",
      "chronicle",
      "clan_members",
      "clan_reward_claims",
      "clan_warband_claims",
      "clan_warband_weeks",
      "clan_weeks",
      "clans",
      "creature_releases",
      "creatures",
      "den_fixtures",
      "den_guards",
      "den_yield_runs",
      "dens",
      "eggs",
      "encounter_attempts",
      "event_grants",
      "heartbeat",
      "landmark_names",
      "map_cells",
      "material_forages",
      "player_dex",
      "player_dex_tiers",
      "player_items",
      "player_titles",
      "profiles",
      "quest_activity",
      "quest_claims",
      "quest_rerolls",
      "quest_streaks",
      "quest_unlocks",
      "quest_weeks",
      "rate_limit_windows",
      "season_renown_days",
      "season_tribe_points",
      "seasons",
      "site_lures",
      "trades",
      "trainer_titles",
      "training_weights_refunds",
      "tribes",
      "village_claims",
      "village_donations",
      "villages",
      "wild_action_days",
      "world_boss_strikes",
      "world_bosses",
      "world_events",
      "world_pulses",
    ]);

    const hasDens = await db.query("select to_regclass('public.dens') as rel");
    expect(hasDens.rows[0]).toEqual({ rel: "dens" });
  });

  it("seeds three tribes matching the canonical shared TRIBES", async () => {
    const tribes = await db.query<{ id: string; name: string; colour: string }>(
      "select id, name, colour from public.tribes order by id",
    );
    expect(tribes.rows).toEqual([
      { id: "emberclaw", name: "Emberclaw", colour: "#e0552b" },
      { id: "mossborn", name: "Mossborn", colour: "#3fa35c" },
      { id: "tidewalkers", name: "Tidewalkers", colour: "#2f8fd8" },
    ]);
  });

  it("enables RLS on every table", async () => {
    const rows = await db.query<{ relname: string; relrowsecurity: boolean }>(
      `select relname, relrowsecurity
         from pg_class
        where relnamespace = 'public'::regnamespace
          and relkind = 'r'
        order by relname`,
    );
    expect(rows.rows).toHaveLength(61);
    for (const row of rows.rows) {
      expect(row.relrowsecurity, `${row.relname} must have RLS enabled`).toBe(true);
    }
  });

  it("defaults profile energy to 12 and rejects 13 and -1", async () => {
    await createProfile(db, USER_A);
    const initial = await db.query<{ energy: number }>(
      "select energy from public.profiles where id = $1",
      [USER_A],
    );
    expect(initial.rows[0]?.energy).toBe(12);

    await expect(
      db.query("update public.profiles set energy = 14 where id = $1", [USER_A]),
    ).rejects.toThrow(/check constraint|profiles_energy_check/i);
    await expect(
      db.query("update public.profiles set energy = -1 where id = $1", [USER_A]),
    ).rejects.toThrow(/check constraint|profiles_energy_check/i);

    await db.query("update public.profiles set energy = 0 where id = $1", [USER_A]);
    await db.query("update public.profiles set energy = 12 where id = $1", [USER_A]);
  });

  it("rejects changing tribe_id once it is set", async () => {
    await createProfile(db, USER_A);
    await db.query(
      "update public.profiles set tribe_id = 'emberclaw', tribe_picked_at = now() where id = $1",
      [USER_A],
    );

    await expect(
      db.query("update public.profiles set tribe_id = 'tidewalkers' where id = $1", [USER_A]),
    ).rejects.toThrow(/tribe_id cannot be changed once set/i);
    await expect(
      db.query("update public.profiles set tribe_id = null where id = $1", [USER_A]),
    ).rejects.toThrow(/tribe_id cannot be changed once set/i);

    const row = await db.query<{ tribe_id: string }>(
      "select tribe_id from public.profiles where id = $1",
      [USER_A],
    );
    expect(row.rows[0]?.tribe_id).toBe("emberclaw");

    // Updating unrelated fields on a profile with a tribe stays allowed.
    await db.query("update public.profiles set display_name = 'Renamed' where id = $1", [USER_A]);
  });

  it("allows picking a tribe only once from null", async () => {
    await createProfile(db, USER_A);
    await db.query("update public.profiles set tribe_id = 'mossborn' where id = $1", [USER_A]);
    await expect(
      db.query("update public.profiles set tribe_id = 'emberclaw' where id = $1", [USER_A]),
    ).rejects.toThrow();
  });

  it("enforces one starter creature per player through profiles.hatched_at", async () => {
    await createProfile(db, USER_A);

    await db.query(
      "insert into public.creatures (owner_id, species_id, stats, is_starter) values ($1, 'sporeling', $2, true)",
      [USER_A, STATS],
    );

    const profile = await db.query<{ hatched_at: string | null }>(
      "select hatched_at from public.profiles where id = $1",
      [USER_A],
    );
    expect(profile.rows[0]?.hatched_at).not.toBeNull();

    await expect(
      db.query(
        "insert into public.creatures (owner_id, species_id, stats, is_starter) values ($1, 'sporeling', $2, true)",
        [USER_A, STATS],
      ),
    ).rejects.toThrow(/already hatched/i);

    const creatures = await db.query<{ count: number }>(
      "select count(*)::int as count from public.creatures where owner_id = $1",
      [USER_A],
    );
    expect(creatures.rows[0]?.count).toBe(1);

    // Another player can still hatch their own starter.
    await createProfile(db, USER_B);
    await db.query(
      "insert into public.creatures (owner_id, species_id, stats, is_starter) values ($1, 'sporeling', $2, true)",
      [USER_B, STATS],
    );
  });

  it("rejects clearing hatched_at once set", async () => {
    await createProfile(db, USER_A);
    await db.query(
      "insert into public.creatures (owner_id, species_id, stats, is_starter) values ($1, 'sporeling', $2, true)",
      [USER_A, STATS],
    );
    await expect(
      db.query("update public.profiles set hatched_at = null where id = $1", [USER_A]),
    ).rejects.toThrow(/hatched_at cannot be changed once set/i);
  });

  it("rejects invalid creature status and malformed stats", async () => {
    await createProfile(db, USER_A);
    await expect(
      db.query(
        "insert into public.creatures (owner_id, species_id, stats, status) values ($1, 'sporeling', $2, 'flying')",
        [USER_A, STATS],
      ),
    ).rejects.toThrow(/check constraint/i);

    await createProfile(db, USER_B);
    await expect(
      db.query(
        "insert into public.creatures (owner_id, species_id, stats) values ($1, 'sporeling', $2)",
        [USER_B, JSON.stringify({ vigor: 3 })],
      ),
    ).rejects.toThrow(/check constraint/i);
  });

  it("denies authenticated the ability to insert, update or delete profiles and creatures", async () => {
    await createProfile(db, USER_A);
    await db.query(
      "insert into public.creatures (owner_id, species_id, stats) values ($1, 'sporeling', $2)",
      [USER_A, STATS],
    );
    await createUser(db, USER_C);

    const attempts = [
      `insert into public.profiles (id, display_name) values ('${USER_C}', 'Intruder')`,
      `update public.profiles set display_name = 'Hacked' where id = '${USER_A}'`,
      `delete from public.profiles where id = '${USER_A}'`,
      `insert into public.creatures (owner_id, species_id, stats) values ('${USER_C}', 'sporeling', '${STATS}')`,
      `update public.creatures set status = 'posted' where owner_id = '${USER_A}'`,
      `delete from public.creatures where owner_id = '${USER_A}'`,
    ];

    await db.exec("set role authenticated");
    try {
      for (const statement of attempts) {
        await expect(db.exec(statement), statement).rejects.toThrow(/permission denied/i);
      }
    } finally {
      await db.exec("reset role");
    }

    // The rows are unchanged.
    const profiles = await db.query<{ count: number }>(
      "select count(*)::int as count from public.profiles where id = $1",
      [USER_A],
    );
    expect(profiles.rows[0]?.count).toBe(1);
    const creatures = await db.query<{ count: number }>(
      "select count(*)::int as count from public.creatures where owner_id = $1",
      [USER_A],
    );
    expect(creatures.rows[0]?.count).toBe(1);
  });

  it("denies anon any read or write on profiles and creatures", async () => {
    await createProfile(db, USER_A);
    await db.query(
      "insert into public.creatures (owner_id, species_id, stats) values ($1, 'sporeling', $2)",
      [USER_A, STATS],
    );

    await db.exec("set role anon");
    try {
      await expect(db.query("select * from public.profiles")).rejects.toThrow(/permission denied/i);
      await expect(db.query("select * from public.creatures")).rejects.toThrow(
        /permission denied/i,
      );
      await expect(
        db.query("update public.profiles set energy = 1 where id = $1", [USER_A]),
      ).rejects.toThrow(/permission denied/i);
    } finally {
      await db.exec("reset role");
    }
  });
});
