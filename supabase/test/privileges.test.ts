import type { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { applyMigrationFile, createTestDb } from "./helpers";

// Security review of the economy wave (ADR-0236). Every database access goes
// through the Worker with the service role (ADR-0004, ADR-0012), so the two
// Supabase client roles must have no privilege anywhere in the public schema:
// no table or view privilege, no function EXECUTE and no sequence USAGE.
// The test database sets Supabase's permissive default privileges, so an
// object created without its own revoke shows up here.
//
// Audit F5 (board task #66, migration 0148): every SECURITY DEFINER function
// pins search_path=public, which is only safe while public, anon and
// authenticated cannot CREATE objects in the public schema. Postgres 15+
// revokes that by default, but nothing in the repo pinned it, so a dashboard
// change on the live project would go unnoticed. 0148 revokes it explicitly.

type Row = { name: string };

async function openRows(db: PGlite, sql: string): Promise<string[]> {
  const res = await db.query<Row>(sql);
  return res.rows.map((row) => row.name);
}

describe("schema privileges (ADR-0236)", () => {
  let db: PGlite;

  beforeEach(async () => {
    db = await createTestDb();
  });

  afterEach(async () => {
    await db.close();
  });

  it("gives anon and authenticated no read or write on any table or view", async () => {
    const open = await openRows(
      db,
      `select c.relname as name
         from pg_class c
         join pg_namespace n on n.oid = c.relnamespace
         cross join (values ('anon'), ('authenticated')) as r(role_name)
         cross join (values ('SELECT'), ('INSERT'), ('UPDATE'), ('DELETE'),
                            ('TRUNCATE'), ('REFERENCES'), ('TRIGGER')) as p(privilege)
        where n.nspname = 'public'
          and c.relkind in ('r', 'p', 'v', 'm')
          and has_table_privilege(r.role_name, c.oid, p.privilege)
        order by c.relname, r.role_name, p.privilege`,
    );
    expect(open).toEqual([]);
  });

  it("gives anon and authenticated no privilege on any sequence", async () => {
    const open = await openRows(
      db,
      `select c.relname as name
         from pg_class c
         join pg_namespace n on n.oid = c.relnamespace
         cross join (values ('anon'), ('authenticated')) as r(role_name)
         cross join (values ('USAGE'), ('SELECT'), ('UPDATE')) as p(privilege)
        where n.nspname = 'public'
          and c.relkind = 'S'
          and has_sequence_privilege(r.role_name, c.oid, p.privilege)
        order by c.relname, r.role_name, p.privilege`,
    );
    expect(open).toEqual([]);
  });

  it("keeps CREATE on the public schema away from public, anon and authenticated", async () => {
    const res = await db.query<{ pub: boolean; anon: boolean; authenticated: boolean }>(
      `select has_schema_privilege('public', 'public', 'CREATE') as pub,
              has_schema_privilege('anon', 'public', 'CREATE') as anon,
              has_schema_privilege('authenticated', 'public', 'CREATE') as authenticated`,
    );
    expect(res.rows[0]).toEqual({ pub: false, anon: false, authenticated: false });
  });

  it("0148 revokes CREATE on public even after a grant drifts it back (idempotent)", async () => {
    // Start from the schema as it was before 0148, then simulate the live
    // drift F5 worries about: CREATE handed back to every client role.
    const drifted = await createTestDb({ before: "0148" });
    try {
      await drifted.exec("grant create on schema public to public, anon, authenticated");
      const granted = await drifted.query<{ anon: boolean }>(
        "select has_schema_privilege('anon', 'public', 'CREATE') as anon",
      );
      expect(granted.rows[0]?.anon).toBe(true);

      // Applying 0148 twice must be a no-op the second time, not an error.
      await applyMigrationFile(drifted, "0148_revoke_create_public.sql");
      await applyMigrationFile(drifted, "0148_revoke_create_public.sql");

      const res = await drifted.query<{ pub: boolean; anon: boolean; authenticated: boolean }>(
        `select has_schema_privilege('public', 'public', 'CREATE') as pub,
                has_schema_privilege('anon', 'public', 'CREATE') as anon,
                has_schema_privilege('authenticated', 'public', 'CREATE') as authenticated`,
      );
      expect(res.rows[0]).toEqual({ pub: false, anon: false, authenticated: false });
    } finally {
      await drifted.close();
    }
  });

  it("gives anon and authenticated no EXECUTE on any function", async () => {
    const open = await openRows(
      db,
      `select p.oid::regprocedure::text as name
         from pg_proc p
         join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public'
          and (has_function_privilege('anon', p.oid, 'EXECUTE')
               or has_function_privilege('authenticated', p.oid, 'EXECUTE'))
        order by 1`,
    );
    expect(open).toEqual([]);
  });
});
