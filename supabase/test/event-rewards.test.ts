import type { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createProfile, createTestDb } from "./helpers";

// Migration 0067 (ADR-0191): trade_buy_cosmetic — the event material sink.

const USER = "11111111-1111-4111-8111-111111111111";
const STRANGER = "22222222-2222-4222-8222-222222222222";
const NOW = "2027-02-01T12:00:00.000Z";

type Json = Record<string, unknown>;

async function grantStarshards(db: PGlite, quantity: number): Promise<void> {
  const res = await db.query<{ r: Json }>(
    "select public.grant_event_reward($1, $2, $3, $4, $5, $6, $7::timestamptz) as r",
    [USER, "perseids-2027:starshard:0", "perseids-2027", "material", "starshard", quantity, NOW],
  );
  const row = res.rows[0]?.r as Json | undefined;
  if (row?.outcome !== "granted") {
    throw new Error("fixture grant failed");
  }
}

async function buy(
  db: PGlite,
  options: {
    user?: string;
    requestId?: string;
    sku?: string;
    title?: string;
    materialId?: string;
    quantity?: number;
  } = {},
): Promise<Json> {
  const res = await db.query<{ r: Json }>(
    "select public.trade_buy_cosmetic($1, $2, $3, $4, $5, $6, $7::timestamptz) as r",
    [
      options.user ?? USER,
      options.requestId ?? "request-0001",
      options.sku ?? "cosmetic:starwatcher",
      options.title ?? "starwatcher",
      options.materialId ?? "starshard",
      options.quantity ?? 3,
      NOW,
    ],
  );
  return res.rows[0]?.r as Json;
}

async function materials(db: PGlite, user: string) {
  const res = await db.query<{ materials: Record<string, number> }>(
    "select materials from public.profiles where id = $1",
    [user],
  );
  return Object.entries(res.rows[0]?.materials ?? {})
    .map(([material_id, quantity]) => ({ material_id, quantity: Number(quantity) }))
    .sort((a, b) => a.material_id.localeCompare(b.material_id));
}

describe("migration 0067 (ADR-0191)", () => {
  let db: PGlite;

  beforeEach(async () => {
    db = await createTestDb();
  });

  afterEach(async () => {
    await db.close();
  });

  it("buys an event cosmetic with material and sets the title", async () => {
    await createProfile(db, USER);
    await grantStarshards(db, 5);
    const res = await buy(db);
    expect(res).toMatchObject({
      outcome: "purchased",
      kind: "cosmetic",
      title: "starwatcher",
      material_id: "starshard",
      material_quantity: 3,
      material_balance: 2,
      price: 0,
    });
    expect(await materials(db, USER)).toEqual([{ material_id: "starshard", quantity: 2 }]);
    const profile = await db.query<{ title: string | null }>(
      "select title from public.profiles where id = $1",
      [USER],
    );
    expect(profile.rows[0]?.title).toBe("starwatcher");
    const owned = await db.query<{ title_id: string }>(
      "select title_id from public.trainer_titles where player_id = $1",
      [USER],
    );
    expect(owned.rows.map((r) => r.title_id)).toEqual(["starwatcher"]);
  });

  it("replays a repeated request id without charging twice", async () => {
    await createProfile(db, USER);
    await grantStarshards(db, 3);
    await buy(db);
    const replay = await buy(db);
    expect(replay).toMatchObject({ outcome: "replayed", title: "starwatcher" });
    expect(await materials(db, USER)).toEqual([{ material_id: "starshard", quantity: 0 }]);
    const owned = await db.query<{ n: number }>(
      "select count(*)::int as n from public.trainer_titles where player_id = $1",
      [USER],
    );
    expect(owned.rows[0]?.n).toBe(1);
  });

  it("refuses when the player lacks the material and writes nothing", async () => {
    await createProfile(db, USER);
    await grantStarshards(db, 2);
    const res = await buy(db);
    expect(res).toMatchObject({
      outcome: "insufficient_material",
      material_id: "starshard",
      quantity: 2,
      cost: 3,
    });
    expect(await materials(db, USER)).toEqual([{ material_id: "starshard", quantity: 2 }]);
    const profile = await db.query<{ title: string | null }>(
      "select title from public.profiles where id = $1",
      [USER],
    );
    expect(profile.rows[0]?.title).toBeNull();
    const trades = await db.query<{ n: number }>(
      "select count(*)::int as n from public.trades where user_id = $1",
      [USER],
    );
    expect(trades.rows[0]?.n).toBe(0);
  });

  it("refuses bad input and a missing profile without writing", async () => {
    await createProfile(db, USER);
    await grantStarshards(db, 5);
    expect((await buy(db, { user: STRANGER })).outcome).toBe("profile_missing");
    expect((await buy(db, { requestId: "short" })).outcome).toBe("invalid_request");
    expect((await buy(db, { title: "Star Watcher" })).outcome).toBe("invalid_trade");
    expect((await buy(db, { materialId: "Star Shard" })).outcome).toBe("invalid_trade");
    expect((await buy(db, { quantity: 0 })).outcome).toBe("invalid_trade");
    expect(await materials(db, USER)).toEqual([{ material_id: "starshard", quantity: 5 }]);
  });

  it("keeps the RPC service_role only", async () => {
    const priv = await db.query<{ anon: boolean; svc: boolean }>(
      `select has_function_privilege('anon', 'public.trade_buy_cosmetic(uuid, text, text, text, text, int, timestamptz)', 'execute') as anon,
              has_function_privilege('service_role', 'public.trade_buy_cosmetic(uuid, text, text, text, text, int, timestamptz)', 'execute') as svc`,
    );
    expect(priv.rows[0]).toEqual({ anon: false, svc: true });
  });
});
