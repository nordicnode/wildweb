import type { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createProfile, createTestDb } from "./helpers";

// Migration 0051 (ADR-0156): the activity feed the Log reads.

const USER_A = "11111111-1111-4111-8111-111111111111";
const USER_B = "22222222-2222-4222-8222-222222222222";
const T0 = Date.UTC(2027, 0, 2, 12);
const iso = (ms: number) => new Date(ms).toISOString();

type FeedRow = {
  id: number;
  kind: string;
  tribe: string | null;
  data: Record<string, unknown>;
  createdAt: number;
};

async function addEvent(
  db: PGlite,
  playerId: string | null,
  kind: string,
  tribe: string | null,
  data: Record<string, unknown>,
  atMs = T0,
): Promise<number> {
  const res = await db.query<{ id: number | string }>(
    "select public.activity_event_add($1, $2, $3, $4::jsonb, $5::timestamptz) as id",
    [playerId, kind, tribe, JSON.stringify(data), iso(atMs)],
  );
  return Number(res.rows[0]?.id);
}

async function feed(db: PGlite, playerId: string, limit = 30, sinceId = 0): Promise<FeedRow[]> {
  const res = await db.query<{ feed: FeedRow[] }>(
    "select public.activity_feed($1, $2, $3) as feed",
    [playerId, limit, sinceId],
  );
  return res.rows[0]?.feed ?? [];
}

describe("0051 activity feed (ADR-0156)", () => {
  let db: PGlite;

  beforeEach(async () => {
    db = await createTestDb();
    await createProfile(db, USER_A);
    await createProfile(db, USER_B);
  });

  afterEach(async () => {
    await db.close();
  });

  it("returns the player's own events plus world events, newest first, never another player's", async () => {
    const mine = await addEvent(db, USER_A, "den_taken", "emberclaw", { biome: "swamp" }, T0);
    const world = await addEvent(db, null, "heart_broken", null, { biome: "reef" }, T0 + 1000);
    await addEvent(db, USER_B, "den_held", "tidewalkers", { biome: "jungle" }, T0 + 2000);
    await addEvent(db, null, "control_changed", "mossborn", { biome: "highlands" }, T0 + 3000);

    const rows = await feed(db, USER_A);
    expect(rows.map((row) => row.kind)).toEqual(["control_changed", "heart_broken", "den_taken"]);
    const worldRow = rows.find((row) => row.kind === "heart_broken");
    expect(worldRow).toMatchObject({ tribe: null, data: { biome: "reef" } });
    expect(worldRow?.id).toBeGreaterThan(mine);
    expect(rows.find((row) => row.kind === "den_taken")).toMatchObject({
      id: mine,
      tribe: "emberclaw",
    });
    expect(rows.some((row) => row.kind === "den_held")).toBe(false);
    expect(world).toBeGreaterThan(0);
    for (const row of rows) {
      expect(row.createdAt).toBeGreaterThan(0);
    }
  });

  it("honours the limit and the since cursor, and never returns a den key or domain", async () => {
    const first = await addEvent(db, USER_A, "den_yield", "mossborn", {
      biome: "swamp",
      shells: 2,
      material: "peat",
      materialCount: 1,
    });
    await addEvent(db, USER_A, "den_held", "emberclaw", { biome: "swamp" });
    await addEvent(db, USER_A, "den_taken", "emberclaw", { biome: "swamp" });

    expect(await feed(db, USER_A, 2)).toHaveLength(2);
    const newer = await feed(db, USER_A, 10, first);
    expect(newer.map((row) => row.kind)).toEqual(["den_taken", "den_held"]);

    const all = await feed(db, USER_A, 50);
    const text = JSON.stringify(all);
    expect(text).not.toContain("http");
    expect(text).not.toContain("wilds:");
    expect(text).not.toContain(".com");
    expect(all.find((row) => row.kind === "den_yield")?.data).toEqual({
      biome: "swamp",
      shells: 2,
      material: "peat",
      materialCount: 1,
    });
  });

  it("validates kind, data size and a missing player", async () => {
    await expect(addEvent(db, USER_A, "bogus", null, {})).rejects.toThrow(/unknown activity kind/i);
    await expect(addEvent(db, USER_A, "den_held", null, { blob: "x".repeat(600) })).rejects.toThrow(
      /small object/i,
    );
    await expect(
      addEvent(db, "33333333-3333-4333-8333-333333333333", "den_held", null, {}),
    ).rejects.toThrow(/does not exist/i);
  });

  it("accepts the event_end kind from migration 0110 (ADR-0330)", async () => {
    await addEvent(db, null, "event_end", null, { title: "Eclipse" }, T0);
    const rows = await feed(db, USER_A);
    expect(rows.find((row) => row.kind === "event_end")).toMatchObject({
      kind: "event_end",
      tribe: null,
      data: { title: "Eclipse" },
    });
  });

  it("prunes old events and keeps recent ones", async () => {
    await addEvent(db, USER_A, "den_held", null, {}, T0 - 30 * 24 * 3600 * 1000);
    await addEvent(db, USER_A, "den_held", null, {}, T0);
    const res = await db.query<{ n: number }>(
      "select public.activity_events_prune($1::timestamptz) as n",
      [iso(T0 - 7 * 24 * 3600 * 1000)],
    );
    expect(Number(res.rows[0]?.n)).toBe(1);
    expect(await feed(db, USER_A)).toHaveLength(1);
  });
});
