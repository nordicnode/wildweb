import type { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createProfile, createTestDb } from "./helpers";

// Migration 0066 (ADR-0190): event packages — event_grants and
// grant_event_reward (one-time rewards under the profile lock). Event materials
// are credited into the one materials purse, profiles.materials (ADR-0155).

const USER = "11111111-1111-4111-8111-111111111111";
const STRANGER = "22222222-2222-4222-8222-222222222222";
const NOW = "2027-02-01T12:00:00.000Z";

type Json = Record<string, unknown>;

async function grant(
  db: PGlite,
  user: string,
  options: {
    key?: string;
    eventId?: string;
    kind?: string;
    itemId?: string;
    quantity?: number;
  } = {},
): Promise<Json> {
  const res = await db.query<{ r: Json }>(
    "select public.grant_event_reward($1, $2, $3, $4, $5, $6, $7::timestamptz) as r",
    [
      user,
      options.key ?? "perseids-2027:starshard:0",
      options.eventId ?? "perseids-2027",
      options.kind ?? "material",
      options.itemId ?? "starshard",
      options.quantity ?? 1,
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
  const purse = res.rows[0]?.materials ?? {};
  return Object.entries(purse)
    .map(([material_id, quantity]) => ({ material_id, quantity: Number(quantity) }))
    .filter((row) => row.quantity > 0)
    .sort((a, b) => a.material_id.localeCompare(b.material_id));
}

describe("migration 0066 (ADR-0190)", () => {
  let db: PGlite;

  beforeEach(async () => {
    db = await createTestDb();
  });

  afterEach(async () => {
    await db.close();
  });

  it("grants an event material once per grant key and stacks other keys", async () => {
    await createProfile(db, USER);
    const first = await grant(db, USER);
    expect(first).toEqual({
      outcome: "granted",
      kind: "material",
      item_id: "starshard",
      quantity: 1,
      balance: 1,
      capped: false,
    });

    const replay = await grant(db, USER);
    expect(replay).toMatchObject({ outcome: "already_granted", item_id: "starshard", balance: 1 });
    expect(await materials(db, USER)).toEqual([{ material_id: "starshard", quantity: 1 }]);

    const secondDrop = await grant(db, USER, { key: "perseids-2027:starshard:1" });
    expect(secondDrop).toMatchObject({ outcome: "granted", balance: 2 });
    expect(await materials(db, USER)).toEqual([{ material_id: "starshard", quantity: 2 }]);

    const grants = await db.query<{ n: number }>(
      "select count(*)::int as n from public.event_grants where user_id = $1",
      [USER],
    );
    expect(grants.rows[0]?.n).toBe(2);
  });

  it("caps materials at 1000 and keeps other materials separate", async () => {
    await createProfile(db, USER);
    await grant(db, USER, { key: "e1:starshard:0", itemId: "starshard", quantity: 99 });
    for (let i = 0; i < 12; i++) {
      await grant(db, USER, { key: `e1:starshard:${i + 1}`, itemId: "starshard", quantity: 99 });
    }
    await grant(db, USER, { key: "e1:ember:0", itemId: "ember", quantity: 2 });
    expect(await materials(db, USER)).toEqual([
      { material_id: "ember", quantity: 2 },
      { material_id: "starshard", quantity: 1000 },
    ]);
  });

  it("reports a capped grant when the materials purse is full", async () => {
    await createProfile(db, USER);
    await grant(db, USER, { key: "e1:starshard:0", itemId: "starshard", quantity: 99 });
    for (let i = 0; i < 10; i++) {
      await grant(db, USER, { key: `e1:starshard:${i + 1}`, itemId: "starshard", quantity: 99 });
    }
    const res = await grant(db, USER, {
      key: "e1:starshard:20",
      itemId: "starshard",
      quantity: 50,
    });
    expect(res).toMatchObject({ outcome: "granted", balance: 1000, capped: true });
  });

  it("refuses a cosmetic grant so an event title is bought, never given free", async () => {
    await createProfile(db, USER);
    const res = await grant(db, USER, {
      key: "starfall-2027:starwatcher",
      eventId: "starfall-2027",
      kind: "cosmetic",
      itemId: "starwatcher",
    });
    expect(res.outcome).toBe("invalid_reward");
    const row = await db.query<{ title: string | null }>(
      "select title from public.profiles where id = $1",
      [USER],
    );
    expect(row.rows[0]?.title).toBeNull();
    const grants = await db.query<{ n: number }>(
      "select count(*)::int as n from public.event_grants where user_id = $1",
      [USER],
    );
    expect(grants.rows[0]?.n).toBe(0);
  });

  it("refuses bad grant input and missing profiles without writing", async () => {
    await createProfile(db, USER);
    expect((await grant(db, STRANGER)).outcome).toBe("profile_missing");
    expect((await grant(db, USER, { key: "bad key!" })).outcome).toBe("invalid_reward");
    expect((await grant(db, USER, { kind: "shells" })).outcome).toBe("invalid_reward");
    expect((await grant(db, USER, { itemId: "Star Shard" })).outcome).toBe("invalid_reward");
    expect((await grant(db, USER, { quantity: 0 })).outcome).toBe("invalid_reward");
    expect((await grant(db, USER, { eventId: "BAD" })).outcome).toBe("invalid_reward");
    expect(await materials(db, USER)).toEqual([]);
    const grants = await db.query<{ n: number }>(
      "select count(*)::int as n from public.event_grants where user_id = $1",
      [USER],
    );
    expect(grants.rows[0]?.n).toBe(0);
  });

  it("keeps the grants table and the RPC service_role only", async () => {
    const priv = await db.query<{
      anon_grants: boolean;
      svc_grants: boolean;
      fn_anon: boolean;
      fn_svc: boolean;
    }>(
      `select has_table_privilege('anon', 'public.event_grants', 'select') as anon_grants,
              has_table_privilege('service_role', 'public.event_grants', 'select') as svc_grants,
              has_function_privilege('anon', 'public.grant_event_reward(uuid, text, text, text, text, int, timestamptz)', 'execute') as fn_anon,
              has_function_privilege('service_role', 'public.grant_event_reward(uuid, text, text, text, text, int, timestamptz)', 'execute') as fn_svc`,
    );
    expect(priv.rows[0]).toEqual({
      anon_grants: false,
      svc_grants: true,
      fn_anon: false,
      fn_svc: true,
    });
  });
});
