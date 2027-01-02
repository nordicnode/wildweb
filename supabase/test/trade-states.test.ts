import type { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createTestDb } from "./helpers";

// Living villages trade S2 (0144, renumbered from 0126, ADR-0525/0583): the hourly trade state and its
// tallies. Service_role only, a 1 KB cap on the encoded state, tallies that
// carry counts and scopes but never a domain, and a prune for the 48 h window.

describe("trade states and tallies (ADR-0525)", () => {
  let db: PGlite;

  beforeEach(async () => {
    db = await createTestDb();
  });

  afterEach(async () => {
    await db.close();
  });

  it("stores one hex state per hour and refuses anything else", async () => {
    await db.query("insert into public.trade_states (hour, state) values ($1, $2)", [1, "80ff"]);
    const res = await db.query<{ state: string }>(
      "select state from public.trade_states where hour = 1",
    );
    expect(res.rows[0]?.state).toBe("80ff");

    await expect(
      db.query("insert into public.trade_states (hour, state) values ($1, $2)", [2, "not-hex!"]),
    ).rejects.toThrow();
    await expect(
      db.query("insert into public.trade_states (hour, state) values ($1, $2)", [
        3,
        "80".repeat(600),
      ]),
    ).rejects.toThrow();
  });

  it("adds to a tally in place, including a repeat call, and refuses a negative count", async () => {
    await db.query("select public.trade_tally_add($1, $2, $3, $4)", [10, 7, 1, 1]);
    await db.query("select public.trade_tally_add($1, $2, $3, $4)", [10, 7, 1, 2]);
    const res = await db.query<{ n: number }>(
      "select n from public.trade_tallies where hour = 10 and scope = 7 and kind = 1",
    );
    expect(res.rows[0]?.n).toBe(3);

    await db.query("select public.trade_tally_add($1, $2, $3, $4)", [10, 8, 1, -5]);
    const clamped = await db.query<{ n: number }>(
      "select n from public.trade_tallies where hour = 10 and scope = 8 and kind = 1",
    );
    expect(clamped.rows[0]?.n).toBe(0);
  });

  it("keeps both tables and their functions away from anon and authenticated", async () => {
    const priv = await db.query<{
      states_select: boolean;
      tallies_select: boolean;
      tally_fn: boolean;
      prune_fn: boolean;
      svc_tally: boolean;
    }>(`
      select
        has_table_privilege('authenticated', 'public.trade_states', 'select') as states_select,
        has_table_privilege('anon', 'public.trade_tallies', 'select') as tallies_select,
        has_function_privilege('authenticated', 'public.trade_tally_add(bigint, smallint, smallint, int)', 'execute') as tally_fn,
        has_function_privilege('authenticated', 'public.trade_prune(bigint)', 'execute') as prune_fn,
        has_function_privilege('service_role', 'public.trade_tally_add(bigint, smallint, smallint, int)', 'execute') as svc_tally
    `);
    const row = priv.rows[0];
    expect(row).toEqual({
      states_select: false,
      tallies_select: false,
      tally_fn: false,
      prune_fn: false,
      svc_tally: true,
    });
  });

  it("keeps the tallies numeric, so no domain or den key can be stored in one", async () => {
    const cols = await db.query<{ column_name: string; data_type: string }>(`
      select column_name, data_type from information_schema.columns
      where table_schema = 'public' and table_name = 'trade_tallies'
      order by column_name
    `);
    expect(cols.rows).toEqual([
      { column_name: "hour", data_type: "bigint" },
      { column_name: "kind", data_type: "smallint" },
      { column_name: "n", data_type: "integer" },
      { column_name: "scope", data_type: "smallint" },
    ]);
  });

  it("prunes both tables before the given hour and returns how many rows went", async () => {
    await db.query("insert into public.trade_states (hour, state) values ($1, $2), ($3, $4)", [
      100,
      "80",
      200,
      "80",
    ]);
    await db.query("select public.trade_tally_add($1, $2, $3, $4)", [100, 1, 1, 1]);
    await db.query("select public.trade_tally_add($1, $2, $3, $4)", [200, 1, 1, 1]);
    const pruned = await db.query<{ gone: string }>("select public.trade_prune($1) as gone", [150]);
    expect(Number(pruned.rows[0]?.gone)).toBe(2);
    const left = await db.query<{ hour: string }>(
      "select hour from public.trade_states order by hour",
    );
    expect(left.rows.map((r) => Number(r.hour))).toEqual([200]);
  });
  it("reads the newest state in the window with the hour's tallies, and writes a state idempotently", async () => {
    await db.query("select public.trade_state_write($1, $2)", [10, "80ff"]);
    await db.query("select public.trade_state_write($1, $2)", [10, "8000"]);
    await db.query("select public.trade_state_write($1, $2)", [9, "80aa"]);
    await db.query("select public.trade_tally_add($1, $2, $3, $4)", [10, 5, 1, 2]);

    const read = await db.query<{ out: { state: string; tallies: Array<{ n: number }> } }>(
      "select public.trade_tick_read($1, $2) as out",
      [10, 8],
    );
    expect(read.rows[0]?.out.state).toBe("8000");
    expect(read.rows[0]?.out.tallies).toEqual([{ scope: 5, kind: 1, n: 2 }]);

    const latest = await db.query<{ out: { hour: number; state: string } | null }>(
      "select public.trade_state_latest($1) as out",
      [11],
    );
    expect(latest.rows[0]?.out).toBeNull();
    const kept = await db.query<{ out: { hour: number; state: string } }>(
      "select public.trade_state_latest($1) as out",
      [9],
    );
    expect(Number(kept.rows[0]?.out.hour)).toBe(10);
    expect(kept.rows[0]?.out.state).toBe("8000");
  });
});
