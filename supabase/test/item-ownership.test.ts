import type { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { applyMigrationFile, createProfile, createTestDb, createUser, STATS } from "./helpers";

// Migration 0048 (ADR-0150): owned held items — player_items, grant_item and
// the ownership check in set_creature_item.

const USER = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const STRANGER = "33333333-3333-4333-8333-333333333333";

async function insertCreature(db: PGlite, owner: string, heldItem: string | null = null) {
  const res = await db.query<{ id: string }>(
    `insert into public.creatures (owner_id, species_id, stats, held_item)
     values ($1, 'bognewt', $2::jsonb, $3) returning id`,
    [owner, STATS, heldItem],
  );
  return res.rows[0]?.id as string;
}

async function setItem(db: PGlite, user: string, id: string, item: string | null) {
  const res = await db.query<{
    r: { outcome: string; creature?: { id: string; held_item: string | null } };
  }>("select public.set_creature_item($1, $2, $3::text) as r", [user, id, item]);
  return res.rows[0]?.r as { outcome: string; creature?: { id: string; held_item: string | null } };
}

async function grant(db: PGlite, user: string, item: string, quantity = 1) {
  const res = await db.query<{
    r: { outcome: string; item_id?: string; quantity?: number };
  }>("select public.grant_item($1, $2, $3) as r", [user, item, quantity]);
  return res.rows[0]?.r as { outcome: string; item_id?: string; quantity?: number };
}

async function inventory(db: PGlite, user: string) {
  const res = await db.query<{ item_id: string; quantity: number }>(
    "select item_id, quantity from public.player_items where user_id = $1 order by item_id",
    [user],
  );
  return res.rows;
}

describe("migration 0048 (ADR-0150)", () => {
  let db: PGlite;

  beforeEach(async () => {
    db = await createTestDb();
  });

  afterEach(async () => {
    await db.close();
  });

  it("gives every existing profile the starter item and keeps the items already held", async () => {
    await db.close();
    db = await createTestDb({ before: "0048" });
    await createProfile(db, USER);
    await createProfile(db, OTHER);
    await insertCreature(db, USER, "storm-totem");
    await applyMigrationFile(db, "0048_item_ownership.sql");

    expect(await inventory(db, USER)).toEqual([
      { item_id: "berry-pouch", quantity: 1 },
      { item_id: "storm-totem", quantity: 1 },
    ]);
    expect(await inventory(db, OTHER)).toEqual([{ item_id: "berry-pouch", quantity: 1 }]);
  });

  it("gives every new profile the starter item on signup, exactly once", async () => {
    await createUser(db, USER);
    const res = await db.query<{ r: { profile: { id: string } } }>(
      "select public.signup_profile($1, 'Ada') as r",
      [USER],
    );
    expect(res.rows[0]?.r.profile.id).toBe(USER);
    await db.query("select public.signup_profile($1, 'Ada') as r", [USER]);
    expect(await inventory(db, USER)).toEqual([{ item_id: "berry-pouch", quantity: 1 }]);
  });

  it("equips only an item the player owns and leaves the creature alone when refused", async () => {
    await createProfile(db, USER);
    await createProfile(db, OTHER);
    const mine = await insertCreature(db, USER);
    const theirs = await insertCreature(db, OTHER);

    const notOwned = await setItem(db, USER, mine, "storm-totem");
    expect(notOwned.outcome).toBe("item_not_owned");
    const unchanged = await db.query<{ held_item: string | null }>(
      "select held_item from public.creatures where id = $1",
      [mine],
    );
    expect(unchanged.rows[0]?.held_item).toBeNull();

    const starter = await setItem(db, USER, mine, "berry-pouch");
    expect(starter.outcome).toBe("updated");
    expect(starter.creature?.held_item).toBe("berry-pouch");

    const granted = await grant(db, USER, "storm-totem");
    expect(granted).toEqual({ outcome: "granted", item_id: "storm-totem", quantity: 1 });
    const owned = await setItem(db, USER, mine, "storm-totem");
    expect(owned.outcome).toBe("updated");
    expect(owned.creature?.held_item).toBe("storm-totem");

    const foreign = await setItem(db, USER, theirs, "berry-pouch");
    expect(foreign.outcome).toBe("creature_not_found");

    const cleared = await setItem(db, USER, mine, null);
    expect(cleared.outcome).toBe("updated");
    expect(cleared.creature?.held_item).toBeNull();
  });

  it("stacks grants up to 99 and refuses bad ids, quantities and missing profiles", async () => {
    await createProfile(db, USER);
    expect(await grant(db, USER, "shell-bell")).toEqual({
      outcome: "granted",
      item_id: "shell-bell",
      quantity: 1,
    });
    expect(await grant(db, USER, "shell-bell", 4)).toEqual({
      outcome: "granted",
      item_id: "shell-bell",
      quantity: 5,
    });
    expect(await grant(db, USER, "shell-bell", 99)).toEqual({
      outcome: "granted",
      item_id: "shell-bell",
      quantity: 99,
    });

    for (const bad of ["", "Storm-Totem", "storm totem", "a".repeat(40)]) {
      expect((await grant(db, USER, bad)).outcome, bad).toBe("invalid_item");
    }
    expect((await grant(db, USER, "shell-bell", 0)).outcome).toBe("invalid_quantity");
    expect((await grant(db, USER, "shell-bell", 100)).outcome).toBe("invalid_quantity");
    expect((await grant(db, STRANGER, "shell-bell")).outcome).toBe("profile_missing");
  });

  it("keeps player_items and its RPCs service_role only", async () => {
    const table = await db.query<{ anon: boolean; auth: boolean; svc: boolean }>(
      `select has_table_privilege('anon', 'public.player_items', 'select') as anon,
              has_table_privilege('authenticated', 'public.player_items', 'select') as auth,
              has_table_privilege('service_role', 'public.player_items', 'select') as svc`,
    );
    expect(table.rows[0]).toEqual({ anon: false, auth: false, svc: true });
    const fn = await db.query<{ grant_svc: boolean; grant_anon: boolean; set_svc: boolean }>(
      `select has_function_privilege('service_role', 'public.grant_item(uuid, text, int)', 'execute') as grant_svc,
              has_function_privilege('anon', 'public.grant_item(uuid, text, int)', 'execute') as grant_anon,
              has_function_privilege('service_role', 'public.set_creature_item(uuid, uuid, text)', 'execute') as set_svc`,
    );
    expect(fn.rows[0]).toEqual({ grant_svc: true, grant_anon: false, set_svc: true });
  });
});
