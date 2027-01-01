import type { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createTestDb } from "./helpers";

// Migration 0065 (ADR-0186): the living-world rumour sifters.

const HOUR_MS = 60 * 60 * 1000;
// 2027-01-06T12:00Z, a Wednesday.
const BASE = Date.UTC(2027, 0, 6, 12);
const iso = (ms: number) => new Date(ms).toISOString();

async function rpc<T>(db: PGlite, sql: string, params: unknown[]): Promise<T> {
  const res = await db.query<{ result: T }>(sql, params);
  return res.rows[0]?.result as T;
}

async function sift(
  db: PGlite,
  at: number,
  abundance: Record<string, Record<string, number>>,
  migrations: Array<{ species: string; from: string; to: string; until: number }> = [],
) {
  return rpc<number>(
    db,
    "select public.rumour_sift($1::timestamptz, $2::jsonb, $3::jsonb, null) as result",
    [iso(at), JSON.stringify(abundance), JSON.stringify(migrations)],
  );
}

async function rumours(db: PGlite) {
  const res = await db.query<{ data: Record<string, unknown>; created_at: string }>(
    "select data, created_at from public.activity_events where kind = 'rumour' order by id",
  );
  return res.rows;
}

describe("0065 rumour sifters (ADR-0186)", () => {
  let db: PGlite;

  beforeEach(async () => {
    db = await createTestDb();
  });

  afterEach(async () => {
    await db.close();
  });

  it("sifts forward and backward rumours from abundance, herds and dens", async () => {
    const herd = [{ species: "glowmoth", from: "swamp", to: "reef", until: BASE + 6 * HOUR_MS }];
    const added = await sift(
      db,
      BASE,
      { swamp: { bognewt: 1800 }, caverns: { glowmoth: 120 }, reef: { "reef-puffer": 1000 } },
      herd,
    );
    // herd, swarm (bognewt 1.8), thin (glowmoth 0.12) and blight is not fed here.
    expect(added).toBeGreaterThanOrEqual(3);
    const rows = await rumours(db);
    const topics = rows.map((row) => row.data.topic);
    expect(topics).toContain("herd");
    expect(topics).toContain("swarm");
    expect(topics).toContain("thin");
    const herdRow = rows.find((row) => row.data.topic === "herd");
    expect(herdRow?.data.text).toBe(
      "A herd of Glowmoths is crossing into the Reef. Go and see them before they move on.",
    );
    expect(herdRow?.data.biome).toBe("reef");
    expect(herdRow?.data.until).toBeGreaterThan(BASE);

    // Den flips and a broken Heart come from activity the server already holds.
    for (let i = 0; i < 3; i++) {
      await rpc(
        db,
        "select public.activity_event_add(null, 'den_taken', null, $1::jsonb, $2::timestamptz) as result",
        [JSON.stringify({ biome: "jungle" }), iso(BASE - i * 60_000)],
      );
    }
    await rpc(
      db,
      "select public.activity_event_add(null, 'heart_broken', null, $1::jsonb, $2::timestamptz) as result",
      [JSON.stringify({ biome: "highlands" }), iso(BASE - 3_600_000)],
    );
    const more = await sift(db, BASE + HOUR_MS, { swamp: { bognewt: 1000 } });
    expect(more).toBe(2);
    const extra = (await rumours(db)).map((row) => row.data.topic);
    expect(extra).toContain("flips");
    expect(extra).toContain("hearts");
  });

  it("says the same thing only once every six hours and never more than five an hour", async () => {
    const abundance = {
      swamp: { bognewt: 1900 },
      caverns: { glowmoth: 100 },
    };
    await sift(db, BASE, abundance);
    const firstCount = (await rumours(db)).length;
    expect(firstCount).toBeGreaterThan(0);
    expect(await sift(db, BASE, abundance)).toBe(0);
    expect((await rumours(db)).length).toBe(firstCount);

    // After six hours the same rumour may be spoken again, and the hourly cap holds.
    await db.query("delete from public.activity_events where kind = 'rumour'");
    for (let i = 0; i < 6; i++) {
      await rpc(
        db,
        "select public.activity_event_add(null, 'den_taken', null, $1::jsonb, $2::timestamptz) as result",
        [JSON.stringify({ biome: `biome${i}` }), iso(BASE)],
      );
    }
    const added = await sift(db, BASE + 6 * HOUR_MS + 1, abundance);
    expect(added).toBeLessThanOrEqual(5);
    expect(await sift(db, BASE + 6 * HOUR_MS + 2, abundance)).toBe(0);
  });

  it("accepts the rumour kind on the shared writer and rejects unknown ones", async () => {
    const id = await rpc<number>(
      db,
      "select public.activity_event_add(null, 'rumour', null, $1::jsonb, $2::timestamptz) as result",
      [JSON.stringify({ biome: "swamp", text: "Example." }), iso(BASE)],
    );
    expect(Number(id)).toBeGreaterThan(0);
    await expect(
      rpc(
        db,
        "select public.activity_event_add(null, 'gossip', null, '{}'::jsonb, $1::timestamptz) as result",
        [iso(BASE)],
      ),
    ).rejects.toThrow(/unknown activity kind/i);
  });

  it("world_tick speaks a herd rumour and never stores a domain or a den key", async () => {
    const res = await db.query<{ pulse: unknown }>(
      "select public.world_tick($1::timestamptz) as pulse",
      [iso(BASE)],
    );
    expect(res.rows[0]?.pulse).toBeTruthy();
    const rows = await rumours(db);
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      const text = String(row.data.text ?? "");
      expect(text.length).toBeGreaterThan(10);
      expect(text).not.toContain("http");
      expect(text).not.toContain("www.");
      expect(text).not.toContain(".com");
      expect(text).not.toContain("wilds:");
      expect(text).not.toMatch(/\b[0-9a-f]{16,}\b/);
    }
  });


  it("whispers about dens that paid, a control change and a world event", async () => {
    for (let i = 0; i < 3; i++) {
      await rpc(
        db,
        "select public.activity_event_add($1::uuid, 'den_yield', null, $2::jsonb, $3::timestamptz) as result",
        ["11111111-1111-4111-8111-111111111111", JSON.stringify({ biome: "bazaar", shells: 12 }), iso(BASE - i * 60_000)],
      );
    }
    await expect(
      rpc(
        db,
        "select public.activity_event_add($1::uuid, 'den_yield', null, '{}'::jsonb, $2::timestamptz) as result",
        ["11111111-1111-4111-8111-111111111111", iso(BASE)],
      ),
    ).rejects.toThrow();
    await db.query(
      "insert into public.profiles (id, display_name) values ($1, 'Ada') on conflict do nothing",
      ["11111111-1111-4111-8111-111111111111"],
    );
    await rpc(
      db,
      "select public.activity_event_add($1::uuid, 'den_yield', null, $2::jsonb, $3::timestamptz) as result",
      ["11111111-1111-4111-8111-111111111111", JSON.stringify({ biome: "bazaar", shells: 12 }), iso(BASE - 3_600_000)],
    );
    await rpc(
      db,
      "select public.activity_event_add(null, 'control_changed', 'mossborn', $1::jsonb, $2::timestamptz) as result",
      [JSON.stringify({ biome: "swamp" }), iso(BASE - 7_200_000)],
    );
    await rpc(
      db,
      "select public.activity_event_add(null, 'event_start', null, $1::jsonb, $2::timestamptz) as result",
      [JSON.stringify({ title: "Starfall" }), iso(BASE - 1_800_000)],
    );
    await sift(db, BASE, { swamp: { bognewt: 1000 } });
    const rows = await rumours(db);
    const texts = rows.map((row) => String(row.data.text));
    expect(texts).toContain("Dens in the Bazaar are paying their guards well today.");
    expect(texts).toContain(
      "The Mossborn tribe now holds the Swamp. Their dens are the ones to test.",
    );
    expect(texts).toContain("An event is on: Starfall. Go and join in.");
    for (const text of texts) {
      expect(text).not.toContain("http");
      expect(text).not.toContain(".com");
    }
  });
});
