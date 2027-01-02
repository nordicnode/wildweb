import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";

const migrationsDir = fileURLToPath(new URL("../migrations/", import.meta.url));

/** Applies every migration, or only those whose file name sorts before `before`. */
export async function applyMigrations(db: PGlite, before?: string): Promise<string[]> {
  const files = (await readdir(migrationsDir))
    .filter((f) => f.endsWith(".sql"))
    .filter((f) => before === undefined || f < before)
    .sort();
  if (files.length === 0) {
    throw new Error(`no migrations found in ${migrationsDir}`);
  }
  for (const file of files) {
    const sql = await readFile(join(migrationsDir, file), "utf8");
    await db.exec(sql);
  }
  return files;
}

/** Applies one migration file by name, e.g. after seeding data an older schema allowed. */
export async function applyMigrationFile(db: PGlite, file: string): Promise<void> {
  await db.exec(await readFile(join(migrationsDir, file), "utf8"));
}

/**
 * A fresh in-process Postgres with the Supabase auth stubs the migration expects.
 * `before` stops short of a migration (file name prefix), to test what it does to old data.
 */
const templateCache = new Map<string, Promise<Blob>>();

async function templateSnapshot(before?: string): Promise<Blob> {
  const key = before ?? "";
  let cached = templateCache.get(key);
  if (!cached) {
    cached = (async () => {
      const db = await buildTestDb(before);
      const snapshot = await db.dumpDataDir("none");
      await db.close();
      return snapshot;
    })();
    templateCache.set(key, cached);
  }
  return cached;
}

export async function createTestDb(options: { before?: string } = {}): Promise<PGlite> {
  // Build the migrated template once per worker, then clone it per test:
  // replaying every migration in every beforeEach dominated CI time.
  const snapshot = await templateSnapshot(options.before);
  return new PGlite({ extensions: { pgcrypto }, loadDataDir: snapshot });
}

async function buildTestDb(before?: string): Promise<PGlite> {
  // pgcrypto lives in the `extensions` schema on Supabase (gen_random_bytes, 0009).
  const db = new PGlite({ extensions: { pgcrypto } });
  await db.exec(`
    create schema extensions;
    create role anon nologin;
    create role authenticated nologin;
    create role service_role nologin bypassrls;
    create schema auth;
    create table auth.users (id uuid primary key);
  `);
  // Supabase ships with default privileges that grant all on new public
  // tables to anon/authenticated; mirror that so the migration's revokes are
  // what actually close direct client access.
  await db.exec(`
    grant usage on schema public to anon, authenticated, service_role;
    alter default privileges in schema public
      grant all on tables to anon, authenticated, service_role;
    alter default privileges in schema public
      grant all on sequences to anon, authenticated, service_role;
    alter default privileges in schema public
      grant all on functions to anon, authenticated, service_role;
  `);
  await applyMigrations(db, before);
  return db;
}

export async function createUser(db: PGlite, id: string): Promise<void> {
  await db.query("insert into auth.users (id) values ($1)", [id]);
}

export async function createProfile(db: PGlite, id: string, displayName = "Tester"): Promise<void> {
  await createUser(db, id);
  await db.query("insert into public.profiles (id, display_name) values ($1, $2)", [
    id,
    displayName,
  ]);
}

export const STATS = JSON.stringify({ vigor: 3, bite: 2, guard: 2, wits: 1 });
