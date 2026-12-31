import type { PGlite } from "@electric-sql/pglite";
import { afterEach, describe, expect, it } from "vitest";
import { applyMigrationFile, createProfile, createTestDb } from "./helpers";

// Migration 0040 (ADR-0135): wild den keys become stable `wilds:<hash>` keys,
// the biome lives on the dens row, legacy dens are rekeyed with their guards
// and battles, and den_snapshot_capped/den_biome expose the biome.

const USER = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const T0 = Date.UTC(2027, 0, 1, 12);
const at = (ms: number) => new Date(ms).toISOString();
const HASH_A = "a".repeat(64);
const HASH_B = "b".repeat(64);
const LEGACY_A = `wilds:reef:${HASH_A}`;
const STABLE_A = `wilds:${HASH_A}`;
const LEGACY_B = `wilds:jungle:${HASH_B}`;
const STABLE_B = `wilds:${HASH_B}`;

async function addCreature(db: PGlite, owner: string, guard: number): Promise<string> {
  const stats = JSON.stringify({ vigor: 4, bite: 2, guard, wits: 2 });
  const res = await db.query<{ id: string }>(
    "insert into public.creatures (owner_id, species_id, stats, is_starter) values ($1, 'bognewt', $2::jsonb, false) returning id",
    [owner, stats],
  );
  return res.rows[0]?.id as string;
}

async function addBattle(db: PGlite, den: string, requestId: string): Promise<void> {
  await db.query(
    `insert into public.battles (attacker_id, attacker_tribe, defender_tribe, den_domain, winner, flipped, request_id, seed, input, created_at)
     values ($1, 'mossborn', 'emberclaw', $2, 'attacker', true, $3, 'seed', '{}'::jsonb, $4::timestamptz)`,
    [USER, den, requestId, at(T0)],
  );
}

describe("0040 stable dens", () => {
  let db: PGlite | null = null;

  afterEach(async () => {
    await db?.close();
    db = null;
  });

  it("rekeys legacy wild dens, guards and battles while keeping the biome", async () => {
    db = await createTestDb({ before: "0040" });
    await createProfile(db, USER);
    await createProfile(db, OTHER);
    await db.query("update public.profiles set tribe_id = 'mossborn' where id = $1", [USER]);
    await db.query("update public.profiles set tribe_id = 'emberclaw' where id = $1", [OTHER]);

    await db.query(
      "insert into public.dens (domain, biome, owner_tribe, strength, updated_at) values ('github.com', 'caverns', 'mossborn', 0, $1::timestamptz), ($2, 'reef', 'mossborn', 3, $1::timestamptz), ($3, 'jungle', null, 0, $1::timestamptz)",
      [at(T0), LEGACY_A, LEGACY_B],
    );
    const guardA = await addCreature(db, USER, 6);
    const guardB = await addCreature(db, OTHER, 4);
    await db.query(
      "insert into public.den_guards (den_domain, creature_id, player_id, posted_at) values ($1, $2, $3, $4::timestamptz), ($5, $6, $7, $4::timestamptz)",
      [LEGACY_A, guardA, USER, at(T0), LEGACY_B, guardB, OTHER],
    );
    await addBattle(db, LEGACY_A, "req-00000001");
    await addBattle(db, LEGACY_B, "req-00000002");

    await applyMigrationFile(db, "0040_site_sorting_stable_dens.sql");

    const dens = await db.query<{ domain: string; biome: string; owner_tribe: string | null }>(
      "select domain, biome, owner_tribe from public.dens order by domain",
    );
    expect(dens.rows).toEqual([
      { domain: "github.com", biome: "caverns", owner_tribe: "mossborn" },
      { domain: STABLE_A, biome: "reef", owner_tribe: "mossborn" },
      { domain: STABLE_B, biome: "jungle", owner_tribe: null },
    ]);
    const guards = await db.query<{ den_domain: string; creature_id: string }>(
      "select den_domain, creature_id from public.den_guards order by den_domain",
    );
    expect(guards.rows).toEqual([
      { den_domain: STABLE_A, creature_id: guardA },
      { den_domain: STABLE_B, creature_id: guardB },
    ]);
    const battles = await db.query<{ den_domain: string; request_id: string }>(
      "select den_domain, request_id from public.battles order by request_id",
    );
    expect(battles.rows).toEqual([
      { den_domain: STABLE_A, request_id: "req-00000001" },
      { den_domain: STABLE_B, request_id: "req-00000002" },
    ]);

    expect(
      (await db.query<{ biome: string }>("select public.den_biome($1) as biome", [STABLE_A]))
        .rows[0]?.biome,
    ).toBe("reef");
    expect(
      (await db.query<{ biome: string | null }>("select public.den_biome($1) as biome", ["nope"]))
        .rows[0]?.biome,
    ).toBeNull();

    const snapshot = await db.query<{
      r: { dens: Array<{ domain: string; biome: string; tier: number }>; total: number };
    }>("select public.den_snapshot_capped($1::timestamptz) as r", [at(T0)]);
    expect(snapshot.rows[0]?.r.dens).toEqual([
      { domain: STABLE_A, owner_tribe: "mossborn", tier: 1, biome: "reef" },
    ]);

    const biomes = await db.query<{ den_key: string; biome: string }>(
      "select den_key, biome from public.den_guard_biomes() order by den_key",
    );
    expect(biomes.rows).toEqual([
      { den_key: STABLE_A, biome: "reef" },
      { den_key: STABLE_B, biome: "jungle" },
    ]);
  });

  it("strips a stable wild den key to its biome on wild eggs", async () => {
    db = await createTestDb();
    await createProfile(db, USER);
    await db.query(
      "insert into public.dens (domain, biome, owner_tribe) values ($1, 'reef', null)",
      [STABLE_A],
    );
    await db.query(
      "insert into public.eggs (owner_id, species_id, domain) values ($1, 'bognewt', $2)",
      [USER, STABLE_A],
    );
    const egg = await db.query<{ domain: string }>("select domain from public.eggs");
    expect(egg.rows[0]?.domain).toBe("wilds:reef");
  });

  it("collapses colliding legacy rows into one stable den and moves their guards", async () => {
    db = await createTestDb({ before: "0040" });
    await createProfile(db, USER);
    await db.query("update public.profiles set tribe_id = 'mossborn' where id = $1", [USER]);
    const oldReef = `wilds:reef:${HASH_A}`;
    const oldJungle = `wilds:jungle:${HASH_A}`;
    await db.query(
      "insert into public.dens (domain, biome, owner_tribe, strength, updated_at) values ($1, 'reef', null, 0, $3::timestamptz), ($2, 'jungle', 'mossborn', 8, $3::timestamptz)",
      [oldReef, oldJungle, at(T0)],
    );
    const guardReef = await addCreature(db, USER, 4);
    const guardJungle = await addCreature(db, USER, 6);
    await db.query(
      "insert into public.den_guards (den_domain, creature_id, player_id, posted_at) values ($1, $2, $3, $5::timestamptz), ($4, $6, $3, $5::timestamptz)",
      [oldReef, guardReef, USER, oldJungle, at(T0), guardJungle],
    );
    await addBattle(db, oldReef, "req-00000003");

    await applyMigrationFile(db, "0040_site_sorting_stable_dens.sql");

    const dens = await db.query<{ domain: string; biome: string; owner_tribe: string }>(
      "select domain, biome, owner_tribe from public.dens",
    );
    expect(dens.rows).toEqual([{ domain: STABLE_A, biome: "jungle", owner_tribe: "mossborn" }]);
    const guards = await db.query<{ den_domain: string }>(
      "select den_domain from public.den_guards order by creature_id",
    );
    expect(guards.rows).toEqual([{ den_domain: STABLE_A }, { den_domain: STABLE_A }]);
    const battles = await db.query<{ den_domain: string }>("select den_domain from public.battles");
    expect(battles.rows).toEqual([{ den_domain: STABLE_A }]);
  });

  it("accepts stable and legacy keys, checks legacy biome match, and grants service_role only", async () => {
    db = await createTestDb();
    await createProfile(db, USER);
    await db.query("update public.profiles set tribe_id = 'mossborn' where id = $1", [USER]);
    await db.query(
      "insert into public.dens (domain, biome, owner_tribe) values ($1, 'reef', null), ($2, 'jungle', null), ($3, 'jungle', null)",
      [STABLE_A, LEGACY_B, "github.com"],
    );
    await expect(
      db.query("insert into public.dens (domain, biome) values ($1, 'reef')", [
        `wilds:jungle:${HASH_A}`,
      ]),
    ).rejects.toThrow();
    await expect(
      db.query("insert into public.dens (domain, biome) values ('wilds:abc', 'reef')"),
    ).rejects.toThrow();

    for (const role of ["anon", "authenticated"]) {
      for (const fn of [
        "public.den_biome(text)",
        "public.den_guard_biomes()",
        "public.den_snapshot_capped(timestamptz, int)",
      ]) {
        const allowed = await db.query<{ ok: boolean }>(
          "select has_function_privilege($1, $2, 'execute') as ok",
          [role, fn],
        );
        expect(allowed.rows[0]?.ok, `${role} ${fn}`).toBe(false);
      }
    }
    for (const fn of [
      "public.den_biome(text)",
      "public.den_guard_biomes()",
      "public.den_snapshot_capped(timestamptz, int)",
    ]) {
      const allowed = await db.query<{ ok: boolean }>(
        "select has_function_privilege('service_role', $1, 'execute') as ok",
        [fn],
      );
      expect(allowed.rows[0]?.ok, fn).toBe(true);
    }
  });
});
