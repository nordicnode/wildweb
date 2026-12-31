import { createHash } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createProfile, createTestDb, STATS } from "./helpers";

const USER_A = "11111111-1111-4111-8111-111111111111";
const T0 = "2027-01-01T00:00:00Z";
const T_PLUS_1H = "2027-01-01T01:00:00Z";
const T_PLUS_72H = "2027-01-04T00:00:00Z";
const HASH = createHash("sha256")
  .update("wildweb:wilds-den-pepper:v1:example-site.org")
  .digest("hex");
const WILD_REEF = `wilds:reef:${HASH}`;
const WILD_JUNGLE = `wilds:jungle:${"b".repeat(64)}`;

async function rpc<T>(db: PGlite, sql: string, params: unknown[]): Promise<T> {
  const res = await db.query<{ result: T }>(sql, params);
  return res.rows[0]?.result as T;
}

async function seedPlayer(db: PGlite): Promise<string> {
  await createProfile(db, USER_A);
  await db.query(
    "update public.profiles set tribe_id = 'mossborn', energy_updated_at = $2 where id = $1",
    [USER_A, T0],
  );
  const res = await db.query<{ id: string }>(
    "insert into public.creatures (owner_id, species_id, stats, is_starter) values ($1, 'bognewt', $2, true) returning id",
    [USER_A, STATS],
  );
  return res.rows[0]?.id as string;
}

describe("wild dens (0005)", () => {
  let db: PGlite;

  beforeEach(async () => {
    db = await createTestDb();
  });

  afterEach(async () => {
    await db.close();
  });

  it("guards and snapshots a wild den by its key", async () => {
    const creatureId = await seedPlayer(db);
    const result = await rpc<{ outcome: string; den: { domain: string; biome: string } }>(
      db,
      "select public.guard_den($1, $2, $3, 'reef', 2, $4::timestamptz) as result",
      [USER_A, creatureId, WILD_REEF, T0],
    );
    expect(result.outcome).toBe("guarded");
    expect(result.den).toMatchObject({ domain: WILD_REEF, biome: "reef" });

    const snapshot = await db.query("select * from public.den_snapshot($1::timestamptz)", [T0]);
    expect(snapshot.rows).toEqual([{ domain: WILD_REEF, owner_tribe: "mossborn", tier: 0 }]);
  });

  it("accepts stable keys, rejects malformed keys and a legacy biome mismatch (ADR-0135)", async () => {
    for (const bad of [
      `wilds:${HASH.slice(1)}`,
      `wilds:desert:${HASH}`,
      `wilds:reef:${HASH.toUpperCase()}`,
      `wilds:reef:${HASH.slice(2)}`,
      "wilds:reef:example-site.org",
      "Example.com",
      "example",
      " example.com",
    ]) {
      await expect(
        db.query("insert into public.dens (domain, biome) values ($1, 'reef')", [bad]),
        bad,
      ).rejects.toThrow(/dens_domain_key_format|check constraint/i);
    }
    await expect(
      db.query("insert into public.dens (domain, biome) values ($1, 'swamp')", [WILD_REEF]),
    ).rejects.toThrow(/dens_wild_biome_matches_key|check constraint/i);
    await db.query("insert into public.dens (domain, biome) values ($1, 'reef')", [WILD_REEF]);
    await db.query("insert into public.dens (domain, biome) values ($1, 'reef')", [
      `wilds:${HASH}`,
    ]);
    await db.query("insert into public.dens (domain, biome) values ('xn--bcher-kva.de', 'bazaar')");
  });

  it("prunes unowned, unguarded wild dens on decay but keeps curated and owned ones", async () => {
    const creatureId = await seedPlayer(db);
    await db.query("select public.guard_den($1, $2, $3, 'reef', 2, $4::timestamptz)", [
      USER_A,
      creatureId,
      WILD_REEF,
      T0,
    ]);
    await db.query("select public.scout_den($1, $2, 'jungle', 1, $3::timestamptz)", [
      USER_A,
      WILD_JUNGLE,
      T0,
    ]);
    await db.query("select public.scout_den($1, 'bbc.com', 'swamp', 1, $2::timestamptz)", [
      USER_A,
      T0,
    ]);

    const first = await rpc<Record<string, number>>(
      db,
      "select public.decay_dens($1::timestamptz) as result",
      [T_PLUS_1H],
    );
    expect(first).toMatchObject({ dens_updated: 3, dens_cleared: 0, dens_pruned: 1 });
    const left = await db.query<{ domain: string }>(
      "select domain from public.dens order by domain",
    );
    expect(left.rows.map((r) => r.domain)).toEqual(["bbc.com", WILD_REEF]);

    const expired = await rpc<Record<string, number>>(
      db,
      "select public.decay_dens($1::timestamptz) as result",
      [T_PLUS_72H],
    );
    expect(expired).toMatchObject({ expired_guards: 1, dens_cleared: 1, dens_pruned: 1 });
    const after = await db.query<{ domain: string }>("select domain from public.dens");
    expect(after.rows.map((r) => r.domain)).toEqual(["bbc.com"]);

    // The creature comes home and is never deleted (rule 1).
    const creature = await db.query<{ status: string }>(
      "select status from public.creatures where id = $1",
      [creatureId],
    );
    expect(creature.rows[0]?.status).toBe("home");
  });
});
