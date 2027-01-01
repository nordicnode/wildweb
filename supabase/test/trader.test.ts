import type { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createProfile, createTestDb, STATS } from "./helpers";

// Migration 0049 (ADR-0151): the Trader — trade_buy, trades, profiles.title.

const USER = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const NOW = "2027-01-01T12:00:00.000Z";
const nowMs = Date.parse(NOW);

type Json = Record<string, unknown>;

async function call(db: PGlite, sql: string, params: unknown[]): Promise<Json> {
  const res = await db.query<{ r: Json }>(`select ${sql} as r`, params);
  return res.rows[0]?.r as Json;
}

interface TradeOptions {
  requestId?: string;
  sku?: string;
  kind?: string;
  price?: number;
  itemId?: string | null;
  creatureId?: string | null;
  eggId?: string | null;
  text?: string | null;
  amount?: number;
}

function trade(db: PGlite, user: string, options: TradeOptions = {}) {
  return call(db, "public.trade_buy($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::timestamptz)", [
    user,
    options.requestId ?? "req-00000001",
    options.sku ?? "item:storm-totem",
    options.kind ?? "item",
    options.price ?? 40,
    options.itemId === undefined ? "storm-totem" : options.itemId,
    options.creatureId ?? null,
    options.eggId ?? null,
    options.text ?? null,
    options.amount ?? 0,
    NOW,
  ]);
}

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

async function insertCreature(db: PGlite, owner: string): Promise<string> {
  const res = await db.query<{ id: string }>(
    `insert into public.creatures (owner_id, species_id, stats, xp, tp, tp_unspent)
     values ($1, 'bognewt', $2::jsonb, 0, '{}'::jsonb, 0) returning id`,
    [owner, STATS],
  );
  return res.rows[0]?.id as string;
}

async function insertEgg(db: PGlite, owner: string, hatchAtMs: number): Promise<string> {
  const res = await db.query<{ id: string }>(
    `insert into public.eggs (owner_id, species_id, domain, found_at, hatch_at)
     values ($1, 'bognewt', 'quest:d1', $2::timestamptz, $3::timestamptz) returning id`,
    [owner, new Date(hatchAtMs - 24 * 3600_000).toISOString(), new Date(hatchAtMs).toISOString()],
  );
  return res.rows[0]?.id as string;
}

async function itemQuantity(db: PGlite, user: string, itemId: string): Promise<number> {
  const res = await db.query<{ quantity: number }>(
    "select quantity from public.player_items where user_id = $1 and item_id = $2",
    [user, itemId],
  );
  return Number(res.rows[0]?.quantity ?? 0);
}

describe("migration 0049 (ADR-0151)", () => {
  let db: PGlite;

  beforeEach(async () => {
    db = await createTestDb();
  });

  afterEach(async () => {
    await db.close();
  });

  it("buys an item for Shells, records the trade and replays a repeated request id", async () => {
    await createProfile(db, USER);
    await setShells(db, USER, 100);

    const first = await trade(db, USER);
    expect(first).toMatchObject({
      outcome: "purchased",
      kind: "item",
      item_id: "storm-totem",
      quantity: 1,
      shells: 60,
      price: 40,
    });
    expect(await shellsOf(db, USER)).toBe(60);
    expect(await itemQuantity(db, USER, "storm-totem")).toBe(1);

    const replay = await trade(db, USER);
    expect(replay.outcome).toBe("replayed");
    expect(replay.shells).toBe(60);
    expect(await shellsOf(db, USER)).toBe(60);
    expect(await itemQuantity(db, USER, "storm-totem")).toBe(1);
    const rows = await db.query<{ n: number }>(
      "select count(*)::int as n from public.trades where user_id = $1",
      [USER],
    );
    expect(rows.rows[0]?.n).toBe(1);
  });

  it("refuses a purchase the player cannot afford and never goes negative", async () => {
    await createProfile(db, USER);
    await setShells(db, USER, 30);
    const refused = await trade(db, USER);
    expect(refused).toMatchObject({ outcome: "insufficient_shells", shells: 30, price: 40 });
    expect(await shellsOf(db, USER)).toBe(30);
    expect(await itemQuantity(db, USER, "storm-totem")).toBe(0);
    const rows = await db.query<{ n: number }>(
      "select count(*)::int as n from public.trades where user_id = $1",
      [USER],
    );
    expect(rows.rows[0]?.n).toBe(0);

    // The same request id can be retried once the Shells are earned.
    await setShells(db, USER, 40);
    const ok = await trade(db, USER);
    expect(ok.outcome).toBe("purchased");
    expect(await shellsOf(db, USER)).toBe(0);

    await expect(
      db.query("update public.profiles set shells = -1 where id = $1", [USER]),
    ).rejects.toThrow(/check constraint|shells/i);
  });

  it("stacks a bought item to 99 and refuses another at the cap without charging", async () => {
    await createProfile(db, USER);
    await setShells(db, USER, 100000);
    await db.query(
      "insert into public.player_items (user_id, item_id, quantity) values ($1, 'shell-bell', 98)",
      [USER],
    );
    const last = await trade(db, USER, {
      requestId: "req-stack-1",
      sku: "item:shell-bell",
      itemId: "shell-bell",
      price: 60,
    });
    expect(last.outcome).toBe("purchased");
    expect(last.quantity).toBe(99);
    expect(await shellsOf(db, USER)).toBe(100000 - 60);

    // A full stack has nothing to add: no Shells are taken and no trade is stored.
    const full = await trade(db, USER, {
      requestId: "req-stack-2",
      sku: "item:shell-bell",
      itemId: "shell-bell",
      price: 60,
    });
    expect(full.outcome).toBe("inventory_full");
    expect(await shellsOf(db, USER)).toBe(100000 - 60);
    expect(await itemQuantity(db, USER, "shell-bell")).toBe(99);
    const rows = await db.query<{ n: number }>(
      "select count(*)::int as n from public.trades where user_id = $1",
      [USER],
    );
    expect(rows.rows[0]?.n).toBe(1);
  });

  it("sells a tonic that adds training points up to the 120 cap", async () => {
    await createProfile(db, USER);
    await setShells(db, USER, 1000);
    const creatureId = await insertCreature(db, USER);

    const first = await trade(db, USER, {
      requestId: "req-tonic-1",
      sku: "tonic",
      kind: "tonic",
      price: 40,
      itemId: null,
      creatureId,
      amount: 4,
    });
    expect(first).toMatchObject({
      outcome: "purchased",
      kind: "tonic",
      tp_unspent: 4,
      shells: 960,
    });

    await db.query("update public.creatures set tp_unspent = 116 where id = $1", [creatureId]);
    const capped = await trade(db, USER, {
      requestId: "req-tonic-2",
      sku: "tonic",
      kind: "tonic",
      price: 40,
      itemId: null,
      creatureId,
      amount: 4,
    });
    expect(capped.outcome).toBe("purchased");
    expect(capped.tp_unspent).toBe(120);

    const full = await trade(db, USER, {
      requestId: "req-tonic-3",
      sku: "tonic",
      kind: "tonic",
      price: 40,
      itemId: null,
      creatureId,
      amount: 4,
    });
    expect(full.outcome).toBe("tp_full");
    expect(await shellsOf(db, USER)).toBe(920);

    // A tonic that would only partly fit is refused instead of charging for the remainder.
    await db.query("update public.creatures set tp_unspent = 118 where id = $1", [creatureId]);
    const overflow = await trade(db, USER, {
      requestId: "req-tonic-5",
      sku: "tonic",
      kind: "tonic",
      price: 40,
      itemId: null,
      creatureId,
      amount: 4,
    });
    expect(overflow.outcome).toBe("tp_overflow");
    expect(await shellsOf(db, USER)).toBe(920);
    await db.query("update public.creatures set tp_unspent = 0 where id = $1", [creatureId]);

    const foreign = await trade(db, USER, {
      requestId: "req-tonic-4",
      sku: "tonic",
      kind: "tonic",
      price: 40,
      itemId: null,
      creatureId: crypto.randomUUID(),
      amount: 4,
    });
    expect(foreign.outcome).toBe("creature_not_found");
  });

  it("sells warmth that takes 6 hours off a waiting egg and refuses ready or hatched eggs", async () => {
    await createProfile(db, USER);
    await setShells(db, USER, 1000);
    const eggId = await insertEgg(db, USER, nowMs + 20 * 3600_000);

    const warm = await trade(db, USER, {
      requestId: "req-warm-1",
      sku: "warmth",
      kind: "warmth",
      price: 30,
      itemId: null,
      eggId,
      amount: 6,
    });
    expect(warm.outcome).toBe("purchased");
    expect(warm.kind).toBe("warmth");
    expect(Date.parse(String(warm.hatch_at))).toBe(nowMs + 14 * 3600_000);
    expect(await shellsOf(db, USER)).toBe(970);

    const ready = await insertEgg(db, USER, nowMs - 1000);
    const refused = await trade(db, USER, {
      requestId: "req-warm-2",
      sku: "warmth",
      kind: "warmth",
      price: 30,
      itemId: null,
      eggId: ready,
      amount: 6,
    });
    expect(refused.outcome).toBe("egg_ready");
    expect(await shellsOf(db, USER)).toBe(970);

    const nearId = await insertEgg(db, USER, nowMs + 2 * 3600_000);
    const clamped = await trade(db, USER, {
      requestId: "req-warm-3",
      sku: "warmth",
      kind: "warmth",
      price: 30,
      itemId: null,
      eggId: nearId,
      amount: 6,
    });
    expect(clamped.outcome).toBe("purchased");
    expect(Date.parse(String(clamped.hatch_at))).toBe(nowMs);

    await db.query("update public.eggs set hatched_at = now() where id = $1", [eggId]);
    const hatched = await trade(db, USER, {
      requestId: "req-warm-4",
      sku: "warmth",
      kind: "warmth",
      price: 30,
      itemId: null,
      eggId,
      amount: 6,
    });
    expect(hatched.outcome).toBe("egg_hatched");

    await createProfile(db, OTHER);
    await setShells(db, OTHER, 100);
    const foreign = await trade(db, OTHER, {
      requestId: "req-warm-5",
      sku: "warmth",
      kind: "warmth",
      price: 30,
      itemId: null,
      eggId: nearId,
      amount: 6,
    });
    expect(foreign.outcome).toBe("egg_not_found");
  });

  it("sells a rename and a cosmetic title, refusing bad names", async () => {
    await createProfile(db, USER);
    await setShells(db, USER, 500);

    const named = await trade(db, USER, {
      requestId: "req-rename-1",
      sku: "rename",
      kind: "rename",
      price: 20,
      itemId: null,
      text: "  Ada   Lovelace  ",
    });
    expect(named).toMatchObject({ outcome: "purchased", display_name: "Ada Lovelace" });
    const row = await db.query<{ display_name: string }>(
      "select display_name from public.profiles where id = $1",
      [USER],
    );
    expect(row.rows[0]?.display_name).toBe("Ada Lovelace");

    for (const [index, bad] of ["", "   ", "x".repeat(21), "<script>", "bad\u0007name"].entries()) {
      const res = await trade(db, USER, {
        requestId: `req-rename-bad-${index}`,
        sku: "rename",
        kind: "rename",
        price: 20,
        itemId: null,
        text: bad,
      });
      expect(res.outcome, JSON.stringify(bad)).toBe("invalid_trainer_name");
    }
    expect(await shellsOf(db, USER)).toBe(480);

    // Another trainer's name cannot be taken (case-insensitive); nothing is charged.
    await createProfile(db, OTHER, "Other Trainer");
    const taken = await trade(db, USER, {
      requestId: "req-rename-taken",
      sku: "rename",
      kind: "rename",
      price: 20,
      itemId: null,
      text: "other trainer",
    });
    expect(taken.outcome).toBe("trainer_name_taken");
    expect(await shellsOf(db, USER)).toBe(480);
    const unchanged = await db.query<{ display_name: string }>(
      "select display_name from public.profiles where id = $1",
      [USER],
    );
    expect(unchanged.rows[0]?.display_name).toBe("Ada Lovelace");

    const titled = await trade(db, USER, {
      requestId: "req-title-1",
      sku: "title:bazaar-patron",
      kind: "title",
      price: 90,
      itemId: null,
      text: "bazaar-patron",
    });
    expect(titled).toMatchObject({ outcome: "purchased", title: "bazaar-patron", shells: 390 });
    const titledRow = await db.query<{ title: string }>(
      "select title from public.profiles where id = $1",
      [USER],
    );
    expect(titledRow.rows[0]?.title).toBe("bazaar-patron");

    const badTitle = await trade(db, USER, {
      requestId: "req-title-2",
      sku: "title:Bad Title",
      kind: "title",
      price: 90,
      itemId: null,
      text: "Bad Title",
    });
    expect(badTitle.outcome).toBe("invalid_trade");
  });

  it("validates request ids, kinds and prices and stays service_role only", async () => {
    await createProfile(db, USER);
    await setShells(db, USER, 100);
    expect((await trade(db, USER, { requestId: "short" })).outcome).toBe("invalid_request");
    expect((await trade(db, USER, { kind: "teleport" })).outcome).toBe("invalid_trade");
    expect((await trade(db, USER, { price: -5 })).outcome).toBe("invalid_trade");
    expect((await trade(db, USER, { itemId: "Storm-Totem" })).outcome).toBe("invalid_trade");
    expect(await shellsOf(db, USER)).toBe(100);

    const priv = await db.query<{
      anon: boolean;
      auth: boolean;
      svc: boolean;
      table_anon: boolean;
    }>(
      `select has_function_privilege('anon', 'public.trade_buy(uuid, text, text, text, int, text, uuid, uuid, text, int, timestamptz)', 'execute') as anon,
              has_function_privilege('authenticated', 'public.trade_buy(uuid, text, text, text, int, text, uuid, uuid, text, int, timestamptz)', 'execute') as auth,
              has_function_privilege('service_role', 'public.trade_buy(uuid, text, text, text, int, text, uuid, uuid, text, int, timestamptz)', 'execute') as svc,
              has_table_privilege('anon', 'public.trades', 'select') as table_anon`,
    );
    expect(priv.rows[0]).toEqual({ anon: false, auth: false, svc: true, table_anon: false });
  });
});
