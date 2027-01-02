import type { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { applyMigrationFile, createProfile, createTestDb, createUser } from "./helpers";

// Migration 0152 (ADR-0586, board task #71): display names are generated, not
// taken from the OAuth provider. profiles.free_rename_used backs the one free
// rename; signup_profile de-duplicates a generated name instead of storing a
// second copy of it.

const USER = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const THIRD = "33333333-3333-4333-8333-333333333333";
const FOURTH = "44444444-4444-4444-8444-444444444444";

type Json = Record<string, unknown>;

async function call(db: PGlite, sql: string, params: unknown[]): Promise<Json> {
  const res = await db.query<{ r: Json }>(`select ${sql} as r`, params);
  return res.rows[0]?.r as Json;
}

function profileOf(result: Json): Json {
  return result.profile as Json;
}

describe("migration 0152 display names (ADR-0586)", () => {
  let db: PGlite;

  beforeEach(async () => {
    db = await createTestDb();
  });

  afterEach(async () => {
    await db.close();
  });

  it("signup stores the generated name and leaves the free rename unused", async () => {
    await createUser(db, USER);
    const result = await call(db, "public.signup_profile($1, $2)", [USER, "Amber Wren"]);
    expect(profileOf(result).display_name).toBe("Amber Wren");
    expect(profileOf(result).free_rename_used).toBe(false);
  });

  it("signup never stores a second copy of a taken generated name", async () => {
    await createProfile(db, OTHER, "Amber Wren");
    await createUser(db, USER);
    const result = await call(db, "public.signup_profile($1, $2)", [USER, "amber wren"]);
    expect(profileOf(result).display_name).toBe("amber wren 2");
    // Idempotent: signing up again returns the same profile, name unchanged.
    const again = await call(db, "public.signup_profile($1, $2)", [USER, "Fern Keeper"]);
    expect(profileOf(again).display_name).toBe("amber wren 2");
  });

  it("free_rename renames once, then refuses", async () => {
    await createProfile(db, USER, "Amber Wren");
    const renamed = await call(db, "public.free_rename($1, $2)", [USER, "  Moss   Runner "]);
    expect(renamed.outcome).toBe("renamed");
    expect(profileOf(renamed).display_name).toBe("Moss Runner");
    expect(profileOf(renamed).free_rename_used).toBe(true);

    const second = await call(db, "public.free_rename($1, $2)", [USER, "Other Name"]);
    expect(second.outcome).toBe("free_rename_used");
    const row = await db.query<{ display_name: string }>(
      "select display_name from public.profiles where id = $1",
      [USER],
    );
    expect(row.rows[0]?.display_name).toBe("Moss Runner");
  });

  it("free_rename refuses taken and invalid names without spending the rename", async () => {
    await createProfile(db, USER, "Amber Wren");
    await createProfile(db, OTHER, "Fern Keeper");
    expect((await call(db, "public.free_rename($1, $2)", [USER, "fern keeper"])).outcome).toBe(
      "trainer_name_taken",
    );
    expect((await call(db, "public.free_rename($1, $2)", [USER, "x".repeat(21)])).outcome).toBe(
      "invalid_trainer_name",
    );
    expect((await call(db, "public.free_rename($1, $2)", [USER, "Bad<Name"])).outcome).toBe(
      "invalid_trainer_name",
    );
    const ok = await call(db, "public.free_rename($1, $2)", [USER, "Still Free"]);
    expect(ok.outcome).toBe("renamed");
  });

  it("free_rename needs a profile", async () => {
    await createUser(db, THIRD);
    expect((await call(db, "public.free_rename($1, $2)", [THIRD, "Early Name"])).outcome).toBe(
      "profile_missing",
    );
  });

  it("existing profiles (seeded before 0152) also get the one free rename", async () => {
    const old = await createTestDb({ before: "0152" });
    try {
      await createProfile(old, USER, "Real Person Name");
      await applyMigrationFile(old, "0152_display_names.sql");
      const renamed = await call(old, "public.free_rename($1, $2)", [USER, "Amber Wren"]);
      expect(renamed.outcome).toBe("renamed");
      expect(profileOf(renamed).display_name).toBe("Amber Wren");
    } finally {
      await old.close();
    }
  });

  it("backfill resets seeded provider names, keeps the free rename, spares Trader renames", async () => {
    const old = await createTestDb({ before: "0152" });
    try {
      // Prod auth.users carries the provider metadata the old signup read.
      await old.exec("alter table auth.users add column raw_user_meta_data jsonb");
      const seed = async (id: string, metadata: unknown, displayName: string) => {
        await old.query("insert into auth.users (id, raw_user_meta_data) values ($1, $2::jsonb)", [
          id,
          JSON.stringify(metadata),
        ]);
        await old.query("insert into public.profiles (id, display_name) values ($1, $2)", [
          id,
          displayName,
        ]);
      };
      // Seeded from the provider name, exactly as the old cleanName stored it.
      await seed(USER, { full_name: "Grace Hopper" }, "Grace Hopper");
      // Provider name changed after signup: the stored name matches nothing
      // in the metadata any more, and must still not stay public.
      await seed(OTHER, { full_name: "New Provider Name" }, "Old Provider Name");
      // Trader-bought names are the player's own choice: untouched, even one
      // that collides with a reset target (the reset de-duplicates around it).
      const traderRename = async (id: string, requestId: string, name: string) => {
        await createProfile(old, id, "Seeded Name");
        await old.query("update public.profiles set shells = 1000 where id = $1", [id]);
        const bought = await call(
          old,
          "public.trade_buy($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::timestamptz)",
          [
            id,
            requestId,
            "rename",
            "rename",
            100,
            null,
            null,
            null,
            name,
            0,
            "2027-01-01T12:00:00Z",
          ],
        );
        expect(bought.outcome).toBe("purchased");
      };
      await traderRename(THIRD, "req-rename-third", "Chosen Name");
      await traderRename(FOURTH, "req-rename-fourth", "Trainer 111111");

      await applyMigrationFile(old, "0152_display_names.sql");
      const rows = async () => {
        const res = await old.query<{ id: string; display_name: string; free: boolean }>(
          "select id, display_name, free_rename_used as free from public.profiles order by id",
        );
        return Object.fromEntries(res.rows.map((r) => [r.id, r]));
      };
      let byId = await rows();
      expect(byId[USER]?.display_name).toBe("Trainer 111111 2");
      expect(byId[USER]?.free).toBe(false);
      expect(byId[OTHER]?.display_name).toBe("Trainer 222222");
      expect(byId[OTHER]?.free).toBe(false);
      expect(byId[THIRD]?.display_name).toBe("Chosen Name");
      expect(byId[FOURTH]?.display_name).toBe("Trainer 111111");

      // Safe to run twice: reset rows no longer match, nothing moves.
      await applyMigrationFile(old, "0152_display_names.sql");
      byId = await rows();
      expect(byId[USER]?.display_name).toBe("Trainer 111111 2");
      expect(byId[OTHER]?.display_name).toBe("Trainer 222222");

      // The free rename is still there after the reset, and a later re-run
      // never clobbers the name the player picked with it.
      const renamed = await call(old, "public.free_rename($1, $2)", [USER, "Amber Wren"]);
      expect(renamed.outcome).toBe("renamed");
      await applyMigrationFile(old, "0152_display_names.sql");
      byId = await rows();
      expect(byId[USER]?.display_name).toBe("Amber Wren");
    } finally {
      await old.close();
    }
  });

  it("client roles cannot execute free_rename", async () => {
    const res = await db.query<{ anon: boolean; authenticated: boolean; service: boolean }>(
      `select has_function_privilege('anon', 'public.free_rename(uuid, text)', 'execute') as anon,
              has_function_privilege('authenticated', 'public.free_rename(uuid, text)', 'execute') as authenticated,
              has_function_privilege('service_role', 'public.free_rename(uuid, text)', 'execute') as service`,
    );
    expect(res.rows[0]).toEqual({ anon: false, authenticated: false, service: true });
  });
});
