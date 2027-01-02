import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { applyMigrationFile, createProfile, createTestDb, STATS } from "./helpers";

// Task #68 (ADR-0585, migration 0151): deleting the auth user must remove
// every row keyed to that player, the clan must be left with a leader (or
// disbanded), and the export must hold everything of the caller's and
// nothing of anyone else's. Before 0151 a clan founder could not be deleted
// at all (clans.created_by had no ON DELETE), wild_action_days rows
// survived (no foreign key), and the export fanned out to 36 PostgREST
// reads that truncated at 1,000 rows and leaked defenders' battle input.
const FOUNDER = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const DEFENDER_CREATURE = "99999999-9999-4999-8999-999999999999";
const NOW = "2027-01-04T00:00:00Z";

/** Every table keyed to a player, and the column that keys it. The catalog
 * guard below fails if this drifts from the schema or the export list. */
const KEYED: Array<[string, string]> = [
  ["profiles", "id"],
  ["creatures", "owner_id"],
  ["eggs", "owner_id"],
  ["den_guards", "player_id"],
  ["encounter_attempts", "player_id"],
  ["player_dex", "player_id"],
  ["player_dex_tiers", "player_id"],
  ["battles", "attacker_id"],
  ["blight_contributions", "player_id"],
  ["blight_heart_contributions", "player_id"],
  ["blight_heart_strikes", "player_id"],
  ["quest_activity", "player_id"],
  ["quest_rerolls", "player_id"],
  ["quest_claims", "player_id"],
  ["quest_streaks", "player_id"],
  ["quest_unlocks", "player_id"],
  ["clans", "created_by"],
  ["clan_members", "player_id"],
  ["clan_reward_claims", "player_id"],
  ["clan_warband_claims", "player_id"],
  ["material_forages", "owner_id"],
  ["site_lures", "owner_id"],
  ["den_fixtures", "owner_id"],
  ["player_items", "user_id"],
  ["trades", "user_id"],
  ["activity_events", "player_id"],
  ["season_renown_days", "player_id"],
  ["player_titles", "player_id"],
  ["trainer_titles", "player_id"],
  ["creature_releases", "player_id"],
  ["event_grants", "user_id"],
  ["village_claims", "player_id"],
  ["village_donations", "player_id"],
  ["world_boss_strikes", "player_id"],
  ["wild_action_days", "player_id"],
  ["training_weights_refunds", "user_id"],
];

type Db = Awaited<ReturnType<typeof createTestDb>>;

async function makePlayer(db: Db, id: string, name: string): Promise<void> {
  await createProfile(db, id, name);
  await db.query(
    "update public.profiles set tribe_id = 'mossborn', tribe_picked_at = $2, created_at = '2026-12-01T00:00:00Z' where id = $1",
    [id, NOW],
  );
}

/** One row in every player-keyed table for FOUNDER (sole clan founder). */
async function seedEveryTable(db: Db): Promise<void> {
  const creature = await db.query<{ id: string }>(
    "insert into public.creatures (owner_id, species_id, stats) values ($1, 'bognewt', $2::jsonb) returning id",
    [FOUNDER, STATS],
  );
  const creatureId = creature.rows[0]?.id;
  await db.query(
    "insert into public.dens (domain, biome, owner_tribe, strength, updated_at, map_bits) values ('github.com', 'caverns', 'mossborn', 0, $1::timestamptz, 0)",
    [NOW],
  );
  await db.query(
    "insert into public.den_guards (den_domain, creature_id, player_id, posted_at) values ('github.com', $1, $2, $3::timestamptz)",
    [creatureId, FOUNDER, NOW],
  );
  await db.query(
    "insert into public.eggs (owner_id, species_id, domain, found_at, hatch_at) values ($1, 'bognewt', 'github.com', $2::timestamptz, $2::timestamptz)",
    [FOUNDER, NOW],
  );
  const clan = await db.query<{ r: { clan?: { id?: string } } }>(
    "select public.create_clan($1::uuid, 'Amber Wardens', $2::timestamptz) as r",
    [FOUNDER, NOW],
  );
  const clanId = clan.rows[0]?.r?.clan?.id;
  expect(clanId).toBeTruthy();
  // A battle whose stored input carries the defender's saved orders, held
  // item, stats and creature id — none of it may reach the export.
  const battleInput = JSON.stringify({
    sides: [
      { combatants: [{ creatureId, orders: [{ kind: "guard" }] }] },
      {
        combatants: [
          {
            creatureId: DEFENDER_CREATURE,
            heldItem: "ember-charm",
            orders: [{ kind: "focus", target: creatureId }],
            stats: { vigor: 9 },
          },
        ],
      },
    ],
  });
  await db.query(
    `insert into public.battles (attacker_id, attacker_tribe, defender_tribe, den_domain, winner, flipped, request_id, seed, input, knocked_out, created_at)
     values ($1, 'mossborn', 'emberclaw', 'github.com', 'attacker', true, 'req-battle-1', 'seed-1', $2::jsonb, array[$3::uuid], $4::timestamptz)`,
    [FOUNDER, battleInput, DEFENDER_CREATURE, NOW],
  );
  await db.query(
    "insert into public.encounter_attempts (player_id, den_key, slot_start, species_id, rarity, caught, attempted_at) values ($1, 'wilds:reef:abcd', $2::timestamptz, 'bognewt', 'common', true, $2::timestamptz)",
    [FOUNDER, NOW],
  );
  await db.query(
    "insert into public.player_dex (player_id, species_id, first_seen_at) values ($1, 'bognewt', $2::timestamptz)",
    [FOUNDER, NOW],
  );
  await db.query(
    "insert into public.player_dex_tiers (player_id, species_id) values ($1, 'bognewt')",
    [FOUNDER],
  );
  await db.query(
    "insert into public.blight_contributions (player_id, week, day_index, last_at) values ($1, 1, 1, $2::timestamptz)",
    [FOUNDER, NOW],
  );
  const heart = await db.query<{ id: number }>(
    "insert into public.blight_hearts (week, cell, biome, max_hp, hp, placed_at) values (1, (select min(cell) from public.blight_cells), 'reef', 100, 50, $1::timestamptz) returning id",
    [NOW],
  );
  const heartId = heart.rows[0]?.id;
  await db.query(
    "insert into public.blight_heart_contributions (heart_id, player_id, damage, strikes, clan_id) values ($1, $2, 10, 1, $3)",
    [heartId, FOUNDER, clanId],
  );
  const strikeInput = JSON.stringify({ sides: [{ combatants: [{ creatureId }] }] });
  await db.query(
    `insert into public.blight_heart_strikes (player_id, request_id, heart_id, week, damage, seed, input, result, created_at)
     values ($1, 'req-heart-1', $2, 1, 10, 'seed-2', $3::jsonb, '{"outcome":"struck"}'::jsonb, $4::timestamptz)`,
    [FOUNDER, heartId, strikeInput, NOW],
  );
  await db.query(
    "insert into public.world_bosses (week, biome, species_id, name, max_hp, hp, opens_at, closes_at, created_at) values (1, 'reef', 'bognewt', 'Titan', 1000, 500, $1::timestamptz, $1::timestamptz + interval '1 day', $1::timestamptz)",
    [NOW],
  );
  await db.query(
    "insert into public.world_boss_strikes (player_id, request_id, week, damage, seed, input, result, created_at) values ($1, 'req-boss-1', 1, 10, 'seed-3', $2::jsonb, '{\"outcome\":\"struck\"}'::jsonb, $3::timestamptz)",
    [FOUNDER, strikeInput, NOW],
  );
  await db.query(
    "insert into public.quest_activity (player_id, day, updated_at) values ($1, 1, $2::timestamptz)",
    [FOUNDER, NOW],
  );
  await db.query(
    "insert into public.quest_rerolls (player_id, day, slot, rerolled_at) values ($1, 1, 0, $2::timestamptz)",
    [FOUNDER, NOW],
  );
  await db.query(
    "insert into public.quest_claims (player_id, period_kind, period, slot, template_id, reward, claimed_at) values ($1, 'daily', 1, 0, 'win-battle', '{}'::jsonb, $2::timestamptz)",
    [FOUNDER, NOW],
  );
  await db.query("insert into public.quest_streaks (player_id) values ($1)", [FOUNDER]);
  await db.query(
    "insert into public.quest_unlocks (player_id, period_kind, period, systems, created_at) values ($1, 'daily', 1, 1, $2::timestamptz)",
    [FOUNDER, NOW],
  );
  await db.query(
    "insert into public.clan_reward_claims (clan_id, player_id, week, tier, claimed_at) values ($1, $2, 1, 1, $3::timestamptz)",
    [clanId, FOUNDER, NOW],
  );
  await db.query(
    "insert into public.clan_warband_claims (clan_id, warband, player_id, week, claimed_at) values ($1, 1, $2, 1, $3::timestamptz)",
    [clanId, FOUNDER, NOW],
  );
  await db.query(
    "insert into public.material_forages (owner_id, den_key, day, material, foraged_at) values ($1, 'wilds:reef:abcd', '2027-01-04', 'driftwood', $2::timestamptz)",
    [FOUNDER, NOW],
  );
  await db.query(
    "insert into public.site_lures (den_key, owner_id, biome, tiers, expires_at, created_at) values ('wilds:reef:abcd', $1, 'reef', '{}'::jsonb, $2::timestamptz, $2::timestamptz)",
    [FOUNDER, NOW],
  );
  await db.query(
    "insert into public.den_fixtures (den_domain, owner_id, tribe_id, kind, strength, placed_at, expires_at) values ('github.com', $1, 'mossborn', 'banner', 1, $2::timestamptz, $2::timestamptz)",
    [FOUNDER, NOW],
  );
  await db.query(
    "insert into public.player_items (user_id, item_id, quantity) values ($1, 'ember-charm', 1)",
    [FOUNDER],
  );
  await db.query(
    "insert into public.trades (user_id, request_id, sku, price, outcome, created_at) values ($1, 'req-trade-1', 'title:amber', 10, '{}'::jsonb, $2::timestamptz)",
    [FOUNDER, NOW],
  );
  await db.query(
    "insert into public.activity_events (player_id, kind, tribe, data, created_at) values ($1, 'den_held', 'mossborn', '{\"biome\":\"caverns\"}'::jsonb, $2::timestamptz)",
    [FOUNDER, NOW],
  );
  await db.query(
    "insert into public.season_renown_days (player_id, day, renown) values ($1, '2027-01-04', 5)",
    [FOUNDER],
  );
  await db.query(
    "insert into public.player_titles (player_id, season_number, kind, title) values ($1, 1, 'veteran', 'Amber Veteran')",
    [FOUNDER],
  );
  await db.query(
    "insert into public.trainer_titles (player_id, title_id) values ($1, 'first-catch')",
    [FOUNDER],
  );
  await db.query(
    "insert into public.creature_releases (player_id, creature_id, species_id, biome, shells, released_at) values ($1, $2, 'bognewt', 'reef', 3, $3::timestamptz)",
    [FOUNDER, creatureId, NOW],
  );
  await db.query(
    "insert into public.event_grants (user_id, grant_key, event_id, kind, item_id) values ($1, 'grant-1', 'event-1', 'material', 'driftwood')",
    [FOUNDER],
  );
  await db.query(
    "insert into public.village_claims (player_id, utc_day, bucket16, claimed_at) values ($1, '2027-01-04', 'wilds:reef:abcd', $2::timestamptz)",
    [FOUNDER, NOW],
  );
  await db.query(
    "insert into public.village_donations (player_id, utc_day, bucket16, shells, donated_at) values ($1, '2027-01-04', 'wilds:reef:abcd', 5, $2::timestamptz)",
    [FOUNDER, NOW],
  );
  await db.query(
    "insert into public.wild_action_days (player_id, day, actions) values ($1, '2027-01-04', 3)",
    [FOUNDER],
  );
  await db.query(
    "insert into public.training_weights_refunds (user_id, request_id, shells_refunded, refunded_at) values ($1, 'req-refund-1', 120, $2::timestamptz)",
    [FOUNDER, NOW],
  );
  for (const key of [`acct:${FOUNDER}`, `acct:${FOUNDER}:export`, `acct:${FOUNDER}:delete`]) {
    await db.query(
      "insert into public.rate_limit_windows (key, window_start, hits) values ($1, $2::timestamptz, 1)",
      [key, NOW],
    );
  }
}

function keysDeep(value: unknown, out: string[] = []): string[] {
  if (Array.isArray(value)) {
    for (const entry of value) keysDeep(entry, out);
  } else if (typeof value === "object" && value !== null) {
    for (const [key, entry] of Object.entries(value)) {
      out.push(key);
      keysDeep(entry, out);
    }
  }
  return out;
}

describe("account deletion + export (0151)", () => {
  it("catalog guard: every player FK cascades or set-nulls, and the export list matches", async () => {
    const db = await createTestDb();
    const fks = await db.query<{
      tbl: string;
      col: string;
      confdeltype: string;
      attnotnull: boolean;
    }>(
      `select conrelid::regclass::text as tbl, a.attname as col, confdeltype, attnotnull
         from pg_constraint c
         join pg_attribute a on a.attrelid = c.conrelid and a.attnum = any (c.conkey)
        where c.contype = 'f'
          and c.confrelid in ('public.profiles'::regclass, 'auth.users'::regclass)
        order by 1, 2`,
    );
    for (const fk of fks.rows) {
      expect(["c", "n"], `${fk.tbl}.${fk.col} confdeltype`).toContain(fk.confdeltype);
      if (fk.confdeltype === "n") {
        expect(fk.attnotnull, `${fk.tbl}.${fk.col} set-null needs nullable`).toBe(false);
      }
    }
    // The catalog's player-keyed tables are exactly the seeded/asserted set…
    expect(fks.rows.map((r) => [r.tbl, r.col]).sort()).toEqual([...KEYED].sort());
    // …and exactly the export's tables (plus the text-keyed counter), in
    // both the RPC and the Worker's EXPORT_TABLES.
    const exported = await db.query<{ r: Record<string, unknown[]> }>(
      "select public.account_export($1::uuid) as r",
      [FOUNDER],
    );
    const rpcTables = Object.keys(exported.rows[0]?.r ?? {}).sort();
    expect(rpcTables).toEqual([...KEYED.map(([t]) => t), "rate_limit_windows"].sort());
    const accountTs = await readFile(
      new URL("../../server/src/account.ts", import.meta.url),
      "utf8",
    );
    const tsTables = [...accountTs.matchAll(/table: "([a-z_]+)",\s+column:/g)]
      .map((m) => m[1])
      .sort();
    expect(tsTables).toEqual(rpcTables);
    // RPCs are service-role only.
    for (const fn of [
      "public.account_export(uuid)",
      "public.account_prepare_delete(uuid, timestamptz)",
    ]) {
      for (const role of ["anon", "authenticated"]) {
        const res = await db.query<{ ok: boolean }>(
          "select has_function_privilege($1, $2, 'execute') as ok",
          [role, fn],
        );
        expect(res.rows[0]?.ok, `${fn} for ${role}`).toBe(false);
      }
      const res = await db.query<{ ok: boolean }>(
        "select has_function_privilege('service_role', $1, 'execute') as ok",
        [fn],
      );
      expect(res.rows[0]?.ok, `${fn} for service_role`).toBe(true);
    }
    await db.close();
  });

  it("exports everything of the caller's, nothing of anyone else's, past 1,000 rows", async () => {
    const db = await createTestDb();
    await makePlayer(db, FOUNDER, "Founder");
    await makePlayer(db, OTHER, "Other");
    await seedEveryTable(db);
    // free_rename_used (0152, task #71) is part of the profiles export.
    await db.query("update public.profiles set free_rename_used = true where id = $1", [FOUNDER]);
    // Push activity_events past PostgREST's 1,000-row max.
    await db.query(
      `insert into public.activity_events (player_id, kind, tribe, data, created_at)
       select $1, 'den_held', 'mossborn', '{"biome":"caverns"}'::jsonb, $2::timestamptz
         from generate_series(1, 1005)`,
      [FOUNDER, NOW],
    );
    const res = await db.query<{ r: Record<string, Array<Record<string, unknown>>> }>(
      "select public.account_export($1::uuid) as r",
      [FOUNDER],
    );
    const tables = res.rows[0]?.r as Record<string, Array<Record<string, unknown>>>;
    for (const [table] of KEYED) {
      expect(tables[table]?.length, table).toBeGreaterThanOrEqual(1);
    }
    expect(tables.profiles?.[0]?.free_rename_used).toBe(true);
    expect(tables.activity_events).toHaveLength(1006);
    expect(tables.rate_limit_windows).toHaveLength(3);
    // Battles/strikes are summaries: no input, seed, knocked_out or result,
    // so the defender's orders, held item, stats and creature id stay out.
    expect(Object.keys(tables.battles?.[0] ?? {}).sort()).toEqual([
      "attacker_tribe",
      "created_at",
      "defender_tribe",
      "flipped",
      "id",
      "winner",
    ]);
    for (const table of ["blight_heart_strikes", "world_boss_strikes"]) {
      const keys = Object.keys(tables[table]?.[0] ?? {});
      for (const banned of ["input", "seed", "result", "request_id"]) {
        expect(keys, `${table}.${banned}`).not.toContain(banned);
      }
    }
    const text = JSON.stringify(tables);
    expect(text).not.toContain(DEFENDER_CREATURE);
    expect(text).not.toContain('ember-charm","orders"');
    expect(text).not.toContain("github.com");
    for (const banned of ["domain", "den_domain", "den_key"]) {
      expect(keysDeep(tables), banned).not.toContain(banned);
    }
    // The other player's export holds none of the founder's rows.
    const other = await db.query<{ r: Record<string, unknown[]> }>(
      "select public.account_export($1::uuid) as r",
      [OTHER],
    );
    expect(other.rows[0]?.r?.creatures).toEqual([]);
    expect(other.rows[0]?.r?.battles).toEqual([]);
    await db.close();
  });

  it("sole founder: prepare disbands the clan and clears counters, then deletion leaves nothing", async () => {
    const db = await createTestDb();
    await makePlayer(db, FOUNDER, "Founder");
    await makePlayer(db, OTHER, "Other");
    await seedEveryTable(db);

    const prep = await db.query<{ r: { clan: { outcome: string; disbanded: boolean } } }>(
      "select public.account_prepare_delete($1::uuid, $2::timestamptz) as r",
      [FOUNDER, NOW],
    );
    expect(prep.rows[0]?.r.clan).toMatchObject({ outcome: "left", disbanded: true });
    const clans = await db.query<{ n: number }>("select count(*)::int as n from public.clans");
    expect(clans.rows[0]?.n).toBe(0);
    const counters = await db.query<{ n: number }>(
      "select count(*)::int as n from public.rate_limit_windows where key like $1",
      [`acct:${FOUNDER}%`],
    );
    expect(counters.rows[0]?.n).toBe(0);

    // The auth-admin deleteUser the Worker calls is this delete, relying on cascades.
    await db.query("delete from auth.users where id = $1", [FOUNDER]);
    for (const [table, column] of KEYED) {
      const rows = await db.query<{ n: number }>(
        `select count(*)::int as n from public.${table} where ${column} = $1`,
        [FOUNDER],
      );
      expect(rows.rows[0]?.n, `${table}.${column}`).toBe(0);
    }
    const other = await db.query<{ n: number }>(
      "select count(*)::int as n from public.profiles where id = $1",
      [OTHER],
    );
    expect(other.rows[0]?.n).toBe(1);
    await db.close();
  });

  it("leader with members: prepare promotes a successor and fixes the counters", async () => {
    const db = await createTestDb();
    await makePlayer(db, FOUNDER, "Founder");
    await makePlayer(db, OTHER, "Other");
    const clan = await db.query<{ r: { clan?: { id?: string } } }>(
      "select public.create_clan($1::uuid, 'Amber Wardens', $2::timestamptz) as r",
      [FOUNDER, NOW],
    );
    const clanId = clan.rows[0]?.r?.clan?.id;
    expect(clanId).toBeTruthy();
    await db.query("select public.join_clan($1::uuid, $2::uuid, $3::timestamptz)", [
      OTHER,
      clanId,
      NOW,
    ]);
    const before = await db.query<{ member_count: number }>(
      "select member_count from public.clans where id = $1",
      [clanId],
    );
    expect(before.rows[0]?.member_count).toBe(2);

    const prep = await db.query<{
      r: { clan: { outcome: string; disbanded: boolean; successor_id: string } };
    }>("select public.account_prepare_delete($1::uuid, $2::timestamptz) as r", [FOUNDER, NOW]);
    expect(prep.rows[0]?.r.clan).toMatchObject({
      outcome: "left",
      disbanded: false,
      successor_id: OTHER,
    });

    await db.query("delete from auth.users where id = $1", [FOUNDER]);
    const members = await db.query<{ player_id: string; rank: string }>(
      "select player_id, rank from public.clan_members where clan_id = $1",
      [clanId],
    );
    expect(members.rows).toEqual([{ player_id: OTHER, rank: "leader" }]);
    // The clan stays for its remaining members, founder unlinked.
    const after = await db.query<{ created_by: string | null; member_count: number }>(
      "select created_by, member_count from public.clans where id = $1",
      [clanId],
    );
    expect(after.rows[0]?.created_by).toBeNull();
    expect(after.rows[0]?.member_count).toBe(1);
    await db.close();
  });

  it("wild_action_hit returns 0 without writing for a profile-less player", async () => {
    const db = await createTestDb();
    const res = await db.query<{ n: number }>(
      "select public.wild_action_hit($1::uuid, '2027-01-04'::date) as n",
      [FOUNDER],
    );
    expect(res.rows[0]?.n).toBe(0);
    const rows = await db.query<{ n: number }>(
      "select count(*)::int as n from public.wild_action_days",
    );
    expect(rows.rows[0]?.n).toBe(0);
    await db.close();
  });

  it("migration 0151 is idempotent", async () => {
    const db = await createTestDb();
    await applyMigrationFile(db, "0151_account_deletion.sql");
    await db.close();
  });
});
