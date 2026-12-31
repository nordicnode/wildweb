import type { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { applyMigrationFile, createProfile, createTestDb, STATS } from "./helpers";

// Migration 0026 (ADR-0117): creatures.orders and set_creature_orders.

const USER = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";

async function insertCreature(db: PGlite, owner: string): Promise<string> {
  const res = await db.query<{ id: string }>(
    "insert into public.creatures (owner_id, species_id, stats) values ($1, 'bognewt', $2::jsonb) returning id",
    [owner, STATS],
  );
  return res.rows[0]?.id as string;
}

async function setOrders(
  db: PGlite,
  user: string,
  id: string,
  orders: unknown,
): Promise<{ outcome: string; creature?: { id: string; orders: unknown } }> {
  const res = await db.query<{
    r: { outcome: string; creature?: { id: string; orders: unknown } };
  }>("select public.set_creature_orders($1, $2, $3::jsonb) as r", [
    user,
    id,
    orders === null ? null : JSON.stringify(orders),
  ]);
  return res.rows[0]?.r as { outcome: string; creature?: { id: string; orders: unknown } };
}

describe("migration 0026 (ADR-0117)", () => {
  let db: PGlite;

  beforeEach(async () => {
    db = await createTestDb();
  });

  afterEach(async () => {
    await db.close();
  });

  it("adds creatures.orders defaulting to an empty rules document", async () => {
    await createProfile(db, USER);
    const creatureId = await insertCreature(db, USER);
    const row = await db.query<{ orders: unknown }>(
      "select orders from public.creatures where id = $1",
      [creatureId],
    );
    expect(row.rows[0]?.orders).toEqual({ rules: [] });
  });

  it("rejects malformed orders documents at the table", async () => {
    await createProfile(db, USER);
    const creatureId = await insertCreature(db, USER);
    const bad = [
      "{}",
      "[]",
      '"orders"',
      JSON.stringify({ rules: "no" }),
      JSON.stringify({ rules: [{ do: "tackle" }], extra: true }),
      JSON.stringify({ rules: [], overexert: "always" }),
      JSON.stringify({ rules: [1] }),
      JSON.stringify({ rules: Array.from({ length: 8 }, () => ({ do: "tackle" })) }),
      JSON.stringify({
        rules: [
          {
            if: Array.from({ length: 60 }, () => ({ "self.firstTurn": true })),
            do: "tackle",
          },
        ],
      }),
    ];
    for (const value of bad) {
      await expect(
        db.query("update public.creatures set orders = $2::jsonb where id = $1", [
          creatureId,
          value,
        ]),
      ).rejects.toThrow(/creatures_orders_shape/);
    }
    const good = {
      overexert: "never",
      rules: [
        { if: [{ "self.hp.below": 25 }], do: "withdraw" },
        { do: "tackle", target: "foe.lowestHp" },
      ],
    };
    await expect(
      db.query("update public.creatures set orders = $2::jsonb where id = $1", [
        creatureId,
        JSON.stringify(good),
      ]),
    ).resolves.toBeDefined();
  });

  it("backfills existing creatures with automatic (empty) orders", async () => {
    await db.close();
    db = await createTestDb({ before: "0026" });
    await createProfile(db, USER);
    const creatureId = await insertCreature(db, USER);
    await applyMigrationFile(db, "0026_battle_v2_orders.sql");
    const row = await db.query<{ orders: unknown }>(
      "select orders from public.creatures where id = $1",
      [creatureId],
    );
    expect(row.rows[0]?.orders).toEqual({ rules: [] });
  });

  it("sets, replaces and clears orders for the owner's creature", async () => {
    await createProfile(db, USER);
    await createProfile(db, OTHER);
    const mine = await insertCreature(db, USER);
    const theirs = await insertCreature(db, OTHER);

    const first = {
      rules: [
        { if: [{ "partner.hp.below": 50 }], do: "patch", target: "partner" },
        { do: "tackle", target: "foe.lowestHp" },
      ],
    };
    const updated = await setOrders(db, USER, mine, first);
    expect(updated.outcome).toBe("updated");
    expect(updated.creature?.orders).toEqual(first);

    const replaced = await setOrders(db, USER, mine, {
      overexert: "if-ko",
      rules: [{ do: "brace" }],
    });
    expect(replaced.outcome).toBe("updated");
    expect(replaced.creature?.orders).toEqual({
      overexert: "if-ko",
      rules: [{ do: "brace" }],
    });

    const cleared = await setOrders(db, USER, mine, { rules: [] });
    expect(cleared.outcome).toBe("updated");
    expect(cleared.creature?.orders).toEqual({ rules: [] });

    expect((await setOrders(db, USER, theirs, first)).outcome).toBe("creature_not_found");
    expect((await setOrders(db, OTHER, theirs, first)).outcome).toBe("updated");
    expect((await setOrders(db, USER, mine, { nope: true })).outcome).toBe("invalid_orders");
    expect((await setOrders(db, USER, mine, null)).outcome).toBe("invalid_orders");
    expect((await setOrders(db, USER, "33333333-3333-4333-8333-333333333333", first)).outcome).toBe(
      "creature_not_found",
    );
  });
});
