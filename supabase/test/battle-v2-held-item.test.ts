import type { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { applyMigrationFile, createProfile, createTestDb, STATS } from "./helpers";

// Migration 0025 (ADR-0116): creatures.held_item and set_creature_item.

const USER = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";

async function insertCreature(db: PGlite, owner: string): Promise<string> {
  const res = await db.query<{ id: string }>(
    "insert into public.creatures (owner_id, species_id, stats) values ($1, 'bognewt', $2::jsonb) returning id",
    [owner, STATS],
  );
  return res.rows[0]?.id as string;
}

async function setItem(
  db: PGlite,
  user: string,
  id: string,
  item: string | null,
): Promise<{ outcome: string; creature?: { id: string; held_item: string | null } }> {
  const res = await db.query<{
    r: { outcome: string; creature?: { id: string; held_item: string | null } };
  }>("select public.set_creature_item($1, $2, $3::text) as r", [user, id, item]);
  return res.rows[0]?.r as { outcome: string; creature?: { id: string; held_item: string | null } };
}

describe("migration 0025 (ADR-0116)", () => {
  let db: PGlite;

  beforeEach(async () => {
    db = await createTestDb();
  });

  afterEach(async () => {
    await db.close();
  });

  it("adds creatures.held_item defaulting to null", async () => {
    await createProfile(db, USER);
    const creatureId = await insertCreature(db, USER);
    const row = await db.query<{ held_item: string | null }>(
      "select held_item from public.creatures where id = $1",
      [creatureId],
    );
    expect(row.rows[0]?.held_item).toBeNull();
  });

  it("rejects malformed held item ids at the table", async () => {
    await createProfile(db, USER);
    const creatureId = await insertCreature(db, USER);
    for (const bad of ["", "Storm-Totem", "storm totem", "storm_totem", "a".repeat(40)]) {
      await expect(
        db.query("update public.creatures set held_item = $2 where id = $1", [creatureId, bad]),
      ).rejects.toThrow(/creatures_held_item_shape/);
    }
    await expect(
      db.query("update public.creatures set held_item = $2 where id = $1", [
        creatureId,
        "storm-totem",
      ]),
    ).resolves.toBeDefined();
    await expect(
      db.query("update public.creatures set held_item = null where id = $1", [creatureId]),
    ).resolves.toBeDefined();
  });

  it("backfills existing creatures with no held item", async () => {
    await db.close();
    db = await createTestDb({ before: "0025" });
    await createProfile(db, USER);
    const creatureId = await insertCreature(db, USER);
    await applyMigrationFile(db, "0025_battle_v2_held_item.sql");
    const row = await db.query<{ held_item: string | null }>(
      "select held_item from public.creatures where id = $1",
      [creatureId],
    );
    expect(row.rows[0]?.held_item).toBeNull();
  });

  it("sets and clears an item for the owner's creature and refuses bad input or other owners", async () => {
    await createProfile(db, USER);
    await createProfile(db, OTHER);
    const mine = await insertCreature(db, USER);
    const theirs = await insertCreature(db, OTHER);

    // Item ownership (ADR-0150, migration 0048): the item must be owned first.
    const unowned = await setItem(db, USER, mine, "storm-totem");
    expect(unowned.outcome).toBe("item_not_owned");
    await db.query("select public.grant_item($1, 'storm-totem', 1)", [USER]);

    const ok = await setItem(db, USER, mine, "storm-totem");
    expect(ok.outcome).toBe("updated");
    expect(ok.creature?.held_item).toBe("storm-totem");
    const stored = await db.query<{ held_item: string | null }>(
      "select held_item from public.creatures where id = $1",
      [mine],
    );
    expect(stored.rows[0]?.held_item).toBe("storm-totem");

    const foreign = await setItem(db, USER, theirs, "storm-totem");
    expect(foreign.outcome).toBe("creature_not_found");
    const theirsRow = await db.query<{ held_item: string | null }>(
      "select held_item from public.creatures where id = $1",
      [theirs],
    );
    expect(theirsRow.rows[0]?.held_item).toBeNull();

    for (const bad of ["", "Storm-Totem", "storm totem", "a".repeat(40)]) {
      const refused = await setItem(db, USER, mine, bad);
      expect(refused.outcome, JSON.stringify(bad)).toBe("invalid_item");
    }
    const still = await db.query<{ held_item: string | null }>(
      "select held_item from public.creatures where id = $1",
      [mine],
    );
    expect(still.rows[0]?.held_item).toBe("storm-totem");

    const cleared = await setItem(db, USER, mine, null);
    expect(cleared.outcome).toBe("updated");
    expect(cleared.creature?.held_item).toBeNull();
    const missing = await setItem(db, USER, "33333333-3333-4333-8333-333333333333", null);
    expect(missing.outcome).toBe("creature_not_found");
  });

  it("keeps the RPC service_role only", async () => {
    const priv = await db.query<{ svc: boolean; anon: boolean; auth: boolean }>(
      `select has_function_privilege('service_role', 'public.set_creature_item(uuid, uuid, text)', 'execute') as svc,
              has_function_privilege('anon', 'public.set_creature_item(uuid, uuid, text)', 'execute') as anon,
              has_function_privilege('authenticated', 'public.set_creature_item(uuid, uuid, text)', 'execute') as auth`,
    );
    expect(priv.rows[0]).toEqual({ svc: true, anon: false, auth: false });
  });
});
