import type { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createProfile, createTestDb } from "./helpers";

// Migration 0140 (ADR-0575): gift_material moves materials between clanmates
// atomically, once a day, with age and balance gates.

const USER = "11111111-1111-4111-8111-111111111111";
const MATE = "22222222-2222-4222-8222-222222222222";
const OUTSIDER = "33333333-3333-4333-8333-333333333333";
const NOW = new Date(Date.UTC(2027, 0, 10, 12)).toISOString();
const OLD = new Date(Date.UTC(2027, 0, 1, 12)).toISOString();
const DAY = "2027-01-10";

type GiftResult = { outcome: string; balance?: number };

describe("gifting (migration 0140)", () => {
  let db: PGlite;

  beforeEach(async () => {
    db = await createTestDb();
    for (const [id, name] of [
      [USER, "Ada"],
      [MATE, "Bo"],
      [OUTSIDER, "Cy"],
    ] as const) {
      await createProfile(db, id, name);
    }
    await db.query("update public.profiles set created_at = $1::timestamptz", [OLD]);
    await db.query("update public.profiles set materials = '{\"peat\": 8}'::jsonb where id = $1", [
      USER,
    ]);
    const clan = await db.query<{ id: string }>(
      `insert into public.clans (tribe_id, name, banner_seed, created_by, created_at, member_count, active_members, cached_at)
       values ('mossborn', 'Amber Wardens', '0123456789abcdef0123456789abcdef', $1, $2::timestamptz, 2, 2, $2::timestamptz)
       returning id`,
      [USER, OLD],
    );
    for (const player of [USER, MATE]) {
      await db.query(
        `insert into public.clan_members (player_id, clan_id, rank, warband, joined_at, last_active_at, week, day_index)
         values ($1, $2, 'member', 1, $3::timestamptz, $3::timestamptz, 1, 1)`,
        [player, clan.rows[0]?.id, OLD],
      );
    }
  });

  afterEach(async () => {
    await db.close();
  });

  const gift = async (to: string, count: number, day = DAY): Promise<GiftResult> => {
    const result = await db.query<{ r: GiftResult }>(
      "select public.gift_material($1::uuid, $2::uuid, 'peat', $3, $4::date, 1, 5, 3, $5::timestamptz) as r",
      [USER, to, count, day, NOW],
    );
    return result.rows[0]?.r as GiftResult;
  };

  const peat = async (id: string): Promise<number> => {
    const result = await db.query<{ count: number }>(
      "select coalesce((materials ->> 'peat')::int, 0) as count from public.profiles where id = $1",
      [id],
    );
    return result.rows[0]?.count ?? 0;
  };

  it("moves counts atomically and caps at one gift a day", async () => {
    expect(await gift(MATE, 3)).toMatchObject({ outcome: "gifted", balance: 5 });
    expect(await peat(USER)).toBe(5);
    expect(await peat(MATE)).toBe(3);
    expect((await gift(MATE, 1)).outcome).toBe("daily_cap");
    expect((await gift(MATE, 1, "2027-01-11")).outcome).toBe("gifted");
  });

  it("refuses recipient_full instead of destroying overflow past the cap", async () => {
    await db.query(
      "update public.profiles set materials = '{\"peat\": 999}'::jsonb where id = $1",
      [MATE],
    );
    expect((await gift(MATE, 2)).outcome).toBe("recipient_full");
    expect(await peat(USER)).toBe(8);
    expect(await peat(MATE)).toBe(999);
    // Refusal leaves today's gift unused; exactly to the cap still works.
    expect((await gift(MATE, 1)).outcome).toBe("gifted");
    expect(await peat(MATE)).toBe(1000);
  });

  it("blocks self, non-clanmate, too-big, insufficient and too-new", async () => {
    expect((await gift(USER, 1)).outcome).toBe("self_gift");
    expect((await gift(OUTSIDER, 1)).outcome).toBe("not_clanmate");
    expect((await gift(MATE, 6)).outcome).toBe("too_big");
    expect((await gift(MATE, 5)).outcome).toBe("gifted");
    await db.query("update public.profiles set created_at = $1::timestamptz where id = $2", [
      NOW,
      MATE,
    ]);
    expect((await gift(MATE, 1, "2027-01-11")).outcome).toBe("account_too_new");
    expect(await peat(USER)).toBe(3);
  });
});
