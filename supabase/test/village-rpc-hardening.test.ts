import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createProfile, createTestDb } from "./helpers";

// Migration 0150 (board task #65, ADR-0578): village RPC hardening F1-F4
// from the #315 security audit, whose it.fails findings flip to plain `it`
// here. F1 curated village-key shape, F2 p_utc_day bound to p_now (+/-1 day
// grace), F3 bonus-material catalogue allowlist, F4 reward floor 12.

const DAY = "2027-01-04";
const NOW = "2027-01-04T12:00:00.000Z";
const USER = "11111111-1111-4111-8111-111111111111";
const BUCKET = "wilds:bazaar:0a1b";

async function rpc<T>(db: PGlite, sql: string, params: unknown[] = []): Promise<T> {
  const res = await db.query<{ r: T }>(sql, params);
  return res.rows[0]?.r as T;
}

function claim(
  db: PGlite,
  options: { day?: string; shells?: number; bonusMaterial?: string | null; bucket?: string } = {},
) {
  return rpc<Record<string, unknown>>(
    db,
    `select public.village_claim(
       p_user_id => $1::uuid, p_utc_day => $2::date, p_bucket16 => $3,
       p_kind => 'delivery', p_shells => $4::int, p_material => 'peat',
       p_material_count => 1, p_bonus_material => $5,
       p_now => $6::timestamptz) as r`,
    [
      USER,
      options.day ?? DAY,
      options.bucket ?? BUCKET,
      options.shells ?? 15,
      options.bonusMaterial ?? null,
      NOW,
    ],
  );
}

function donate(
  db: PGlite,
  options: { day?: string; shells?: number; villageKey?: string | null } = {},
) {
  return rpc<Record<string, unknown>>(
    db,
    `select public.village_donate(
       p_user_id => $1::uuid, p_utc_day => $2::date, p_bucket16 => $3,
       p_shells => $4::int, p_now => $5::timestamptz,
       p_village_key => $6) as r`,
    [USER, options.day ?? DAY, BUCKET, options.shells ?? 10, NOW, options.villageKey ?? null],
  );
}

describe("village RPC hardening (0150)", () => {
  let db: PGlite;

  beforeEach(async () => {
    db = await createTestDb();
    await createProfile(db, USER);
    await db.query(
      "update public.profiles set shells = 100, materials = '{\"peat\": 5}'::jsonb where id = $1",
      [USER],
    );
  });

  afterEach(async () => {
    await db.close();
  });

  it("F1: refuses to store a URL or arbitrary string as a village key (ADR-0043)", async () => {
    for (const key of [
      "https://example.com/some/path?x=1",
      "example.com/path",
      "Example.COM",
      "exam ple.com",
      "example",
      "-example.com",
      "wilds:bazaar:0a1b",
    ]) {
      const result = await donate(db, { villageKey: key });
      expect(result.outcome, key).toBe("invalid");
    }
    const rows = await db.query("select key from public.villages");
    expect(rows.rows).toEqual([]);
    const ok = await donate(db, { villageKey: "example.com" });
    expect(ok.outcome).toBe("donated");
  });

  it("F1: villages table check rejects a URL key on direct insert", async () => {
    await expect(
      db.query("insert into public.villages (key, updated_hour) values ($1, 1)", [
        "https://example.com/x?y=1",
      ]),
    ).rejects.toThrow();
  });

  it("F2: binds the daily-cap day to p_now in village_claim and village_donate", async () => {
    const claimed = await claim(db, { day: "2020-01-01" });
    expect(claimed.outcome).toBe("invalid");
    const donated = await donate(db, { day: "2019-06-01", shells: 50 });
    expect(donated.outcome).toBe("invalid");
    const future = await donate(db, { day: "2027-01-07" });
    expect(future.outcome).toBe("invalid");
  });

  it("F2: allows one day of grace either side of p_now", async () => {
    const yesterday = await donate(db, { day: "2027-01-03", villageKey: "example.com" });
    expect(yesterday.outcome).toBe("donated");
    const tomorrow = await claim(db, { day: "2027-01-05" });
    expect(tomorrow.outcome).toBe("claimed");
  });

  it("F3: refuses a bonus material outside the catalogue", async () => {
    const result = await claim(db, { bonusMaterial: "not-a-real-material" });
    expect(result.outcome).toBe("invalid");
    const profile = await db.query<{ materials: Record<string, number> }>(
      "select materials from public.profiles where id = $1",
      [USER],
    );
    expect(profile.rows[0]?.materials).not.toHaveProperty("not-a-real-material");
    const ok = await claim(db, { bonusMaterial: "brass", bucket: "wilds:reef:2c3d" });
    expect(ok.outcome).toBe("claimed");
  });

  it("F4: keeps the claim reward inside the documented 12-18 band", async () => {
    const result = await claim(db, { shells: 1 });
    expect(result.reward_shells as number).toBeGreaterThanOrEqual(12);
    expect(result.reward_shells as number).toBeLessThanOrEqual(18);
  });

  it("F1: village_tick skips synthetic egg keys instead of aborting world_tick", async () => {
    // Blight/world-boss/quest eggs carry synthetic domains, not villages.
    // village_actor_counts must filter them out, or village_tick upserts
    // one into villages and the F1 table check aborts the hourly tick.
    await db.query(
      `insert into public.eggs (owner_id, species_id, domain, found_at) values
         ($1, 'bognewt', 'blight:heart:1', '2027-01-04T11:30:00.000Z'),
         ($1, 'bognewt', 'example.com', '2027-01-04T11:30:00.000Z')`,
      [USER],
    );
    const counts = await db.query<{ key: string; players: number }>(
      `select key, players from public.village_actor_counts(
         '2027-01-04T11:00:00.000Z'::timestamptz, '2027-01-04T12:00:00.000Z'::timestamptz)`,
    );
    expect(counts.rows).toEqual([{ key: "example.com", players: 1 }]);
    await db.query("select public.world_tick($1::timestamptz)", [NOW]);
    const rows = await db.query<{ key: string }>("select key from public.villages order by key");
    expect(rows.rows).toEqual([{ key: "example.com" }]);
  });

  it("migration 0150 is idempotent: applying it again changes nothing", async () => {
    const dir = fileURLToPath(new URL("../migrations/", import.meta.url));
    const sql = await readFile(join(dir, "0150_village_rpc_hardening.sql"), "utf8");
    await db.exec(sql);
    await db.exec(sql);
    const result = await claim(db, { shells: 1 });
    expect(result.outcome).toBe("claimed");
    expect(result.reward_shells as number).toBe(12);
  });
});
