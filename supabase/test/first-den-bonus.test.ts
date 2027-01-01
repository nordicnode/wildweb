import type { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createProfile, createTestDb } from "./helpers";

// Migration 0104 (ADR-0315, Backlog B-04): the one-time first-den bonus.

const USER = "11111111-1111-4111-8111-111111111111";
const NOW = Date.UTC(2027, 0, 6, 12);

async function bonus(db: PGlite, biome: string) {
  const res = await db.query<{ result: Record<string, unknown> }>(
    "select public.first_den_bonus($1::uuid, $2, $3::timestamptz) as result",
    [USER, biome, new Date(NOW).toISOString()],
  );
  return res.rows[0]?.result as Record<string, unknown>;
}

describe("0104 first_den_bonus (ADR-0315)", () => {
  let db: PGlite;

  beforeEach(async () => {
    db = await createTestDb();
    await createProfile(db, USER, "Ada");
  });

  afterEach(async () => {
    await db.close();
  });

  it("pays Shells and the biome material once, then says already", async () => {
    const first = await bonus(db, "jungle");
    expect(first).toMatchObject({
      outcome: "granted",
      shells: 40,
      material: "vine",
      materialCount: 3,
    });
    const row = await db.query<{
      shells: number;
      materials: Record<string, number>;
      first_den_bonus_at: string;
    }>("select shells, materials, first_den_bonus_at from public.profiles where id = $1", [USER]);
    expect(row.rows[0]?.shells).toBe(40);
    expect(row.rows[0]?.materials.vine).toBe(3);
    expect(row.rows[0]?.first_den_bonus_at).toBeTruthy();

    const second = await bonus(db, "swamp");
    expect(second).toEqual({ outcome: "already" });
    const after = await db.query<{ shells: number; materials: Record<string, number> }>(
      "select shells, materials from public.profiles where id = $1",
      [USER],
    );
    expect(after.rows[0]?.shells).toBe(40);
    expect(after.rows[0]?.materials.peat).toBeUndefined();
  });

  it("returns profile_missing for an unknown profile and stays service_role only", async () => {
    const missing = await db.query<{ result: Record<string, unknown> }>(
      "select public.first_den_bonus($1::uuid, 'swamp', now()) as result",
      ["22222222-2222-4222-8222-222222222222"],
    );
    expect(missing.rows[0]?.result).toEqual({ outcome: "profile_missing" });
    const grants = await db.query<{ grantee: string }>(
      "select has_function_privilege('anon', 'public.first_den_bonus(uuid, text, timestamptz)', 'execute') as grantee",
    );
    expect(grants.rows[0]?.grantee).toBe(false);
  });
});
