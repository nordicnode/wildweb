import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createProfile, createTestDb } from "./helpers";

// Backlog B-33 (ADR-0460): RPC parity suite. Every function the Worker may call
// (granted to service_role in a migration) has a direct PGlite test — a happy
// path and at least one refusal — and is closed to anon and authenticated.
// The static gate below keeps a new RPC from landing without a test.

const migrationsDir = fileURLToPath(new URL("../migrations/", import.meta.url));
const testsDir = fileURLToPath(new URL("./", import.meta.url));
const SELF = "rpc-parity.test.ts";

const USER_A = "11111111-1111-4111-8111-111111111111";
const USER_B = "22222222-2222-4222-8222-222222222222";
const GHOST = "99999999-9999-4999-8999-999999999999";
const DAY_MS = 24 * 60 * 60 * 1000;
const T0 = Date.UTC(2027, 0, 4, 0);
const at = (ms: number) => new Date(ms).toISOString();

/**
 * Functions granted to service_role that are internal steps of another RPC (or
 * pure helpers) rather than entry points the Worker calls directly. They are
 * covered through the RPC that owns them; the list is the coverage record.
 */
const INTERNAL_HELPERS = new Set([
  "abundance_tick",
  "blight_cleanse_core",
  "blight_count",
  "blight_dist_sq",
  "blight_grow",
  "blight_initial",
  "blight_mul32",
  "blight_neighbours",
  "blight_tick",
  "challenge_check",
  "challenge_existing",
  "clan_credit_for_heart",
  "clan_goal_share",
  "clan_goal_shells",
  "clan_rank_json",
  "clan_successor",
  "clan_tick",
  "clan_touch",
  "creature_orders_ok",
  "den_yield_tick",
  "grant_scroll_reward_any",
  "dens_map_bits_set",
  "eggs_strip_wild_key",
  "expire_den_guards",
  "map_den_clan",
  "map_den_flags",
  "map_hash32",
  "map_tribe_index",
  "quest_grant_energy",
  "quest_readings",
  "scout_den_core",
  "technique_id_list_ok",
  "tribe_biome_strength",
  "tribe_weekly_strength",
  "world_events_active_json",
  "world_pulse_json",
]);

/** RPCs whose only direct test lives in this file (not scanned as a corpus). */
const TESTED_HERE = new Set(["clan_for_player", "map_reconcile"]);

/** Every function granted to service_role by a migration, by name. */
async function serviceRoleFunctions(): Promise<string[]> {
  const files = (await readdir(migrationsDir)).filter((f) => f.endsWith(".sql")).sort();
  const names = new Set<string>();
  const pattern =
    /grant\s+execute\s+on\s+function\s+public\.([a-z0-9_]+)\s*\([^)]*\)\s+to\s+service_role/gi;
  for (const file of files) {
    const sql = await readFile(join(migrationsDir, file), "utf8");
    for (const match of sql.matchAll(pattern)) {
      const name = match[1];
      if (name !== undefined) {
        names.add(name);
      }
    }
  }
  return [...names].sort();
}

describe("RPC parity (B-33)", () => {
  let db: PGlite;

  beforeEach(async () => {
    db = await createTestDb();
  });

  afterEach(async () => {
    await db.close();
  });

  it("gives every service-role RPC a direct test in supabase/test", async () => {
    const tests = (await readdir(testsDir)).filter((f) => f.endsWith(".test.ts") && f !== SELF);
    const corpus = (
      await Promise.all(tests.map((file) => readFile(join(testsDir, file), "utf8")))
    ).join("\n");
    const rpcs = await serviceRoleFunctions();
    expect(rpcs.length).toBeGreaterThan(100);
    const untested = rpcs.filter(
      (name) =>
        !INTERNAL_HELPERS.has(name) &&
        !TESTED_HERE.has(name) &&
        !corpus.includes(`public.${name}(`),
    );
    expect(untested).toEqual([]);
  });

  it("closes every service-role RPC to anon and authenticated, and opens it to service_role", async () => {
    const rpcs = await serviceRoleFunctions();
    const rows = await db.query<{
      name: string;
      anon: boolean;
      authenticated: boolean;
      service_role: boolean;
    }>(
      `select p.proname as name,
              bool_or(has_function_privilege('anon', p.oid, 'execute')) as anon,
              bool_or(has_function_privilege('authenticated', p.oid, 'execute')) as authenticated,
              bool_or(has_function_privilege('service_role', p.oid, 'execute')) as service_role
         from pg_proc p
         join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public'
        group by p.proname`,
    );
    const byName = new Map(rows.rows.map((row) => [row.name, row]));
    const open = rpcs.filter((name) => {
      const row = byName.get(name);
      return row !== undefined && (row.anon || row.authenticated);
    });
    const missing = rpcs.filter((name) => byName.get(name)?.service_role !== true);
    expect({ open, missing }).toEqual({ open: [], missing: [] });
  });

  it("clan_for_player answers the caller's clan and refuses a player with none", async () => {
    await createProfile(db, USER_A, "Ada");
    await createProfile(db, USER_B, "Bo");
    await db.query(
      "update public.profiles set tribe_id = 'mossborn', tribe_picked_at = $2::timestamptz, created_at = $3::timestamptz where id = $1",
      [USER_A, at(T0 - 10 * DAY_MS), at(T0 - 30 * DAY_MS)],
    );
    const lonely = await db.query<{ r: Record<string, unknown> }>(
      "select public.clan_for_player($1::uuid, $2::timestamptz) as r",
      [GHOST, at(T0)],
    );
    expect(lonely.rows[0]?.r.clan).toBeNull();

    const created = await db.query<{ r: Record<string, unknown> }>(
      "select public.create_clan($1::uuid, $2, $3::timestamptz) as r",
      [USER_A, "Amber Wardens", at(T0)],
    );
    expect(created.rows[0]?.r.outcome).toBe("created");
    const createdClan = created.rows[0]?.r.clan as { id?: string } | undefined;
    const clanId = createdClan?.id ?? "";
    expect(clanId).not.toBe("");

    const joined = await db.query<{ r: Record<string, unknown> }>(
      "select public.clan_for_player($1::uuid, $2::timestamptz) as r",
      [USER_A, at(T0 + 60_000)],
    );
    const clan = joined.rows[0]?.r.clan as Record<string, unknown>;
    expect(clan.id).toBe(clanId);
    expect(clan.name).toBe("Amber Wardens");
    expect(clan.member_count).toBe(1);
    expect(typeof clan.goal).toBe("object");

    const stranger = await db.query<{ r: Record<string, unknown> }>(
      "select public.clan_for_player($1::uuid, $2::timestamptz) as r",
      [USER_B, at(T0 + 60_000)],
    );
    expect(stranger.rows[0]?.r.clan).toBeNull();
  });

  it("map_reconcile refreshes every cell in use and counts them", async () => {
    const none = await db.query<{ r: { cells: number } }>(
      "select public.map_reconcile($1::timestamptz) as r",
      [at(T0)],
    );
    expect(none.rows[0]?.r.cells).toBe(0);

    await createProfile(db, USER_A, "Ada");
    await db.query(
      `insert into public.dens (domain, biome, owner_tribe, strength, cell, held_since, updated_at)
       values ('curated.example', 'swamp', 'mossborn', 0, 42, $1::timestamptz, $1::timestamptz)`,
      [at(T0)],
    );
    const one = await db.query<{ r: { cells: number } }>(
      "select public.map_reconcile($1::timestamptz) as r",
      [at(T0 + 1000)],
    );
    expect(one.rows[0]?.r.cells).toBe(1);
    const map = await db.query<{ n: number }>(
      "select count(*)::int as n from public.map_cells where cell = 42",
    );
    expect(map.rows[0]?.n).toBe(1);

    await expect(
      db.exec("begin; set local role anon; select public.map_reconcile(now()); rollback;"),
    ).rejects.toThrow(/permission denied/i);
  });
});
