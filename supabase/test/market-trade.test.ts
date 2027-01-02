import type { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { applyMigrationFile, createProfile, createTestDb } from "./helpers";

// Living villages trade S3 (migrations 0142-0143, renumbered from 0129-0130, ADR-0534/0583): market_trade is
// one atomic, idempotent batch under the profile lock. The daily sell cap,
// the 4-hour buy limit, the buy floor above the sell ceiling and the delivery
// tallies all live here; every refusal takes nothing.

const USER = "11111111-1111-4111-8111-111111111111";
const NOW = new Date(Date.UTC(2027, 0, 1, 12, 0, 0));
const HOUR = 493_200; // 2027-01-01T12:00Z

type TradeResult = {
  outcome: string;
  shells?: number;
  spent?: number;
  earned?: number;
  bought?: number;
  sold?: number;
  sold_today?: number;
  sell_cap?: number;
  cap?: number;
  sold_requested?: number;
  requested?: number;
  material?: string;
  limit?: number;
  have?: number;
  want?: number;
  cost?: number;
};

interface Line {
  material: string;
  side: "buy" | "sell";
  qty: number;
  unit: number;
  scope: number;
}

function line(over: Partial<Line> = {}): Line {
  return { material: "peat", side: "buy", qty: 1, unit: 10, scope: 100, ...over };
}

describe("market_trade (migrations 0142-0143, renumbered from 0129-0130, ADR-0534/0583)", () => {
  let db: PGlite;

  beforeEach(async () => {
    db = await createTestDb();
    await createProfile(db, USER);
  });

  afterEach(async () => {
    await db.close();
  });

  async function trade(
    lines: Line[],
    options: {
      requestId?: string;
      hub?: number;
      hubAt?: boolean;
      hour?: number;
      now?: Date;
      sellCap?: number;
      buyLimit?: number;
    } = {},
  ): Promise<TradeResult> {
    const result = await db.query<{ r: TradeResult }>(
      `select public.market_trade(
         $1::uuid, $2, $3::smallint, $4::boolean, $5::bigint, $6::bigint, $7::jsonb,
         $8, $9, $10::timestamptz
       ) as r`,
      [
        USER,
        options.requestId ?? "market-request-0001",
        options.hub ?? 0,
        options.hubAt ?? false,
        options.hour ?? HOUR,
        options.hour ?? HOUR,
        JSON.stringify(lines),
        options.buyLimit ?? 20,
        options.sellCap ?? 12,
        (options.now ?? NOW).toISOString(),
      ],
    );
    return result.rows[0]?.r as TradeResult;
  }

  async function setShells(shells: number) {
    await db.query("update public.profiles set shells = $2 where id = $1", [USER, shells]);
  }

  async function setMaterial(material: string, count: number) {
    await db.query(
      `update public.profiles
          set materials = jsonb_set(materials, array[$2], to_jsonb($3::int), true)
        where id = $1`,
      [USER, material, count],
    );
  }

  async function held(material: string): Promise<number> {
    const res = await db.query<{ count: number }>(
      "select coalesce((materials ->> $2)::int, 0) as count from public.profiles where id = $1",
      [USER, material],
    );
    return res.rows[0]?.count ?? 0;
  }

  async function shells(): Promise<number> {
    const res = await db.query<{ shells: number }>(
      "select shells from public.profiles where id = $1",
      [USER],
    );
    return res.rows[0]?.shells ?? 0;
  }

  async function tally(scope: number, kind: number): Promise<number> {
    const res = await db.query<{ n: number }>(
      "select n from public.trade_tallies where hour = $1 and scope = $2 and kind = $3",
      [HOUR, scope, kind],
    );
    return res.rows[0]?.n ?? 0;
  }

  it("buys a material: Shells out, purse in, tallies and a trades row in", async () => {
    await setShells(100);
    const res = await trade([
      line({ material: "peat", side: "buy", qty: 2, unit: 10, scope: 100 }),
    ]);
    expect(res.outcome).toBe("traded");
    expect(res.shells).toBe(80);
    expect(res.spent).toBe(20);
    expect(res.bought).toBe(2);
    expect(await shells()).toBe(80);
    expect(await held("peat")).toBe(2);
    // A buy also adds a little supply to its market slot.
    expect(await tally(100, 2)).toBe(2);
    expect(await tally(200, 2)).toBe(0);

    const row = await db.query<{ sku: string; price: number }>(
      "select sku, price from public.trades where user_id = $1 and request_id = $2",
      [USER, "market-request-0001"],
    );
    expect(row.rows[0]).toEqual({ sku: "market:batch", price: 20 });

    const marketDay = await db.query<{ market_day: { day: string; sold: number; bucket: number } }>(
      "select market_day from public.profiles where id = $1",
      [USER],
    );
    expect(marketDay.rows[0]?.market_day.day).toBe("2027-01-01");
    expect(marketDay.rows[0]?.market_day.sold).toBe(0);
  });

  it("sells a material: Shells in, purse out, supply and hub tallies in (1x always)", async () => {
    await setShells(0);
    await setMaterial("peat", 5);
    const res = await trade(
      [line({ material: "peat", side: "sell", qty: 5, unit: 1, scope: 100 })],
      { hub: 4, hubAt: true },
    );
    expect(res.outcome).toBe("traded");
    expect(res.shells).toBe(5);
    expect(res.earned).toBe(5);
    expect(res.sold).toBe(5);
    expect(res.sold_today).toBe(5);
    expect(await shells()).toBe(5);
    expect(await held("peat")).toBe(0);
    expect(await tally(100, 2)).toBe(5);
    // The hub_at flag is client-asserted: the tally credits 1x always (audit WILA-43).
    expect(await tally(204, 2)).toBe(5);
  });

  it("replays a repeated request id with no second charge and no second tally", async () => {
    await setShells(100);
    const lines = [line({ material: "peat", side: "buy", qty: 3, unit: 10, scope: 100 })];
    const first = await trade(lines);
    expect(first.outcome).toBe("traded");
    expect(await shells()).toBe(70);
    const again = await trade(lines);
    expect(again.outcome).toBe("replayed");
    expect(again.shells).toBe(70);
    expect(await shells()).toBe(70);
    expect(await held("peat")).toBe(3);
    expect(await tally(100, 2)).toBe(3);
  });

  it("never replays a Trader row with the same request id (audit WILA-43)", async () => {
    await setShells(100);
    await db.query(
      `insert into public.trades (user_id, request_id, sku, price, outcome)
       values ($1, $2, 'tonic', 40, '{"outcome":"purchased","shells":60,"price":40}'::jsonb)`,
      [USER, "market-request-0001"],
    );
    const res = await trade([line({ material: "peat", side: "buy", qty: 1, unit: 10 })]);
    expect(res.outcome).toBe("invalid_request");
    expect(await shells()).toBe(100);
    expect(await held("peat")).toBe(0);
  });

  it("never replays a market row through trade_buy (audit WILA-43)", async () => {
    await setShells(100);
    await trade([line({ material: "peat", side: "buy", qty: 1, unit: 10 })]);
    expect(await shells()).toBe(90);
    const trader = await db.query<{ r: { outcome: string } }>(
      `select public.trade_buy(
         $1::uuid, $2, $3, 'tonic', 40, null, null, null, null, 4, $4::timestamptz
       ) as r`,
      [USER, "market-request-0001", "tonic", NOW.toISOString()],
    );
    expect(trader.rows[0]?.r.outcome).toBe("invalid_request");
    expect(await shells()).toBe(90);
  });

  it("refuses the 13th sale in a day and takes nothing", async () => {
    await setShells(0);
    await setMaterial("peat", 20);
    const first = await trade([line({ material: "peat", side: "sell", qty: 12, unit: 1 })]);
    expect(first.outcome).toBe("traded");
    expect(await shells()).toBe(12);

    const second = await trade([line({ material: "peat", side: "sell", qty: 1, unit: 1 })], {
      requestId: "market-request-0002",
    });
    expect(second.outcome).toBe("sell_cap");
    expect(second.cap).toBe(12);
    expect(second.sold).toBe(12);
    expect(await shells()).toBe(12);
    expect(await held("peat")).toBe(8);
    const rows = await db.query<{ count: number }>(
      "select count(*)::int as count from public.trades where user_id = $1",
      [USER],
    );
    expect(rows.rows[0]?.count).toBe(1);
  });

  it("refuses more than the buy limit in one 4-hour window, and allows it the next", async () => {
    await setShells(500);
    const first = await trade([line({ material: "peat", side: "buy", qty: 20, unit: 10 })]);
    expect(first.outcome).toBe("traded");
    expect(await held("peat")).toBe(20);

    const refused = await trade([line({ material: "peat", side: "buy", qty: 1, unit: 10 })], {
      requestId: "market-request-0002",
    });
    expect(refused.outcome).toBe("buy_limit");
    expect(refused.material).toBe("peat");
    expect(refused.limit).toBe(20);
    expect(await held("peat")).toBe(20);

    const later = new Date(NOW.getTime() + 4 * 3600_000);
    const allowed = await trade([line({ material: "peat", side: "buy", qty: 1, unit: 10 })], {
      requestId: "market-request-0003",
      hour: HOUR + 4,
      now: later,
    });
    expect(allowed.outcome).toBe("traded");
    expect(await held("peat")).toBe(21);
  });

  it("clamps the price range: a sell above the ceiling or a buy below the floor is refused", async () => {
    await setShells(100);
    await setMaterial("peat", 5);
    expect((await trade([line({ side: "sell", unit: 9, qty: 1 })])).outcome).toBe("invalid");
    expect(
      (await trade([line({ side: "buy", unit: 9, qty: 1 })], { requestId: "market-request-0002" }))
        .outcome,
    ).toBe("invalid");
    expect(
      (await trade([line({ side: "buy", unit: 51, qty: 1 })], { requestId: "market-request-0003" }))
        .outcome,
    ).toBe("invalid");
    expect(await shells()).toBe(100);
  });

  it("refuses a sale the purse cannot cover, a buy the Shells cannot pay for, and a full purse", async () => {
    await setShells(5);
    await setMaterial("peat", 1);
    const tooMany = await trade([line({ material: "peat", side: "sell", qty: 2, unit: 1 })]);
    expect(tooMany.outcome).toBe("insufficient_materials");
    expect(await held("peat")).toBe(1);
    expect(await shells()).toBe(5);

    const broke = await trade([line({ material: "peat", side: "buy", qty: 1, unit: 10 })], {
      requestId: "market-request-0002",
    });
    expect(broke.outcome).toBe("insufficient_shells");
    expect(await shells()).toBe(5);

    await setShells(100);
    await setMaterial("peat", 1000);
    const full = await trade([line({ material: "peat", side: "buy", qty: 1, unit: 10 })], {
      requestId: "market-request-0003",
    });
    expect(full.outcome).toBe("inventory_full");
    expect(await held("peat")).toBe(1000);
    expect(await shells()).toBe(100);
  });

  it("lets a batch sell fund a buy in one request, and refuses the whole batch if anything is off", async () => {
    await setShells(0);
    await setMaterial("peat", 3);
    const ok = await trade([
      line({ material: "peat", side: "sell", qty: 3, unit: 3, scope: 100 }),
      line({ material: "reed", side: "buy", qty: 1, unit: 10, scope: 100 }),
    ]);
    // 3 x 3 = 9 Shells earned, 10 needed: refused, nothing moves.
    expect(ok.outcome).toBe("insufficient_shells");
    expect(await held("peat")).toBe(3);
    expect(await held("reed")).toBe(0);
    expect(await shells()).toBe(0);

    const funded = await trade(
      [line({ material: "peat", side: "sell", qty: 3, unit: 4, scope: 100 })],
      {
        requestId: "market-request-0002",
      },
    );
    expect(funded.outcome).toBe("traded");
    expect(await shells()).toBe(12);
  });

  it("refuses malformed lines and out-of-range hubs and scopes", async () => {
    expect((await trade([])).outcome).toBe("invalid");
    expect((await trade([line({ scope: 200 })])).outcome).toBe("invalid");
    expect((await trade([line({ qty: 0 })])).outcome).toBe("invalid");
    expect((await trade([line({ material: "Not A Material" })])).outcome).toBe("invalid");
    const badHub = await db.query<{ r: TradeResult }>(
      `select public.market_trade(
         $1::uuid, $2, $3::smallint, $4::boolean, $5::bigint, $6::bigint, $7::jsonb,
         $8, $9, $10::timestamptz
       ) as r`,
      [
        USER,
        "market-request-0001",
        24,
        false,
        HOUR,
        HOUR,
        JSON.stringify([line()]),
        20,
        12,
        NOW.toISOString(),
      ],
    );
    expect(badHub.rows[0]?.r.outcome).toBe("invalid");
    const badRequest = await trade([line()], { requestId: "short" });
    expect(badRequest.outcome).toBe("invalid_request");
  });

  it("keeps market_trade and trades_prune away from anon and authenticated", async () => {
    const priv = await db.query<{
      anon_trade: boolean;
      auth_trade: boolean;
      svc_trade: boolean;
      anon_prune: boolean;
      svc_prune: boolean;
      market_day_select: boolean;
    }>(`
      select
        has_function_privilege('anon',
          'public.market_trade(uuid, text, smallint, boolean, bigint, bigint, jsonb, int, int, timestamptz)',
          'execute') as anon_trade,
        has_function_privilege('authenticated',
          'public.market_trade(uuid, text, smallint, boolean, bigint, bigint, jsonb, int, int, timestamptz)',
          'execute') as auth_trade,
        has_function_privilege('service_role',
          'public.market_trade(uuid, text, smallint, boolean, bigint, bigint, jsonb, int, int, timestamptz)',
          'execute') as svc_trade,
        has_function_privilege('anon', 'public.trades_prune(timestamptz)', 'execute') as anon_prune,
        has_function_privilege('service_role', 'public.trades_prune(timestamptz)', 'execute') as svc_prune,
        has_table_privilege('authenticated', 'public.trades', 'select') as market_day_select
    `);
    expect(priv.rows[0]).toEqual({
      anon_trade: false,
      auth_trade: false,
      svc_trade: true,
      anon_prune: false,
      svc_prune: true,
      market_day_select: false,
    });
  });

  it("rejects a market_day that is not a small object", async () => {
    await expect(
      db.query("update public.profiles set market_day = '[]'::jsonb where id = $1", [USER]),
    ).rejects.toThrow();
    await expect(
      db.query(
        "update public.profiles set market_day = jsonb_build_object('blob', repeat('x', 600)) where id = $1",
        [USER],
      ),
    ).rejects.toThrow();
  });

  it("prunes trades rows older than the retention", async () => {
    await setShells(100);
    await trade([line({ material: "peat", side: "buy", qty: 1, unit: 10 })]);
    await db.query("update public.trades set created_at = $2 where user_id = $1", [
      USER,
      new Date(NOW.getTime() - 8 * 24 * 3600_000).toISOString(),
    ]);
    const pruned = await db.query<{ n: number }>(
      "select public.trades_prune($1::timestamptz) as n",
      [new Date(NOW.getTime() - 7 * 24 * 3600_000).toISOString()],
    );
    expect(Number(pruned.rows[0]?.n)).toBe(1);
    const rows = await db.query<{ count: number }>(
      "select count(*)::int as count from public.trades where user_id = $1",
      [USER],
    );
    expect(rows.rows[0]?.count).toBe(0);
  });

  it("re-applies migrations 0141 and 0142-0144 without error or data loss (ADR-0552)", async () => {
    await setShells(100);
    await trade([line({ material: "peat", side: "buy", qty: 1, unit: 10 })]);
    for (const file of [
      "0141_trade_states.sql",
      "0142_market_day.sql",
      "0143_market_trade.sql",
      "0144_trade_buy_request_ids.sql",
    ]) {
      await applyMigrationFile(db, file);
    }
    const rows = await db.query<{ shells: number; trades: number }>(
      `select shells,
              (select count(*)::int from public.trades where user_id = $1) as trades
         from public.profiles where id = $1`,
      [USER],
    );
    expect(rows.rows[0]?.shells).toBe(90);
    expect(rows.rows[0]?.trades).toBe(1);
  });
});
