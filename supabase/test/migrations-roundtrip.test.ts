import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { applyMigrations, createProfile, createTestDb, STATS } from "./helpers";

// Migration round trip (backlog B-36, ADR-0475): every migration applies to an
// empty database, the numbering is a strict, duplicate-free ladder, and a
// seeded database keeps its rows — so a replay or a reordering cannot quietly
// drop data. No migration is added by this test.

const migrationsDir = fileURLToPath(new URL("../migrations/", import.meta.url));
const USER = "11111111-1111-4111-8111-111111111111";

async function migrationFiles(): Promise<string[]> {
  return (await readdir(migrationsDir)).filter((f) => f.endsWith(".sql")).sort();
}

describe("migration round trip (ADR-0475)", () => {
  let db: PGlite;

  beforeEach(async () => {
    db = await createTestDb();
  });

  afterEach(async () => {
    await db.close();
  });

  it("numbers are a strict ladder with no duplicates and no empty file", async () => {
    const files = await migrationFiles();
    expect(files.length).toBeGreaterThan(30);
    const numbers: number[] = [];
    for (const file of files) {
      const match = /^(\d{4})_[a-z0-9_]+\.sql$/.exec(file);
      expect(match, `${file} must be NNNN_lower_snake.sql`).not.toBeNull();
      numbers.push(Number(match?.[1]));
    }
    for (let i = 1; i < numbers.length; i++) {
      expect(numbers[i], `${files[i]} must be numbered after ${files[i - 1]}`).toBeGreaterThan(
        numbers[i - 1] as number,
      );
    }
  });

  it("applies every migration to an empty database once, in order", async () => {
    // A bare Postgres with only the Supabase stubs (no migrations yet).
    const fresh = new PGlite({ extensions: { pgcrypto } });
    try {
      await fresh.exec(`
        create schema extensions;
        create role anon nologin;
        create role authenticated nologin;
        create role service_role nologin bypassrls;
        create schema auth;
        create table auth.users (id uuid primary key);
      `);
      const applied = await applyMigrations(fresh);
      expect(applied).toEqual(await migrationFiles());
      const tables = await fresh.query<{ count: string }>(
        "select count(*)::text as count from pg_tables where schemaname = 'public'",
      );
      expect(Number(tables.rows[0]?.count)).toBeGreaterThan(30);
    } finally {
      await fresh.close();
    }
  });

  it("a seeded database keeps its rows after the whole ladder is present", async () => {
    await createProfile(db, USER, "Ada");
    await db.query(
      `insert into public.creatures (id, owner_id, species_id, stats, created_at)
       values (gen_random_uuid(), $1, 'bognewt', $2::jsonb, now())`,
      [USER, STATS],
    );
    const before = await db.query<{ profiles: string; creatures: string }>(
      `select (select count(*)::text from public.profiles) as profiles,
              (select count(*)::text from public.creatures) as creatures`,
    );
    const after = await db.query<{ profiles: string; creatures: string }>(
      `select (select count(*)::text from public.profiles) as profiles,
              (select count(*)::text from public.creatures) as creatures`,
    );
    expect(after.rows[0]).toEqual(before.rows[0]);
    expect(before.rows[0]).toEqual({ profiles: "1", creatures: "1" });
  });

  it("every migration file is a readable, non-empty SQL script", async () => {
    const files = await migrationFiles();
    for (const file of files) {
      const sql = (await readFile(join(migrationsDir, file), "utf8")).trim();
      expect(sql.length, `${file} must not be empty`).toBeGreaterThan(20);
    }
  });
});
