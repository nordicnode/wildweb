import type { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createProfile, createTestDb } from "./helpers";

// Migration 0046 (ADR-0145): the materials wallet and the once-per-site-per-
// day forage rule. forage_material grants one material from a biome pool the
// Worker rolls; grant_material adds a material the game grants (Blightshards).

const USER = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const NOW = new Date(Date.UTC(2027, 0, 1, 12)).toISOString();
const DAY = "2027-01-01";

type ForageResult = {
  outcome: string;
  material?: string;
  count?: number;
  forages_today?: number;
};

describe("materials and forage (migration 0046)", () => {
  let db: PGlite;

  beforeEach(async () => {
    db = await createTestDb();
    await createProfile(db, USER);
  });

  afterEach(async () => {
    await db.close();
  });

  const forage = async (
    userId: string,
    denKey: string,
    material: string,
    day = DAY,
    cap = 20,
  ): Promise<ForageResult> => {
    const result = await db.query<{ r: ForageResult }>(
      "select public.forage_material($1::uuid, $2, $3, $4::date, $5, $6::timestamptz) as r",
      [userId, denKey, material, day, cap, NOW],
    );
    return result.rows[0]?.r as ForageResult;
  };

  const covered = async (userId: string, material: string): Promise<number> => {
    const result = await db.query<{ count: number }>(
      "select coalesce((materials ->> $2)::int, 0) as count from public.profiles where id = $1",
      [userId, material],
    );
    return result.rows[0]?.count ?? 0;
  };

  it("grants one material into the shared materials wallet", async () => {
    const first = await forage(USER, "wilds:abc", "peat");
    expect(first).toEqual({ outcome: "foraged", material: "peat", count: 1, forages_today: 1 });
    expect(await covered(USER, "peat")).toBe(1);
  });

  it("allows one forage per site per day, but a second site or a new day pays again", async () => {
    expect((await forage(USER, "wilds:abc", "peat")).outcome).toBe("foraged");
    expect((await forage(USER, "wilds:abc", "reed")).outcome).toBe("already_foraged");
    expect(await covered(USER, "peat")).toBe(1);
    expect((await forage(USER, "wilds:def", "reed")).outcome).toBe("foraged");
    expect((await forage(USER, "wilds:abc", "peat", "2027-01-02")).outcome).toBe("foraged");
    expect(await covered(USER, "peat")).toBe(2);
  });

  it("keeps one player's forages apart from another's", async () => {
    expect((await forage(USER, "wilds:abc", "peat")).outcome).toBe("foraged");
    await createProfile(db, OTHER);
    expect((await forage(OTHER, "wilds:abc", "peat")).outcome).toBe("foraged");
    expect(await covered(USER, "peat")).toBe(1);
    expect(await covered(OTHER, "peat")).toBe(1);
  });

  it("stops at the daily cap", async () => {
    expect((await forage(USER, "wilds:a", "peat", DAY, 2)).outcome).toBe("foraged");
    expect((await forage(USER, "wilds:b", "peat", DAY, 2)).outcome).toBe("foraged");
    const capped = await forage(USER, "wilds:c", "peat", DAY, 2);
    expect(capped.outcome).toBe("daily_cap");
    expect(await covered(USER, "peat")).toBe(2);
    // A capped attempt does not burn the site for tomorrow.
    expect((await forage(USER, "wilds:c", "peat", "2027-01-02", 2)).outcome).toBe("foraged");
  });

  it("refuses a player without a profile and a malformed material id", async () => {
    const ghost = "33333333-3333-4333-8333-333333333333";
    expect((await forage(ghost, "wilds:abc", "peat")).outcome).toBe("profile_missing");
    expect((await forage(USER, "wilds:abc", "Peat!")).outcome).toBe("invalid");
    expect((await forage(USER, "wilds:abc", "peat", DAY, 0)).outcome).toBe("invalid");
    expect(await covered(USER, "peat")).toBe(1 - 1);
  });

  it("grant_material adds Blightshards without touching the forage rule", async () => {
    const granted = await db.query<{ r: ForageResult }>(
      "select public.grant_material($1::uuid, $2, $3, $4::timestamptz) as r",
      [USER, "blightshard", 2, NOW],
    );
    expect(granted.rows[0]?.r).toEqual({ outcome: "granted", material: "blightshard", count: 2 });
    await db.query("select public.grant_material($1::uuid, $2, $3, $4::timestamptz)", [
      USER,
      "blightshard",
      1,
      NOW,
    ]);
    expect(await covered(USER, "blightshard")).toBe(3);
    // A grant is not a forage: the site is still open today.
    expect((await forage(USER, "wilds:abc", "peat")).outcome).toBe("foraged");
    // And a forage cannot mint Blightshards: the capsule refuses an absurd count.
    const tooMany = await db.query<{ r: ForageResult }>(
      "select public.grant_material($1::uuid, $2, $3, $4::timestamptz) as r",
      [USER, "blightshard", 101, NOW],
    );
    expect(tooMany.rows[0]?.r.outcome).toBe("invalid");
    expect(await covered(USER, "blightshard")).toBe(3);
  });

  it("lets only the service role call the material functions", async () => {
    const rows = await db.query<{ anon: boolean; auth: boolean }>(
      `select has_function_privilege('anon', 'public.forage_material(uuid, text, text, date, int, timestamptz)', 'EXECUTE') as anon,
              has_function_privilege('authenticated', 'public.grant_material(uuid, text, int, timestamptz)', 'EXECUTE') as auth`,
    );
    expect(rows.rows[0]).toEqual({ anon: false, auth: false });
  });
});
