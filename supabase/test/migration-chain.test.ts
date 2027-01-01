import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
import { describe, expect, it } from "vitest";

const migrationsDir = fileURLToPath(new URL("../migrations/", import.meta.url));

/**
 * The deploy-order proof (deploy readiness): apply every migration file on main,
 * one by one, in the same file-name order Hark applies them to the live Supabase
 * project. A failure names the file that broke so the report is exact.
 */
describe("migration chain", () => {
  it("applies every migration file in file-name order on a fresh database", async () => {
    const files = (await readdir(migrationsDir)).filter((f) => f.endsWith(".sql")).sort();
    expect(files.length).toBeGreaterThan(0);

    const db = new PGlite({ extensions: { pgcrypto } });
    try {
      await db.exec(`
        create schema extensions;
        create role anon nologin;
        create role authenticated nologin;
        create role service_role nologin bypassrls;
        create schema auth;
        create table auth.users (id uuid primary key);
        grant usage on schema public to anon, authenticated, service_role;
        alter default privileges in schema public
          grant all on tables to anon, authenticated, service_role;
        alter default privileges in schema public
          grant all on sequences to anon, authenticated, service_role;
        alter default privileges in schema public
          grant all on functions to anon, authenticated, service_role;
      `);

      const applied: string[] = [];
      for (const file of files) {
        const sql = await readFile(join(migrationsDir, file), "utf8");
        try {
          await db.exec(sql);
        } catch (error) {
          const reason = error instanceof Error ? error.message : String(error);
          throw new Error(
            `migration ${file} failed after ${applied.length} applied (${applied.at(-1) ?? "none"} last): ${reason}`,
          );
        }
        applied.push(file);
      }

      // Every file on main ran, in file-name order, exactly once.
      expect(applied).toEqual(files);
      const numbers = files.map((f) => Number(f.slice(0, 4)));
      expect(numbers).toEqual([...numbers].sort((a, b) => a - b));
      expect(new Set(numbers).size).toBe(numbers.length);

      // The end state is the one the Worker expects: the newest shared SQL
      // functions and tables exist after the last file.
      const tables = await db.query<{ tablename: string }>(
        "select tablename from pg_tables where schemaname = 'public'",
      );
      expect(tables.rows.map((r) => r.tablename)).toContain("player_dex_tiers");
      expect(tables.rows.map((r) => r.tablename)).toContain("biome_control");
      expect(tables.rows.map((r) => r.tablename)).toContain("activity_events");
      const fns = await db.query<{ proname: string }>(
        "select proname from pg_proc where pronamespace = 'public'::regnamespace",
      );
      const names = new Set(fns.rows.map((r) => r.proname));
      for (const fn of [
        "world_tick",
        "challenge_apply",
        "den_snapshot_capped",
        "biome_control_tally",
      ]) {
        expect(names.has(fn), `missing function after the chain: ${fn}`).toBe(true);
      }
    } finally {
      await db.close();
    }
  }, 120_000);
});
