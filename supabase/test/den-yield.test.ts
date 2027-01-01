import type { PGlite } from "@electric-sql/pglite";
import { DEN_BIOME_MATERIAL, DEN_YIELD } from "@wildweb/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createProfile, createTestDb } from "./helpers";

// Migration 0050 (ADR-0155): dens that pay and tell stories.

const HOUR_MS = 60 * 60 * 1000;
// 2027-01-01T12:00Z, the start of an hour, a weather block and a UTC day.
const BASE = Date.UTC(2027, 0, 1, 12);
const iso = (ms: number) => new Date(ms).toISOString();

async function rpc<T>(db: PGlite, sql: string, params: unknown[]): Promise<T> {
  const res = await db.query<{ result: T }>(sql, params);
  return res.rows[0]?.result as T;
}

async function tick(db: PGlite, atMs: number) {
  const res = await db.query<{ pulse: { hour: number; state: Record<string, unknown> } | null }>(
    "select public.world_tick($1::timestamptz) as pulse",
    [iso(atMs)],
  );
  return res.rows[0]?.pulse ?? null;
}

async function seedOwner(db: PGlite, userId: string, tribe = "mossborn"): Promise<void> {
  await createProfile(db, userId);
  await db.query("update public.profiles set tribe_id = $2, energy_updated_at = $3 where id = $1", [
    userId,
    tribe,
    iso(BASE - 10 * HOUR_MS),
  ]);
}

async function addDen(
  db: PGlite,
  domain: string,
  biome: string,
  ownerTribe: string | null,
): Promise<void> {
  await db.query(
    "insert into public.dens (domain, biome, owner_tribe, strength, updated_at) values ($1, $2, $3, 0, $4::timestamptz)",
    [domain, biome, ownerTribe, iso(BASE - 10 * HOUR_MS)],
  );
}

async function addGuard(
  db: PGlite,
  ownerId: string,
  domain: string,
  guardStat: number,
  postedAtMs: number,
): Promise<void> {
  const stats = JSON.stringify({ vigor: 4, bite: 2, guard: guardStat, wits: 2 });
  const res = await db.query<{ id: string }>(
    "insert into public.creatures (owner_id, species_id, stats) values ($1, 'bognewt', $2::jsonb) returning id",
    [ownerId, stats],
  );
  const creatureId = res.rows[0]?.id as string;
  await db.query(
    "insert into public.den_guards (den_domain, creature_id, player_id, posted_at) values ($1, $2, $3, $4::timestamptz)",
    [domain, creatureId, ownerId, iso(postedAtMs)],
  );
}

async function balances(db: PGlite, userId: string) {
  const res = await db.query<{ shells: number; materials: Record<string, number> }>(
    "select shells, materials from public.profiles where id = $1",
    [userId],
  );
  return res.rows[0] as { shells: number; materials: Record<string, number> };
}

describe("0050 dens that pay (ADR-0155)", () => {
  let db: PGlite;

  beforeEach(async () => {
    db = await createTestDb();
  });

  afterEach(async () => {
    await db.close();
  });

  it("pays each tier its Shells and the biome's material, once per UTC day", async () => {
    const tiers: Array<{
      userId: string;
      domain: string;
      biome: string;
      guard: number;
      tier: 0 | 1 | 2 | 3;
    }> = [
      {
        userId: "10000000-0000-4000-8000-000000000001",
        domain: "a.com",
        biome: "swamp",
        guard: 3,
        tier: 0,
      },
      {
        userId: "10000000-0000-4000-8000-000000000002",
        domain: "b.com",
        biome: "bazaar",
        guard: 5,
        tier: 1,
      },
      {
        userId: "10000000-0000-4000-8000-000000000003",
        domain: "c.com",
        biome: "reef",
        guard: 10,
        tier: 2,
      },
      {
        userId: "10000000-0000-4000-8000-000000000004",
        domain: "d.com",
        biome: "highlands",
        guard: 16,
        tier: 3,
      },
    ];
    for (const row of tiers) {
      await seedOwner(db, row.userId);
      await addDen(db, row.domain, row.biome, "mossborn");
      await addGuard(db, row.userId, row.domain, row.guard, BASE - 1000);
    }

    const pulse = await tick(db, BASE);
    expect(pulse?.hour).toBeTruthy();

    for (const row of tiers) {
      const expected = DEN_YIELD[row.tier];
      const material = DEN_BIOME_MATERIAL[row.biome as keyof typeof DEN_BIOME_MATERIAL];
      const got = await balances(db, row.userId);
      expect(got.shells, `${row.domain} shells`).toBe(expected.shells);
      expect(got.materials, `${row.domain} materials`).toEqual({ [material]: expected.material });
    }

    // One den_yield event per owner, naming the biome, tier and payout.
    const events = await db.query<{
      player_id: string;
      kind: string;
      tribe: string | null;
      data: Record<string, unknown>;
    }>("select player_id, kind, tribe, data from public.activity_events order by player_id");
    expect(events.rows).toHaveLength(tiers.length);
    expect(events.rows[0]).toMatchObject({ kind: "den_yield", tribe: "mossborn" });
    expect(events.rows[3]?.data).toMatchObject({
      biome: "highlands",
      tier: 3,
      shells: DEN_YIELD[3].shells,
      material: "slate",
      materialCount: DEN_YIELD[3].material,
    });

    // A later tick the same UTC day pays nothing more.
    await tick(db, BASE + 3 * HOUR_MS);
    for (const row of tiers) {
      const got = await balances(db, row.userId);
      expect(got.shells).toBe(DEN_YIELD[row.tier].shells);
    }

    // The next UTC day pays again; the guard has faded a day, so the tier drops.
    await tick(db, BASE + 24 * HOUR_MS);
    const again = await balances(db, tiers[2]?.userId as string);
    expect(again.shells).toBe(DEN_YIELD[2].shells + DEN_YIELD[1].shells);
    expect(again.materials).toEqual({ coral: DEN_YIELD[2].material + DEN_YIELD[1].material });
  });

  it("pays distinct active guard owners only, never an unowned or unguarded den", async () => {
    const owner = "20000000-0000-4000-8000-000000000001";
    const partner = "20000000-0000-4000-8000-000000000002";
    await seedOwner(db, owner, "mossborn");
    await seedOwner(db, partner, "mossborn");
    await addDen(db, "shared.com", "jungle", "mossborn");
    // Two guards from the same owner pay that owner once.
    await addGuard(db, owner, "shared.com", 6, BASE - 1000);
    await addGuard(db, owner, "shared.com", 6, BASE - 1000);
    // A second owner also guarding gets a share too.
    await addGuard(db, partner, "shared.com", 6, BASE - 1000);
    // A guard posted more than 72 h ago is expired and earns nothing.
    await addDen(db, "old.com", "jungle", "mossborn");
    await addGuard(db, owner, "old.com", 6, BASE - 80 * HOUR_MS);
    // An unowned den pays nobody.
    await addDen(db, "wild.com", "jungle", null);
    await addGuard(db, owner, "wild.com", 6, BASE - 1000);

    await tick(db, BASE);

    const ownerBal = await balances(db, owner);
    const partnerBal = await balances(db, partner);
    // shared.com: strength 18 (two owners, three guards): tier 3 pays 5 Shells and 2 vine each.
    expect(ownerBal.shells).toBe(DEN_YIELD[3].shells);
    expect(ownerBal.materials).toEqual({ vine: DEN_YIELD[3].material });
    expect(partnerBal.shells).toBe(DEN_YIELD[3].shells);
    expect(partnerBal.materials).toEqual({ vine: DEN_YIELD[3].material });
  });

  it("grant_shells adds Shells, refuses a missing profile and caps a single grant", async () => {
    const user = "30000000-0000-4000-8000-000000000001";
    await seedOwner(db, user);
    const first = await rpc<{ outcome: string; shells: number }>(
      db,
      "select public.grant_shells($1, 2, $2::timestamptz) as result",
      [user, iso(BASE)],
    );
    expect(first).toMatchObject({ outcome: "granted", shells: 2 });
    const capped = await rpc<{ outcome: string; shells: number }>(
      db,
      "select public.grant_shells($1, 500, $2::timestamptz) as result",
      [user, iso(BASE)],
    );
    expect(capped.shells).toBe(102);
    const missing = await rpc<{ outcome: string }>(
      db,
      "select public.grant_shells('30000000-0000-4000-8000-000000000099', 2, $1::timestamptz) as result",
      [iso(BASE)],
    );
    expect(missing.outcome).toBe("profile_missing");
  });

  it("records den_held when a challenge fails and den_taken with flip_count on a flip", async () => {
    const GUARD = "40000000-0000-4000-8000-000000000001";
    const ATTACKER = "40000000-0000-4000-8000-000000000002";
    await seedOwner(db, GUARD, "mossborn");
    await seedOwner(db, ATTACKER, "emberclaw");
    const domain = "youtube.com";
    const t0 = Date.UTC(2027, 0, 2, 0, 0, 0);
    await addDen(db, domain, "jungle", "mossborn");
    const guardStats = JSON.stringify({ vigor: 4, bite: 2, guard: 6, wits: 2 });
    const guardCreature = (
      await db.query<{ id: string }>(
        "insert into public.creatures (owner_id, species_id, stats) values ($1, 'bognewt', $2::jsonb) returning id",
        [GUARD, guardStats],
      )
    ).rows[0]?.id as string;
    await db.query(
      "insert into public.den_guards (den_domain, creature_id, player_id, posted_at) values ($1, $2, $3, $4::timestamptz)",
      [domain, guardCreature, GUARD, iso(t0)],
    );
    const attackerStats = JSON.stringify({ vigor: 5, bite: 5, guard: 3, wits: 4 });
    const attackerCreature = (
      await db.query<{ id: string }>(
        "insert into public.creatures (owner_id, species_id, stats) values ($1, 'bognewt', $2::jsonb) returning id",
        [ATTACKER, attackerStats],
      )
    ).rows[0]?.id as string;

    // The guards hold.
    const held = await rpc<{ outcome: string }>(
      db,
      `select public.challenge_apply(
         $1, $2, $3::uuid[], 'req-held', $4::timestamptz, 'mossborn',
         $5::jsonb, 'defender', '{}'::uuid[], 'seed-1', '{"v":1}'::jsonb, 1, $6::timestamptz
       ) as result`,
      [
        ATTACKER,
        domain,
        [attackerCreature],
        iso(t0 + 60_000),
        JSON.stringify([{ creature_id: guardCreature, posted_at: iso(t0) }]),
        iso(t0 + 8 * HOUR_MS),
      ],
    );
    expect(held.outcome).toBe("resolved");
    const heldEvents = await db.query<{
      player_id: string;
      kind: string;
      tribe: string;
      data: { biome: string };
    }>(
      "select player_id, kind, tribe, data from public.activity_events where kind in ('den_held', 'den_taken') order by id",
    );
    expect(heldEvents.rows).toHaveLength(1);
    expect(heldEvents.rows[0]).toMatchObject({
      player_id: GUARD,
      kind: "den_held",
      tribe: "emberclaw",
      data: { biome: "jungle" },
    });

    // Now the attacker wins the whole den: flip_count grows and den_taken lands.
    const flipped = await rpc<{
      outcome: string;
      den?: { flip_count: number; owner_tribe: string };
    }>(
      db,
      `select public.challenge_apply(
         $1, $2, $3::uuid[], 'req-take', $4::timestamptz, 'mossborn',
         $5::jsonb, 'attacker', $6::uuid[], 'seed-2', '{"v":1}'::jsonb, 1, $7::timestamptz
       ) as result`,
      [
        ATTACKER,
        domain,
        [attackerCreature],
        iso(t0 + 20 * 60_000),
        JSON.stringify([{ creature_id: guardCreature, posted_at: iso(t0) }]),
        [guardCreature],
        iso(t0 + 28 * HOUR_MS),
      ],
    );
    expect(flipped.outcome).toBe("resolved");
    expect(flipped.den).toMatchObject({ owner_tribe: "emberclaw", flip_count: 1 });

    const taken = await db.query<{ player_id: string; kind: string; tribe: string }>(
      "select player_id, kind, tribe from public.activity_events where kind = 'den_taken'",
    );
    expect(taken.rows).toEqual([{ player_id: GUARD, kind: "den_taken", tribe: "emberclaw" }]);
  });

  it("never stores a den key or domain inside an activity event", async () => {
    const owner = "50000000-0000-4000-8000-000000000001";
    await seedOwner(db, owner);
    await addDen(db, "secret-site.com", "swamp", "mossborn");
    await addGuard(db, owner, "secret-site.com", 6, BASE - 1000);
    await tick(db, BASE);
    const rows = await db.query<{ text: string }>(
      "select (coalesce(player_id::text, '') || ' ' || coalesce(tribe, '') || ' ' || data::text) as text from public.activity_events",
    );
    expect(rows.rows.length).toBeGreaterThan(0);
    for (const row of rows.rows) {
      expect(row.text).not.toContain("secret-site.com");
      expect(row.text).not.toContain("wilds:");
    }
  });
});
