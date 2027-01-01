import type { PGlite } from "@electric-sql/pglite";
import { mapBits, mapKeyPrefix, mapScore, settlementClassFor } from "@wildweb/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createProfile, createTestDb } from "./helpers";

// Migration 0041 (ADR-0132): map scale cells, ranking, backfill and the
// versioned map_world / map_close_tile / map_village / map_curated_owners files.

const USER = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const T0 = Date.UTC(2027, 0, 1, 12);
const at = (ms: number) => new Date(ms).toISOString();

async function addCreature(db: PGlite, owner: string, guard = 6): Promise<string> {
  const stats = JSON.stringify({ vigor: 4, bite: 2, guard, wits: 2 });
  const res = await db.query<{ id: string }>(
    "insert into public.creatures (owner_id, species_id, stats, is_starter) values ($1, 'bognewt', $2::jsonb, false) returning id",
    [owner, stats],
  );
  return res.rows[0]?.id as string;
}

async function addClan(
  db: PGlite,
  tribe: string,
  name: string,
  players: string[],
): Promise<string> {
  const clan = await db.query<{ id: string }>(
    `insert into public.clans (tribe_id, name, banner_seed, created_by, created_at, member_count, active_members, cached_at)
     values ($1, $2, '0123456789abcdef0123456789abcdef', $3, $4::timestamptz, $5, $5, $4::timestamptz)
     returning id`,
    [tribe, name, players[0], at(T0), players.length],
  );
  const id = clan.rows[0]?.id as string;
  for (const player of players) {
    await db.query(
      `insert into public.clan_members (player_id, clan_id, rank, warband, joined_at, last_active_at, week, day_index)
       values ($1, $2, 'member', 1, $3::timestamptz, $3::timestamptz, 1, 1)`,
      [player, id, at(T0)],
    );
  }
  return id;
}

describe("0041 map scale", () => {
  let db: PGlite;

  beforeEach(async () => {
    db = await createTestDb();
    await createProfile(db, USER);
    await createProfile(db, OTHER);
    await db.query("update public.profiles set tribe_id = 'mossborn' where id = $1", [USER]);
    await db.query("update public.profiles set tribe_id = 'emberclaw' where id = $1", [OTHER]);
  });

  afterEach(async () => {
    await db.close();
  });

  it("matches the shared hash, prefix and settlement-class helpers", async () => {
    const keys = ["github.com", "bbc.co.uk", `wilds:${"ab".repeat(32)}`];
    for (const key of keys) {
      const bits = await db.query<{ v: number }>("select public.map_bits_for($1) as v", [key]);
      expect(bits.rows[0]?.v).toBe(mapBits(key));
      const prefix = await db.query<{ v: string }>("select public.map_key_prefix($1) as v", [key]);
      expect(prefix.rows[0]?.v).toBe(mapKeyPrefix(key));
    }
    for (const total of [0, 1, 2, 3, 10, 11, 12, 13, 48, 49, 60, 61, 319, 320, 399, 400]) {
      for (const prev of [0, 1, 2, 3, 4]) {
        const res = await db.query<{ v: number }>(
          "select public.map_settlement_class($1, $2) as v",
          [total, prev],
        );
        expect(res.rows[0]?.v, `${total}/${prev}`).toBe(
          settlementClassFor(total, prev as 0 | 1 | 2 | 3 | 4),
        );
      }
    }
  });

  it("ranks dens in a cell with shared mapScore parity, updates versions and serves the files", async () => {
    const land = await db.query<{ cell: number }>(
      "select cell from public.blight_cells order by cell limit 1",
    );
    const cell = land.rows[0]?.cell as number;
    const col = cell % 64;
    const row = Math.floor(cell / 64);
    const tx = Math.floor(col / 4);
    const ty = Math.floor(row / 4);
    const week = Math.floor(T0 / 3_600_000 / 168);

    await addClan(db, "mossborn", "Amber Wardens", [USER]);
    await db.query(
      "insert into public.blight_hearts (week, cell, biome, max_hp, hp, placed_at) values ($1, $2, 'swamp', 100, 100, $3::timestamptz)",
      [week, cell, at(T0 - 3_600_000)],
    );

    const creatureA = await addCreature(db, USER, 6);
    const creatureB = await addCreature(db, USER, 6);
    const creatureC = await addCreature(db, USER, 6);
    const creatureD = await addCreature(db, OTHER, 6);
    const domains = ["github.com", "youtube.com", "reddit.com", "wikipedia.org"];
    const guards: Array<[string, string, string]> = [
      ["github.com", creatureA, USER],
      ["youtube.com", creatureB, USER],
      ["reddit.com", creatureC, USER],
      ["wikipedia.org", creatureD, OTHER],
    ];
    for (const [domain, creature, owner] of guards) {
      const res = await db.query<{ r: { outcome: string } }>(
        "select public.guard_den($1, $2, $3, 'swamp', 0, $4::timestamptz, $5, $6) as r",
        [owner, creature, domain, at(T0), cell, mapBits(domain)],
      );
      expect(res.rows[0]?.r.outcome).toBe("guarded");
    }

    await db.query(
      `insert into public.battles (attacker_id, attacker_tribe, defender_tribe, den_domain, winner, flipped, request_id, seed, input, created_at)
       values ($1, 'emberclaw', 'mossborn', 'github.com', 'attacker', true, 'req-00000001', 'seed', '{}'::jsonb, $2::timestamptz)`,
      [OTHER, at(T0 - 3_600_000)],
    );

    const now = T0 + 3_600_000;
    await db.query("select public.map_refresh_cell($1, $2::timestamptz)", [cell, at(now)]);

    const dens = await db.query<{
      domain: string;
      map_active: boolean;
      map_tier: number;
      map_flags: number;
      map_score: number;
      map_bits: number;
      map_clan: string | null;
      cell: number;
    }>(
      "select domain, cell, map_active, map_tier, map_flags, map_score, map_bits, map_clan from public.dens where cell = $1 order by domain",
      [cell],
    );
    expect(dens.rows.map((d) => d.domain)).toEqual([...domains].sort());
    for (const den of dens.rows) {
      expect(den.map_active).toBe(true);
      expect(den.map_tier).toBe(1);
      const contested = den.domain === "github.com";
      const stronghold = den.domain !== "wikipedia.org";
      expect(den.map_flags).toBe(contested ? 7 : 4);
      expect(den.map_score).toBe(
        mapScore({
          blightHeart: true,
          contested,
          flippedRecently: contested,
          stronghold,
          tier: 1,
          hoursHeld: 1,
        }),
      );
      expect(den.map_bits).toBe(mapBits(den.domain));
    }

    const cellRow = await db.query<{
      total: number;
      counts: number[];
      top_clan: string | null;
      top_clan_count: number;
      class: number;
      flags: number;
      ver: number;
    }>(
      "select total, counts, top_clan, top_clan_count, class, flags, ver from public.map_cells where cell = $1",
      [cell],
    );
    expect(cellRow.rows[0]).toMatchObject({
      total: 4,
      counts: [3, 1, 0],
      top_clan_count: 3,
      class: 1,
      flags: 7,
      ver: 5,
    });
    expect(cellRow.rows[0]?.top_clan).not.toBeNull();

    const world = await db.query<{
      r: { v: number; clans: string[]; c: number[][]; tv: number[] };
    }>("select public.map_world() as r");
    const worldCell = world.rows[0]?.r.c.find((row) => row[0] === cell);
    expect(worldCell).toEqual([cell, 4, 3, 1, 0, 0, 3, 1, 7]);
    expect(world.rows[0]?.r.tv[ty * 16 + tx]).toBe(5);

    const tile = await db.query<{
      r: {
        v: number;
        ver: number;
        clans: string[];
        c: Array<
          [
            number,
            number,
            number,
            number,
            number,
            number | null,
            number,
            number,
            number,
            number,
            Array<[string, number, number, number | null, number]>,
            Array<[string, number, number]> | null,
          ]
        >;
      };
    }>("select public.map_close_tile($1, $2) as r", [tx, ty]);
    expect(tile.rows[0]?.r.ver).toBe(5);
    const tileCell = tile.rows[0]?.r.c.find((row) => row[0] === cell);
    expect(tileCell?.[1]).toBe(4);
    expect(tileCell?.[10].map((d) => d[0])).toEqual([
      "github.com",
      "reddit.com",
      "youtube.com",
      "wikipedia.org",
    ]);
    expect(tileCell?.[11]).toHaveLength(4);
    expect(tileCell?.[11]?.[0]).toEqual([mapKeyPrefix("github.com"), 0, 1]);

    const village = await db.query<{
      r: {
        cell: number;
        ward: number;
        ver: number;
        total: number;
        d: Array<[string, number, number, number | null, number]>;
      };
    }>("select public.map_village($1, 0) as r", [cell]);
    expect(village.rows[0]?.r).toMatchObject({ cell, ward: 0, ver: 5, total: 4 });
    expect(village.rows[0]?.r.d.map((d) => d[0])).toEqual([
      "github.com",
      "reddit.com",
      "youtube.com",
      "wikipedia.org",
    ]);
    expect(
      (await db.query<{ r: unknown }>("select public.map_village($1, 1) as r", [cell])).rows[0]?.r,
    ).toBeNull();

    // A second refresh with the same data keeps the version; adding a den bumps it.
    await db.query("select public.map_refresh_cell($1, $2::timestamptz)", [cell, at(now)]);
    expect(
      (await db.query<{ ver: number }>("select ver from public.map_cells where cell = $1", [cell]))
        .rows[0]?.ver,
    ).toBe(5);
    const creatureE = await addCreature(db, OTHER, 6);
    await db.query(
      "select public.guard_den($1, $2, 'example.org', 'swamp', 0, $3::timestamptz, $4, $5)",
      [OTHER, creatureE, at(now), cell, mapBits("example.org")],
    );
    expect(
      (
        await db.query<{ total: number; ver: number }>(
          "select total, ver from public.map_cells where cell = $1",
          [cell],
        )
      ).rows[0],
    ).toEqual({ total: 5, ver: 6 });
    expect(
      (await db.query<{ tv: number[] }>("select public.map_world() -> 'tv' as tv")).rows[0]?.tv[
        ty * 16 + tx
      ],
    ).toBe(6);

    const curated = await db.query<{ r: { v: number; d: Array<[string, number | null, number]> } }>(
      "select public.map_curated_owners($1::timestamptz) as r",
      [at(now)],
    );
    expect(curated.rows[0]?.r.d).toContainEqual(["github.com", 0, 1]);
    const guarded = await db.query<{
      r: Array<{ domain: string; biome: string; owner_tribe: string; tier: number }>;
    }>("select public.player_guarded_dens($1, $2::timestamptz) as r", [USER, at(now)]);
    expect(guarded.rows[0]?.r.map((d) => d.domain)).toEqual([
      "github.com",
      "reddit.com",
      "youtube.com",
    ]);
    expect(guarded.rows[0]?.r[0]).toMatchObject({
      biome: "swamp",
      owner_tribe: "mossborn",
      tier: 1,
    });
  });

  it("backfills unpositioned dens and caps close tiles at K=9, rosters at 200, village at 48", async () => {
    const cell = 100;
    const domain = "github.com";
    await db.query(
      "insert into public.dens (domain, biome, owner_tribe, held_since) values ($1, 'caverns', 'mossborn', $2::timestamptz)",
      [domain, at(T0)],
    );
    const pending = await db.query<{ r: string[][] }>(
      "select public.map_unpositioned_dens(1000) as r",
    );
    expect(pending.rows[0]?.r).toContainEqual([domain, "caverns"]);
    const backfilled = await db.query<{ r: { updated: number; cells: number } }>(
      "select public.map_backfill_dens($1::jsonb, $2::timestamptz) as r",
      [JSON.stringify([{ domain, cell, map_bits: mapBits(domain) }]), at(T0)],
    );
    expect(backfilled.rows[0]?.r.updated).toBe(1);
    expect(
      (await db.query<{ r: string[][] }>("select public.map_unpositioned_dens(1000) as r")).rows[0]
        ?.r,
    ).toEqual([]);
    expect(
      (await db.query<{ cell: number }>("select cell from public.dens where domain = $1", [domain]))
        .rows[0]?.cell,
    ).toBe(cell);
    const emptyRow = await db.query<{ total: number; ver: number }>(
      "select total, ver from public.map_cells where cell = $1",
      [cell],
    );
    expect(emptyRow.rows[0]).toEqual({ total: 0, ver: 1 });
    // Empty cells keep their row and version so tile versions never decrease.
    await db.query(
      "insert into public.den_guards (den_domain, creature_id, player_id, posted_at) values ($1, $2, $3, $4::timestamptz)",
      [domain, await addCreature(db, USER, 6), USER, at(T0)],
    );
    await db.query("select public.map_refresh_cell($1, $2::timestamptz)", [cell, at(T0)]);
    expect(
      (
        await db.query<{ total: number; ver: number }>(
          "select total, ver from public.map_cells where cell = $1",
          [cell],
        )
      ).rows[0],
    ).toEqual({ total: 1, ver: 2 });
    await db.query("delete from public.den_guards where den_domain = $1", [domain]);
    await db.query("select public.map_refresh_cell($1, $2::timestamptz)", [
      cell,
      at(T0 + 3_600_000),
    ]);
    const emptied = await db.query<{ total: number; ver: number }>(
      "select total, ver from public.map_cells where cell = $1",
      [cell],
    );
    expect(emptied.rows[0]).toEqual({ total: 0, ver: 3 });
    const tx = Math.floor((cell % 64) / 4);
    const ty = Math.floor(Math.floor(cell / 64) / 4);
    const after = await db.query<{ r: { tv: number[]; c: number[][] } }>(
      "select public.map_world() as r",
    );
    expect(after.rows[0]?.r.tv[ty * 16 + tx]).toBe(3);
    expect(after.rows[0]?.r.c.find((row) => row[0] === cell)).toBeUndefined();
    expect(
      (await db.query<{ r: unknown }>("select public.map_village($1, 0) as r", [cell])).rows[0]?.r,
    ).toBeNull();

    // 201 held dens in one cell: top 9 in the close tile, roster null above 200, village capped at 48.
    const cell2 = 101;
    const domains = Array.from({ length: 201 }, (_, i) => `d${String(i).padStart(3, "0")}.example`);
    const ids = domains.map(() => crypto.randomUUID());
    await db.query(
      "insert into public.dens (domain, biome, owner_tribe, strength, cell, held_since, updated_at) select t.dom, 'caverns', 'mossborn', 0, $2, $3::timestamptz, $3::timestamptz from unnest($1::text[]) as t(dom)",
      [domains, cell2, at(T0)],
    );
    await db.query(
      `insert into public.creatures (id, owner_id, species_id, stats, is_starter)
       select t.id, $1, 'bognewt', '{"vigor":4,"bite":2,"guard":4,"wits":2}'::jsonb, false
         from unnest($2::uuid[]) as t(id)`,
      [USER, ids],
    );
    await db.query(
      "insert into public.den_guards (den_domain, creature_id, player_id, posted_at) select t.dom, t.id, $3, $4::timestamptz from unnest($1::text[], $2::uuid[]) as t(dom, id)",
      [domains, ids, USER, at(T0)],
    );
    await db.query("select public.map_refresh_cell($1, $2::timestamptz)", [cell2, at(T0)]);
    const cell2Tx = Math.floor((cell2 % 64) / 4);
    const cell2Ty = Math.floor(Math.floor(cell2 / 64) / 4);
    const tile = await db.query<{
      r: {
        c: Array<
          [
            number,
            number,
            number,
            number,
            number,
            number | null,
            number,
            number,
            number,
            number,
            Array<[string, number, number, number | null, number]>,
            Array<[string, number, number]> | null,
          ]
        >;
      };
    }>("select public.map_close_tile($1, $2) as r", [cell2Tx, cell2Ty]);
    const tileCell = tile.rows[0]?.r.c.find((row) => row[0] === cell2);
    expect(tileCell?.[1]).toBe(201);
    expect(tileCell?.[10]).toHaveLength(9);
    expect(tileCell?.[11]).toBeNull();
    const village = await db.query<{ r: { total: number; d: unknown[] } }>(
      "select public.map_village($1, 0) as r",
      [cell2],
    );
    expect(village.rows[0]?.r.total).toBe(201);
    expect(village.rows[0]?.r.d).toHaveLength(48);

    for (const role of ["anon", "authenticated"]) {
      for (const fn of [
        "public.map_world()",
        "public.map_close_tile(int, int)",
        "public.map_village(int, int)",
        "public.map_curated_owners(timestamptz)",
        "public.player_guarded_dens(uuid, timestamptz)",
        "public.map_refresh_cell(int, timestamptz)",
        "public.map_backfill_dens(jsonb, timestamptz)",
      ]) {
        const res = await db.query<{ ok: boolean }>(
          "select has_function_privilege($1, $2, 'execute') as ok",
          [role, fn],
        );
        expect(res.rows[0]?.ok, `${role} ${fn}`).toBe(false);
      }
    }
    const svc = await db.query<{ ok: boolean }>(
      "select has_function_privilege('service_role', 'public.map_world()', 'execute') as ok",
    );
    expect(svc.rows[0]?.ok).toBe(true);
  });
});
