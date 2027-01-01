import type { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createProfile, createTestDb, STATS } from "./helpers";

// Release to the wild (0054, ADR-0167): the explicit player choice that lets one
// duplicate creature go, pays Shells and raises the species' abundance in the
// player's biome in the current pulse.

const USER_A = "11111111-1111-4111-8111-111111111111";
const USER_B = "22222222-2222-4222-8222-222222222222";
const T0 = "2027-01-01T12:10:00Z";
const HOUR = "2027-01-01T12:00:00Z";

interface ReleaseResult {
  outcome: string;
  species_id?: string;
  biome?: string;
  shells_awarded?: number;
  shells?: number;
  abundance_before?: number | null;
  abundance_after?: number | null;
  retry_at?: string;
}

async function addCreature(
  db: PGlite,
  options: { owner?: string; species?: string; starter?: boolean; ownedHoursAgo?: number } = {},
): Promise<string> {
  const createdAt = new Date(Date.parse(T0) - (options.ownedHoursAgo ?? 48) * 3_600_000);
  const res = await db.query<{ id: string }>(
    `insert into public.creatures (owner_id, species_id, stats, care, is_starter, created_at)
     values ($1, $2, $3::jsonb, 0, $4, $5::timestamptz) returning id`,
    [
      options.owner ?? USER_A,
      options.species ?? "bognewt",
      STATS,
      options.starter ?? false,
      createdAt.toISOString(),
    ],
  );
  return res.rows[0]?.id as string;
}

async function release(
  db: PGlite,
  creatureId: string,
  options: {
    user?: string;
    biome?: string;
    now?: string;
    dailyCap?: number;
    shells?: number;
    gain?: number;
  } = {},
): Promise<ReleaseResult> {
  const res = await db.query<{ result: ReleaseResult }>(
    `select public.release_creature($1, $2, $3, $4::timestamptz, $5, $6, $7) as result`,
    [
      options.user ?? USER_A,
      creatureId,
      options.biome ?? "swamp",
      options.now ?? T0,
      options.dailyCap ?? 5,
      options.shells ?? 12,
      options.gain ?? 120,
    ],
  );
  return res.rows[0]?.result as ReleaseResult;
}

async function seedPulse(db: PGlite, abundance?: Record<string, Record<string, number>>) {
  const state = {
    v: 1,
    weather: { block: 1, seed: "0".repeat(32), prev: "0".repeat(32) },
    day: { index: 1, seed: "0".repeat(32) },
    activity: { attempts: 0, catches: 0 },
    ...(abundance ? { abundance } : {}),
  };
  await db.query("insert into public.world_pulses (hour, seed, state) values ($1, $2, $3::jsonb)", [
    HOUR,
    "a".repeat(32),
    JSON.stringify(state),
  ]);
}

async function pulseAbundance(db: PGlite): Promise<Record<string, Record<string, number>>> {
  const res = await db.query<{ state: { abundance?: Record<string, Record<string, number>> } }>(
    "select state from public.world_pulses where hour = $1",
    [HOUR],
  );
  return res.rows[0]?.state.abundance ?? {};
}

describe("release to the wild (0054)", () => {
  let db: PGlite;

  beforeEach(async () => {
    db = await createTestDb();
    await createProfile(db, USER_A);
    await createProfile(db, USER_B);
  });

  afterEach(async () => {
    await db.close();
  });

  it("deletes one duplicate, pays Shells, logs the release and raises abundance", async () => {
    const a = await addCreature(db);
    const b = await addCreature(db);
    await seedPulse(db);
    await db.query("update public.profiles set shells = 30 where id = $1", [USER_A]);

    const result = await release(db, a);
    expect(result).toMatchObject({
      outcome: "released",
      species_id: "bognewt",
      biome: "swamp",
      shells_awarded: 12,
      shells: 42,
      abundance_before: 1000,
      abundance_after: 1120,
    });

    const left = await db.query<{ id: string }>(
      "select id from public.creatures where owner_id = $1",
      [USER_A],
    );
    expect(left.rows.map((row) => row.id)).toEqual([b]);
    const shells = await db.query<{ shells: number }>(
      "select shells from public.profiles where id = $1",
      [USER_A],
    );
    expect(shells.rows[0]?.shells).toBe(42);
    expect(await pulseAbundance(db)).toEqual({ swamp: { bognewt: 1120 } });

    const logged = await db.query<{
      creature_id: string;
      species_id: string;
      biome: string;
      shells: number;
    }>(
      "select creature_id, species_id, biome, shells from public.creature_releases where player_id = $1",
      [USER_A],
    );
    expect(logged.rows).toEqual([
      { creature_id: a, species_id: "bognewt", biome: "swamp", shells: 12 },
    ]);
  });

  it("adds to an existing abundance and clamps at 2000", async () => {
    const a = await addCreature(db);
    await addCreature(db);
    await seedPulse(db, { swamp: { bognewt: 1950 } });
    const capped = await release(db, a, { gain: 120 });
    expect(capped).toMatchObject({ abundance_before: 1950, abundance_after: 2000 });
    expect(await pulseAbundance(db)).toEqual({ swamp: { bognewt: 2000 } });
  });

  it("keeps a copy when there is no pulse to raise (the release still counts)", async () => {
    const a = await addCreature(db);
    await addCreature(db);
    const result = await release(db, a);
    expect(result).toMatchObject({
      outcome: "released",
      abundance_before: null,
      abundance_after: null,
    });
  });

  it("refuses the starter, the last of a species, a posted creature and someone else's", async () => {
    const starter = await addCreature(db, { starter: true });
    const extra = await addCreature(db);
    expect((await release(db, starter)).outcome).toBe("starter_protected");

    const last = await addCreature(db, { owner: USER_B });
    expect((await release(db, last, { user: USER_B })).outcome).toBe("last_of_species");

    const postedA = await addCreature(db);
    await db.query("insert into public.dens (domain, biome) values ('held.test', 'swamp')");
    await db.query(
      "insert into public.den_guards (den_domain, creature_id, player_id) values ('held.test', $1, $2)",
      [postedA, USER_A],
    );
    expect((await release(db, postedA)).outcome).toBe("creature_posted");

    expect((await release(db, last)).outcome).toBe("creature_not_found");
    // None of the refused creatures went anywhere.
    const count = await db.query<{ n: number }>(
      "select count(*)::int as n from public.creatures where owner_id = $1",
      [USER_A],
    );
    expect(count.rows[0]?.n).toBe(3);
    expect((await release(db, extra, { biome: "moon" })).outcome).toBe("invalid");
  });

  it("caps releases per UTC day", async () => {
    for (let i = 0; i < 4; i++) {
      await addCreature(db);
    }
    const first = await release(db, await addCreature(db), { dailyCap: 2 });
    expect(first.outcome).toBe("released");
    const second = await release(db, await addCreature(db), { dailyCap: 2 });
    expect(second.outcome).toBe("released");
    // Still plenty of bognewts left, but the day's cap is spent.
    const capped = await release(db, await addCreature(db), { dailyCap: 2 });
    expect(capped.outcome).toBe("release_cap");
    expect(Date.parse(capped.retry_at as string)).toBe(Date.parse("2027-01-02T00:00:00Z"));
    // The next UTC day works again.
    const tomorrow = await release(db, await addCreature(db), {
      dailyCap: 2,
      now: "2027-01-02T00:05:00Z",
    });
    expect(tomorrow.outcome).toBe("released");
  });

  it("pays nothing for a creature caught today and still releases it", async () => {
    const today = await addCreature(db, { ownedHoursAgo: 1 });
    await addCreature(db);
    await seedPulse(db);
    const result = await release(db, today);
    expect(result).toMatchObject({ outcome: "released", shells_awarded: 0, shells: 0 });
    const left = await db.query<{ id: string }>("select id from public.creatures where id = $1", [
      today,
    ]);
    expect(left.rows).toHaveLength(0);
  });

  it("counts one abundance raise per player per biome per pulse hour", async () => {
    const first = await addCreature(db);
    const second = await addCreature(db);
    await addCreature(db);
    await seedPulse(db);
    expect(await release(db, first)).toMatchObject({
      abundance_before: 1000,
      abundance_after: 1120,
    });
    expect(await release(db, second)).toMatchObject({
      abundance_before: 1120,
      abundance_after: 1120,
    });
    expect((await pulseAbundance(db)).swamp?.bognewt).toBe(1120);
  });

  it("keeps the table and function service-role only", async () => {
    const rls = await db.query<{ relrowsecurity: boolean }>(
      "select relrowsecurity from pg_class where relname = 'creature_releases'",
    );
    expect(rls.rows[0]?.relrowsecurity).toBe(true);
    const fn = await db.query<{ role: string; allowed: boolean }>(
      `select r.role, has_function_privilege(r.role, 'public.release_creature(uuid,uuid,text,timestamptz,int,int,int)', 'execute') as allowed
         from (values ('anon'), ('authenticated'), ('service_role')) as r(role)`,
    );
    for (const row of fn.rows) {
      expect(row.allowed, `execute for ${row.role}`).toBe(row.role === "service_role");
    }
    const table = await db.query<{ role: string; allowed: boolean }>(
      `select r.role, has_table_privilege(r.role, 'public.creature_releases', 'select') as allowed
         from (values ('anon'), ('authenticated'), ('service_role')) as r(role)`,
    );
    for (const row of table.rows) {
      expect(row.allowed, `select for ${row.role}`).toBe(row.role === "service_role");
    }
  });
});
