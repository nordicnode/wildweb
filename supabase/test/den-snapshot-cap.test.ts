import type { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createProfile, createTestDb } from "./helpers";

// Migration 0030 (ADR-0121): den_snapshot_capped returns one jsonb row with the
// top 1,000 live owned dens by effective strength plus total/limit/capped, so
// PostgREST's 1,000-row max cannot silently truncate the snapshot.

const USER = "11111111-1111-4111-8111-111111111111";
const T0 = Date.UTC(2027, 0, 1, 12);
const at = (ms: number) => new Date(ms).toISOString();

interface CapResult {
  total: number;
  limit: number;
  capped: boolean;
  dens: Array<{ domain: string; owner_tribe: string; tier: number; biome: string }>;
}

describe("0030 den snapshot cap", () => {
  let db: PGlite;

  beforeEach(async () => {
    db = await createTestDb();
    await createProfile(db, USER);
    await db.query("update public.profiles set tribe_id = 'mossborn' where id = $1", [USER]);
  });

  afterEach(async () => {
    await db.close();
  });

  async function capped(now = T0, limit?: number): Promise<CapResult> {
    const res =
      limit === undefined
        ? await db.query<{ r: CapResult }>(
            "select public.den_snapshot_capped($1::timestamptz) as r",
            [at(now)],
          )
        : await db.query<{ r: CapResult }>(
            "select public.den_snapshot_capped($1::timestamptz, $2) as r",
            [at(now), limit],
          );
    return res.rows[0]?.r as CapResult;
  }

  it("returns the top 1,000 by strength with total/limit/capped and clamps the limit", async () => {
    const domains = [
      "zzz-strong.example",
      ...Array.from(
        { length: 1004 },
        (_, index) => `weak-${String(index).padStart(4, "0")}.example`,
      ),
    ];
    const ids = domains.map(() => crypto.randomUUID());
    await db.query(
      `insert into public.dens (domain, biome, owner_tribe, strength, updated_at, map_score)
       select t.dom, 'jungle', 'mossborn', 0, $2::timestamptz,
              case when t.dom = 'zzz-strong.example' then 5000 else greatest(0, 1000 - (t.ord - 2)) end
         from unnest($1::text[]) with ordinality as t(dom, ord)`,
      [domains, at(T0)],
    );
    await db.query(
      "insert into public.creatures (id, owner_id, species_id, stats, is_starter) select t.id, $1, 'bognewt', jsonb_build_object('vigor', 4, 'bite', 2, 'guard', case when t.g = 1 then 15 else 4 end, 'wits', 2), false from unnest($2::uuid[]) with ordinality as t(id, g)",
      [USER, ids],
    );
    await db.query(
      "insert into public.den_guards (den_domain, creature_id, player_id, posted_at) select unnest($1::text[]), unnest($2::uuid[]), $3, $4::timestamptz",
      [domains, ids, USER, at(T0)],
    );

    const full = await capped();
    expect(full.total).toBe(1005);
    expect(full.limit).toBe(1000);
    expect(full.capped).toBe(true);
    expect(full.dens).toHaveLength(1000);
    expect(full.dens[0]).toEqual({
      domain: "zzz-strong.example",
      owner_tribe: "mossborn",
      tier: 3,
      biome: "jungle",
    });
    expect(full.dens.at(-1)?.domain).toBe("weak-0998.example");
    expect(full.dens.some((den) => den.domain === "weak-0999.example")).toBe(false);

    const small = await capped(T0, 5);
    expect(small.total).toBe(1005);
    expect(small.limit).toBe(5);
    expect(small.capped).toBe(true);
    expect(small.dens.map((den) => den.domain)).toEqual([
      "zzz-strong.example",
      "weak-0000.example",
      "weak-0001.example",
      "weak-0002.example",
      "weak-0003.example",
    ]);

    const clamped = await capped(T0, 5000);
    expect(clamped.limit).toBe(1000);
    expect(clamped.dens).toHaveLength(1000);
  });

  it("excludes unowned and unguarded dens, keeps the old RPC and grants service_role only", async () => {
    const ids = [
      crypto.randomUUID(),
      crypto.randomUUID(),
      crypto.randomUUID(),
      crypto.randomUUID(),
    ];
    await db.query(
      "insert into public.dens (domain, biome, owner_tribe, strength, updated_at, map_score) values ('github.com', 'jungle', 'mossborn', 0, $1::timestamptz, 10), ('youtube.com', 'jungle', 'mossborn', 0, $1::timestamptz, 5), ('unowned.example', 'jungle', null, 0, $1::timestamptz, 99), ('expired.example', 'jungle', 'mossborn', 0, $1::timestamptz, 0)",
      [at(T0)],
    );
    await db.query(
      'insert into public.creatures (id, owner_id, species_id, stats, is_starter) select unnest($1::uuid[]), $2, \'bognewt\', \'{"vigor":4,"bite":2,"guard":4,"wits":2}\'::jsonb, false',
      [ids, USER],
    );
    await db.query(
      "insert into public.den_guards (den_domain, creature_id, player_id, posted_at) values ('github.com', $1, $5, $6::timestamptz), ('youtube.com', $2, $5, $6::timestamptz), ('unowned.example', $3, $5, $6::timestamptz), ('expired.example', $4, $5, $7::timestamptz)",
      [ids[0], ids[1], ids[2], ids[3], USER, at(T0), at(T0 - 72 * 3_600_000)],
    );
    const res = await capped();
    expect(res).toEqual({
      total: 2,
      limit: 1000,
      capped: false,
      dens: [
        { domain: "github.com", owner_tribe: "mossborn", tier: 1, biome: "jungle" },
        { domain: "youtube.com", owner_tribe: "mossborn", tier: 1, biome: "jungle" },
      ],
    });
    const old = await db.query<{ domain: string }>(
      "select domain from public.den_snapshot($1::timestamptz) order by domain",
      [at(T0)],
    );
    expect(old.rows.map((row) => row.domain)).toEqual(["github.com", "youtube.com"]);

    for (const role of ["anon", "authenticated"]) {
      const allowed = await db.query<{ ok: boolean }>(
        "select has_function_privilege($1, 'public.den_snapshot_capped(timestamptz, int)', 'execute') as ok",
        [role],
      );
      expect(allowed.rows[0]?.ok).toBe(false);
    }
    const service = await db.query<{ ok: boolean }>(
      "select has_function_privilege('service_role', 'public.den_snapshot_capped(timestamptz, int)', 'execute') as ok",
    );
    expect(service.rows[0]?.ok).toBe(true);
    const oldService = await db.query<{ ok: boolean }>(
      "select has_function_privilege('service_role', 'public.den_snapshot(timestamptz)', 'execute') as ok",
    );
    expect(oldService.rows[0]?.ok).toBe(true);
  });

  it("returns an empty capped payload when there are no live owned dens", async () => {
    expect(await capped()).toEqual({ total: 0, limit: 1000, capped: false, dens: [] });
  });
});
