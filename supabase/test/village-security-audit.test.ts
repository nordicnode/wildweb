import type { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createProfile, createTestDb, STATS } from "./helpers";

// Security/privacy audit of the living-villages slices on main (board task
// #17): C7 prosperity (0127-0128), C9 requests/donations (0132-0134) and C12
// tribe favour (0137-0138). C8 (0126/0129/0130), C10 (0135) and C11 have no
// migration or route on main yet (docs/DEPLOY.md in-flight list), so this
// audit must be re-run over them when they land.
//
// Tests only: no production change. Confirmed findings are encoded with
// `it.fails` so the suite stays green on this PR and flips red the moment a
// fix lands (then drop the `.fails`). Every RPC below is service_role-only,
// so each finding is defence-in-depth behind the Worker, not a client exploit
// today; severities in the PR body say so.
//
// Findings filed from this file:
//   F1 village_donate/villages.key store an arbitrary non-`wilds:` string,
//      including a full URL (0133 validation, 0127 key check) — ADR-0043's
//      "no URL stored" rests entirely on the Worker passing a curated key.
//   F2 village_claim/village_donate never bind p_utc_day to p_now, so the
//      daily caps can be day-shifted by any caller that supplies both.
//   F3 village_claim mints an arbitrary p_bonus_material slug into
//      profiles.materials (no catalogue allowlist in the RPC).
//   F4 village_claim's reward floor is 10, below the documented 12-18 band.

const DAY = "2027-01-04";
const NOW = "2027-01-04T12:00:00.000Z";
const USER = "11111111-1111-4111-8111-111111111111";
const BUCKET = "wilds:bazaar:0a1b";

// Every function the C7/C9/C12 migrations create or recreate, with whether it
// runs as its owner. The wrappers scout_den/blight_cleanse and the recreated
// world_tick/season_* are in scope: a recreation that dropped a revoke or a
// search_path would reopen a pre-existing RPC.
const AUDIT_FUNCTIONS: ReadonlyArray<readonly [string, boolean]> = [
  ["blight_cleanse", true],
  ["blight_cleanse_core", true],
  ["scout_den", true],
  ["scout_den_core", true],
  ["season_apply_tick", true],
  ["season_state", true],
  ["tribe_favour_bonus", true],
  ["tribe_favour_slot", false],
  ["tribe_favoured_villages", true],
  ["tribe_season_scores", true],
  ["village_actor_counts", true],
  ["village_claim", true],
  ["village_cleanup", true],
  ["village_donate", true],
  ["village_favour_credit", true],
  ["village_favour_current", false],
  ["village_favour_json", false],
  ["village_favour_state", true],
  ["village_favour_week", false],
  ["village_prosperity_next", false],
  ["village_stage_next", false],
  ["village_tick", true],
  ["world_tick", true],
];

const AUDIT_TABLES = ["villages", "village_claims", "village_donations"] as const;

async function rpc<T>(db: PGlite, sql: string, params: unknown[] = []): Promise<T> {
  const res = await db.query<{ r: T }>(sql, params);
  return res.rows[0]?.r as T;
}

function claim(
  db: PGlite,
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
       p_user_id => $1::uuid, p_utc_day => $2::date, p_bucket16 => $3,
       p_kind => $4, p_shells => $5::int, p_material => $6,
       p_material_count => $7::int, p_bonus_material => $8,
       p_species_id => $9, p_creature_id => $10::uuid,
       p_now => $11::timestamptz) as r`,
    [
      USER,
      options.day ?? DAY,
      options.bucket ?? BUCKET,
      options.kind ?? "delivery",
      options.shells ?? 15,
      options.material ?? "oak",
      options.materialCount ?? 1,
      options.bonusMaterial ?? null,
      options.speciesId ?? null,
      options.creatureId ?? null,
      options.now ?? NOW,
    ],
  );
}

function donate(
  db: PGlite,
  options: { day?: string; shells?: number; now?: string; villageKey?: string | null } = {},
) {
  return rpc<Record<string, unknown>>(
    db,
    `select public.village_donate(
       p_user_id => $1::uuid, p_utc_day => $2::date, p_bucket16 => $3,
       p_shells => $4::int, p_now => $5::timestamptz,
       p_village_key => $6) as r`,
    [
      USER,
      options.day ?? DAY,
      BUCKET,
      options.shells ?? 10,
      options.now ?? NOW,
      options.villageKey ?? null,
    ],
  );
}

describe("village security audit C7/C9/C12 (task #17)", () => {
  let db: PGlite;

  beforeEach(async () => {
    db = await createTestDb();
    await createProfile(db, USER);
    await db.query(
      `update public.profiles set shells = 1000, materials = '{"oak": 5}'::jsonb where id = $1`,
      [USER],
    );
  });

  afterEach(async () => {
    await db.close();
  });

  it("keeps RLS on with no policy and no client privilege on the village tables", async () => {
    const tables = await db.query<{
      relname: string;
      relrowsecurity: boolean;
      policies: number;
      client_privileges: number;
    }>(
      `select c.relname,
              c.relrowsecurity,
              (select count(*)::int from pg_policies p
                where p.schemaname = 'public' and p.tablename = c.relname) as policies,
              (select count(*)::int
                 from (values ('anon'), ('authenticated')) as r(role_name)
                 cross join (values ('SELECT'), ('INSERT'), ('UPDATE'), ('DELETE'),
                                    ('TRUNCATE'), ('REFERENCES'), ('TRIGGER')) as p(privilege)
                where has_table_privilege(r.role_name, c.oid, p.privilege))
                as client_privileges
         from pg_class c
         join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'public' and c.relname = any($1)
        order by c.relname`,
      [[...AUDIT_TABLES]],
    );
    // No policy at all is the safe shape here: RLS on + zero policies denies
    // every non-owner even if a table grant is ever re-added by mistake.
    expect(tables.rows).toEqual(
      [...AUDIT_TABLES].sort().map((relname) => ({
        relname,
        relrowsecurity: true,
        policies: 0,
        client_privileges: 0,
      })),
    );
    const sequence = await db.query<{ open: boolean }>(
      `select has_sequence_privilege('anon', 'public.village_donations_id_seq', 'USAGE')
           or has_sequence_privilege('authenticated', 'public.village_donations_id_seq', 'USAGE')
           or has_sequence_privilege('anon', 'public.village_donations_id_seq', 'UPDATE')
           or has_sequence_privilege('authenticated', 'public.village_donations_id_seq', 'UPDATE')
         as open`,
    );
    expect(sequence.rows[0]?.open).toBe(false);
  });

  it("pins search_path on every SECURITY DEFINER function and closes the C7-C12 set to clients", async () => {
    // Global, not just villages: one unpinned definer anywhere reopens the
    // search_path shadowing hole for the whole schema.
    const unpinned = await db.query<{ f: string }>(
      `select p.oid::regprocedure::text as f
         from pg_proc p
         join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public'
          and p.prosecdef
          and (p.proconfig is null
               or not exists (select 1 from unnest(p.proconfig) c
                               where c like 'search_path=%'))
        order by 1`,
    );
    expect(unpinned.rows).toEqual([]);

    const fns = await db.query<{
      proname: string;
      prosecdef: boolean;
      proconfig: string[] | null;
      client_execute: boolean;
      service_execute: boolean;
    }>(
      `select p.proname, p.prosecdef, p.proconfig,
              has_function_privilege('anon', p.oid, 'EXECUTE')
                or has_function_privilege('authenticated', p.oid, 'EXECUTE')
                as client_execute,
              has_function_privilege('service_role', p.oid, 'EXECUTE')
                as service_execute
         from pg_proc p
         join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public' and p.proname = any($1)
        order by p.proname`,
      [AUDIT_FUNCTIONS.map(([name]) => name)],
    );
    expect(fns.rows.map((row) => [row.proname, row.prosecdef])).toEqual(
      [...AUDIT_FUNCTIONS].sort((a, b) => a[0].localeCompare(b[0])),
    );
    for (const row of fns.rows) {
      expect(row.proconfig, `${row.proname} search_path`).toContain("search_path=public");
      expect(row.client_execute, `${row.proname} client EXECUTE`).toBe(false);
      expect(row.service_execute, `${row.proname} service EXECUTE`).toBe(true);
    }
  });

  it("keeps CREATE on the public schema away from client roles (search_path=public precondition)", async () => {
    // Every definer above pins search_path=public (house style). That is only
    // safe while anon/authenticated/PUBLIC cannot create shadowing objects in
    // public. No migration pins this; it is a Supabase platform default, so
    // this asserts the test database mirror and the finding asks for the live
    // project to be verified (or a revoke added to a migration).
    const res = await db.query<{ anon: boolean; authenticated: boolean; pub: boolean }>(
      `select has_schema_privilege('anon', 'public', 'CREATE') as anon,
              has_schema_privilege('authenticated', 'public', 'CREATE') as authenticated,
              has_schema_privilege('public', 'public', 'CREATE') as pub`,
    );
    expect(res.rows[0]).toEqual({ anon: false, authenticated: false, pub: false });
  });

  it("stores no site identity in claim/donation rows: exact columns, bucket-only check", async () => {
    const cols = await db.query<{ table_name: string; column_name: string }>(
      `select table_name, column_name from information_schema.columns
        where table_schema = 'public' and table_name = any($1)
        order by table_name, ordinal_position`,
      [["village_claims", "village_donations"]],
    );
    expect(cols.rows).toEqual([
      { table_name: "village_claims", column_name: "player_id" },
      { table_name: "village_claims", column_name: "utc_day" },
      { table_name: "village_claims", column_name: "bucket16" },
      { table_name: "village_claims", column_name: "claimed_at" },
      { table_name: "village_donations", column_name: "id" },
      { table_name: "village_donations", column_name: "player_id" },
      { table_name: "village_donations", column_name: "utc_day" },
      { table_name: "village_donations", column_name: "bucket16" },
      { table_name: "village_donations", column_name: "shells" },
      { table_name: "village_donations", column_name: "donated_at" },
    ]);
    // A domain, a URL or a full peppered den key cannot be written as the
    // bucket, even by the service role: the check constraint is the backstop.
    for (const bad of [
      "example.com",
      "https://example.com/path",
      `wilds:bazaar:${"ab".repeat(32)}`,
      "wilds:bazaar:XYZ!",
    ]) {
      await expect(
        db.query(
          `insert into public.village_claims (player_id, utc_day, bucket16, claimed_at)
           values ($1, $2::date, $3, $4::timestamptz)`,
          [USER, DAY, bad, NOW],
        ),
      ).rejects.toThrow();
      await expect(
        db.query(
          `insert into public.village_donations (player_id, utc_day, bucket16, shells, donated_at)
           values ($1, $2::date, $3, 1, $4::timestamptz)`,
          [USER, DAY, bad, NOW],
        ),
      ).rejects.toThrow();
    }
    // The prosperity table refuses a hashed wild key outright.
    await expect(
      db.query(`insert into public.villages (key, updated_hour) values ('wilds:bazaar:abcd', 1)`),
    ).rejects.toThrow();
  });

  it("treats a hostile village key as data, not SQL (parameterised dynamic insert)", async () => {
    const hostile = "x'); drop table public.villages; --";
    const result = await donate(db, { villageKey: hostile });
    // 0150 (F1) refuses the non-curated key as data: invalid, nothing
    // stored, and public.villages still exists (the key was never SQL).
    expect(result.outcome).toBe("invalid");
    const rows = await db.query<{ key: string }>("select key from public.villages");
    expect(rows.rows).toEqual([]);
  });

  it("caps the claim reward and verifies show ownership against server state", async () => {
    const rich = await claim(db, { shells: 999_999 });
    expect(rich).toMatchObject({ outcome: "claimed", reward_shells: 18 });

    const creature = await db.query<{ id: string }>(
      "insert into public.creatures (owner_id, species_id, stats) values ($1, 'ibex', $2::jsonb) returning id",
      [USER, STATS],
    );
    const creatureId = creature.rows[0]?.id as string;
    // Right creature, wrong species: refused, nothing paid.
    const wrongSpecies = await claim(db, {
      bucket: "wilds:reef:2c3d",
      kind: "show",
      material: null,
      materialCount: null,
      speciesId: "otter",
      creatureId,
    });
    expect(wrongSpecies.outcome).toBe("condition_not_met");
    // A creature id that is not the player's at all: same refusal.
    const foreign = await claim(db, {
      bucket: "wilds:reef:2c3d",
      kind: "show",
      material: null,
      materialCount: null,
      speciesId: "ibex",
      creatureId: "99999999-9999-4999-8999-999999999999",
    });
    expect(foreign.outcome).toBe("condition_not_met");
  });

  it("answers favour as an aggregate only, never a per-tribe breakdown or the den key", async () => {
    await db.query(
      `insert into public.dens (domain, biome) values ('example.com', 'bazaar')
       on conflict (domain) do nothing`,
    );
    const state = await rpc<Record<string, unknown>>(
      db,
      "select public.village_favour_state('example.com', $1::timestamptz) as r",
      [NOW],
    );
    expect(Object.keys(state).sort()).toEqual(["leader", "leaderPoints", "total", "week"]);
    expect(JSON.stringify(state)).not.toContain("example");
    const unknown = await rpc<Record<string, unknown>>(
      db,
      "select public.village_favour_state('wilds:bazaar:abcd', $1::timestamptz) as r",
      [NOW],
    );
    expect(unknown).toMatchObject({ leader: null, leaderPoints: 0, total: 0 });
  });

  // --- Filed findings F1-F4: fixed by 0150 (ADR-0578, task #65). ---

  it("F1: refuses to store a URL or arbitrary string as a village key (ADR-0043)", async () => {
    const result = await donate(db, { villageKey: "https://example.com/some/path?x=1" });
    expect(result.outcome).toBe("invalid");
    const rows = await db.query("select key from public.villages");
    expect(rows.rows).toEqual([]);
  });

  it("F2: binds the daily-cap day to p_now in village_claim and village_donate", async () => {
    // A caller supplying a stale day gets a fresh cap window today.
    const claimed = await claim(db, { day: "2020-01-01" });
    expect(claimed.outcome).toBe("invalid");
    const donated = await donate(db, { day: "2019-06-01", shells: 50 });
    expect(donated.outcome).toBe("invalid");
  });

  it("F3: refuses a bonus material outside the catalogue", async () => {
    const result = await claim(db, { bonusMaterial: "not-a-real-material" });
    expect(result.outcome).toBe("invalid");
    const profile = await db.query<{ materials: Record<string, number> }>(
      "select materials from public.profiles where id = $1",
      [USER],
    );
    expect(profile.rows[0]?.materials).not.toHaveProperty("not-a-real-material");
  });

  it("F4: keeps the claim reward inside the documented 12-18 band", async () => {
    const result = await claim(db, { shells: 1 });
    expect(result.reward_shells as number).toBeGreaterThanOrEqual(12);
  });
});
