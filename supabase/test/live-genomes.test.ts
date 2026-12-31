import type { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createProfile, createTestDb, STATS } from "./helpers";

// Migration 0012 (ADR-0038): creatures.genome and attempt_catch(p_genome).

const USER = "11111111-1111-4111-8111-111111111111";
const T0 = "2027-01-01T12:10:00Z";
const SLOT = "2027-01-01T12:00:00Z";

const GENOME = {
  v: 1,
  body: "echo-bat",
  head: "echo-bat",
  crest: "echo-bat",
  wings: "echo-bat",
  tail: null,
  frontLimbs: null,
  backLimbs: "echo-bat",
  eyes: "glow",
  palette: ["echo-bat.p", "echo-bat.s", "echo-bat.a"],
  hue: 0,
  pattern: "none",
  size: 1,
  shiny: false,
  mutations: [],
};

interface CatchRow {
  outcome: string;
  creature?: { id: string; species_id: string; genome: unknown } | null;
}

async function attempt(
  db: PGlite,
  options: { species?: string; genome?: unknown; slot?: string; legacy?: boolean } = {},
): Promise<CatchRow> {
  const args = [
    USER,
    "wilds:caverns:1234",
    options.slot ?? SLOT,
    options.species ?? "echo-bat",
    "common",
    true,
    STATS,
    1,
    T0,
    30,
    200,
  ];
  if (options.legacy) {
    // A Worker from before 0012 calls the 11-argument form.
    const res = await db.query<{ result: CatchRow }>(
      `select public.attempt_catch($1, $2, $3::timestamptz, $4, $5, $6, $7::jsonb, $8, $9::timestamptz, $10, $11) as result`,
      args,
    );
    return res.rows[0]?.result as CatchRow;
  }
  const res = await db.query<{ result: CatchRow }>(
    `select public.attempt_catch($1, $2, $3::timestamptz, $4, $5, $6, $7::jsonb, $8, $9::timestamptz, $10, $11, $12::jsonb) as result`,
    [...args, options.genome === undefined ? null : JSON.stringify(options.genome)],
  );
  return res.rows[0]?.result as CatchRow;
}

describe("live genomes (0012)", () => {
  let db: PGlite;

  beforeEach(async () => {
    db = await createTestDb();
    await createProfile(db, USER);
    await db.query("update public.profiles set energy_updated_at = $2 where id = $1", [USER, T0]);
  });

  afterEach(async () => {
    await db.close();
  });

  it("adds a nullable genome column; existing and founder creatures keep null", async () => {
    const col = await db.query<{ is_nullable: string; data_type: string }>(
      `select is_nullable, data_type from information_schema.columns
        where table_schema = 'public' and table_name = 'creatures' and column_name = 'genome'`,
    );
    expect(col.rows).toEqual([{ is_nullable: "YES", data_type: "jsonb" }]);
    const founder = await attempt(db, { species: "glowmoth", legacy: true });
    expect(founder.outcome).toBe("caught");
    expect(founder.creature).toMatchObject({ species_id: "glowmoth", genome: null });
  });

  it("stores the genome the Worker passes on a catch and records the dex by species", async () => {
    const result = await attempt(db, { genome: GENOME });
    expect(result.outcome).toBe("caught");
    expect(result.creature?.genome).toEqual(GENOME);
    const stored = await db.query<{ genome: unknown; species_id: string }>(
      "select genome, species_id from public.creatures where owner_id = $1",
      [USER],
    );
    expect(stored.rows).toEqual([{ genome: GENOME, species_id: "echo-bat" }]);
    const dex = await db.query("select * from public.player_dex_list($1)", [USER]);
    expect(dex.rows).toEqual([
      expect.objectContaining({ species_id: "echo-bat", times_seen: 1, times_caught: 1, owned: 1 }),
    ]);
  });

  it("refuses a genome whose body is not the creature's species, or of the wrong shape", async () => {
    await expect(attempt(db, { species: "glowmoth", genome: GENOME })).rejects.toThrow(
      /creatures_genome_shape/,
    );
    await expect(attempt(db, { genome: { ...GENOME, v: 2 } })).rejects.toThrow(
      /creatures_genome_shape/,
    );
    await expect(attempt(db, { genome: [GENOME] })).rejects.toThrow(/creatures_genome_shape/);
    await expect(attempt(db, { genome: { ...GENOME, junk: "x".repeat(2000) } })).rejects.toThrow(
      /creatures_genome_shape/,
    );
    // The failed inserts rolled back: nothing stored, no energy spent, no attempt recorded.
    const n = await db.query<{ n: number }>("select count(*)::int as n from public.creatures");
    expect(n.rows[0]?.n).toBe(0);
    const attempts = await db.query<{ n: number }>(
      "select count(*)::int as n from public.encounter_attempts",
    );
    expect(attempts.rows[0]?.n).toBe(0);
  });

  it("keeps a single attempt_catch for PostgREST, executable by service_role only", async () => {
    const fns = await db.query<{ args: string }>(
      `select pg_get_function_identity_arguments(p.oid) as args
         from pg_proc p where p.proname = 'attempt_catch'`,
    );
    expect(fns.rows).toHaveLength(1);
    expect(fns.rows[0]?.args).toContain("p_genome jsonb");
    const grants = await db.query<{ grantee: string }>(
      `select grantee from information_schema.routine_privileges
        where routine_name = 'attempt_catch' and privilege_type = 'EXECUTE'
        order by grantee`,
    );
    const grantees = grants.rows.map((row) => row.grantee);
    expect(grantees).toContain("service_role");
    expect(grantees).not.toContain("anon");
    expect(grantees).not.toContain("authenticated");
  });
});
