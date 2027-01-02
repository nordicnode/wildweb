import type { PGlite } from "@electric-sql/pglite";
import { afterEach, describe, expect, it } from "vitest";
import { applyMigrationFile, createProfile, createTestDb } from "./helpers";

// Migration 0157 (ADR-0703, task #161): past buyers of Training Weights are
// refunded the price they paid. The item left the Trader because its TP x2
// progression effect is wired to nothing, so every successful
// item:training-weights trade is credited back once, keyed by the trade's
// (user_id, request_id) in the training_weights_refunds ledger.

const BUYER = "11111111-1111-4111-8111-111111111111";
const REFUSED = "22222222-2222-4222-8222-222222222222";
const NON_BUYER = "33333333-3333-4333-8333-333333333333";
const RICH_BUYER = "44444444-4444-4444-8444-444444444444";
const MIGRATION = "0157_training_weights_refunds.sql";

async function setShells(db: PGlite, user: string, shells: number): Promise<void> {
  await db.query("update public.profiles set shells = $2 where id = $1", [user, shells]);
}

async function shellsOf(db: PGlite, user: string): Promise<number> {
  const res = await db.query<{ shells: number }>(
    "select shells from public.profiles where id = $1",
    [user],
  );
  return Number(res.rows[0]?.shells ?? 0);
}

async function seedTrade(
  db: PGlite,
  user: string,
  requestId: string,
  sku: string,
  price: number,
  outcome: Record<string, unknown>,
): Promise<void> {
  await db.query(
    `insert into public.trades (user_id, request_id, sku, price, outcome)
     values ($1, $2, $3, $4, $5::jsonb)`,
    [user, requestId, sku, price, JSON.stringify(outcome)],
  );
}

describe("migration 0157 training weights refunds (ADR-0703)", () => {
  let db: PGlite;

  afterEach(async () => {
    await db.close();
  });

  it("refunds each successful buyer once, and a re-run pays nothing", async () => {
    db = await createTestDb({ before: "0157" });
    await createProfile(db, BUYER, "Buyer");
    await createProfile(db, REFUSED, "Refused");
    await createProfile(db, NON_BUYER, "Non Buyer");
    await createProfile(db, RICH_BUYER, "Rich Buyer");
    await setShells(db, BUYER, 50);
    await setShells(db, REFUSED, 50);
    await setShells(db, NON_BUYER, 50);
    // Far above grant_shells' 100-Shell single-grant cap: the refund credit
    // must not be clipped by any cap, or part of it would silently vanish.
    await setShells(db, RICH_BUYER, 100_000);

    // Two successful purchases by the same buyer refund per trade row.
    await seedTrade(db, BUYER, "req-weights-1", "item:training-weights", 120, {
      outcome: "purchased",
      kind: "item",
      item_id: "training-weights",
      quantity: 1,
      shells: 0,
      price: 120,
    });
    await seedTrade(db, BUYER, "req-weights-2", "item:training-weights", 120, {
      outcome: "purchased",
      kind: "item",
      item_id: "training-weights",
      quantity: 2,
      shells: 0,
      price: 120,
    });
    await seedTrade(db, RICH_BUYER, "req-weights-3", "item:training-weights", 120, {
      outcome: "purchased",
      kind: "item",
      item_id: "training-weights",
      quantity: 1,
      shells: 100_000,
      price: 120,
    });
    // A failed/refused outcome and a different sku pay nothing.
    await seedTrade(db, REFUSED, "req-weights-4", "item:training-weights", 120, {
      outcome: "insufficient_shells",
      shells: 50,
      price: 120,
    });
    await seedTrade(db, NON_BUYER, "req-other-1", "item:storm-totem", 40, {
      outcome: "purchased",
      kind: "item",
      item_id: "storm-totem",
      quantity: 1,
      shells: 10,
      price: 40,
    });
    // The owned item is kept, not deleted: the refund is for the dead effect.
    await db.query(
      "insert into public.player_items (user_id, item_id, quantity) values ($1, 'training-weights', 2)",
      [BUYER],
    );

    await applyMigrationFile(db, MIGRATION);

    expect(await shellsOf(db, BUYER)).toBe(50 + 240);
    expect(await shellsOf(db, RICH_BUYER)).toBe(100_000 + 120);
    expect(await shellsOf(db, REFUSED)).toBe(50);
    expect(await shellsOf(db, NON_BUYER)).toBe(50);
    const ledger = await db.query<{ user_id: string; request_id: string; shells_refunded: number }>(
      "select user_id, request_id, shells_refunded from public.training_weights_refunds order by request_id",
    );
    expect(ledger.rows.map((r) => [r.user_id, r.request_id, Number(r.shells_refunded)])).toEqual([
      [BUYER, "req-weights-1", 120],
      [BUYER, "req-weights-2", 120],
      [RICH_BUYER, "req-weights-3", 120],
    ]);
    const kept = await db.query<{ quantity: number }>(
      "select quantity from public.player_items where user_id = $1 and item_id = 'training-weights'",
      [BUYER],
    );
    expect(Number(kept.rows[0]?.quantity)).toBe(2);

    // Re-applying the migration (or re-running its apply function) pays 0:
    // the ledger primary key is the idempotency guard.
    await applyMigrationFile(db, MIGRATION);
    const again = await db.query<{ total: number }>(
      "select public.training_weights_refund_apply() as total",
    );
    expect(Number(again.rows[0]?.total)).toBe(0);
    expect(await shellsOf(db, BUYER)).toBe(50 + 240);
    expect(await shellsOf(db, RICH_BUYER)).toBe(100_000 + 120);
  });

  it("keeps the ledger and apply function service_role only with RLS on", async () => {
    db = await createTestDb();
    const priv = await db.query<{
      rls: boolean;
      table_anon: boolean;
      table_auth: boolean;
      table_svc: boolean;
      fn_anon: boolean;
      fn_auth: boolean;
      fn_svc: boolean;
    }>(
      `select (select relrowsecurity from pg_class
                where oid = 'public.training_weights_refunds'::regclass) as rls,
              has_table_privilege('anon', 'public.training_weights_refunds', 'select') as table_anon,
              has_table_privilege('authenticated', 'public.training_weights_refunds', 'select') as table_auth,
              has_table_privilege('service_role', 'public.training_weights_refunds', 'select') as table_svc,
              has_function_privilege('anon', 'public.training_weights_refund_apply()', 'execute') as fn_anon,
              has_function_privilege('authenticated', 'public.training_weights_refund_apply()', 'execute') as fn_auth,
              has_function_privilege('service_role', 'public.training_weights_refund_apply()', 'execute') as fn_svc`,
    );
    expect(priv.rows[0]).toEqual({
      rls: true,
      table_anon: false,
      table_auth: false,
      table_svc: true,
      fn_anon: false,
      fn_auth: false,
      fn_svc: true,
    });
    // No buyers in a fresh database: the apply function is a clean no-op.
    const total = await db.query<{ total: number }>(
      "select public.training_weights_refund_apply() as total",
    );
    expect(Number(total.rows[0]?.total)).toBe(0);
  });
});
