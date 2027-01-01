import type { PGlite } from "@electric-sql/pglite";
import { HEART_STRIKE } from "@wildweb/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createProfile, createTestDb } from "./helpers";

// The Heart history ledger (0092, ADR-0280): heart_ledger() reports this and
// the last seven weeks' Hearts with damage by tribe and clan, the player's own
// part, the breaking blow and the season story chapters.

const USER_A = "11111111-1111-4111-8111-111111111111";
const USER_B = "22222222-2222-4222-8222-222222222222";
const WEEK_START = Date.UTC(2027, 0, 4, 0);
const REWARDS = {
  swamp: "bognewt",
  bazaar: "gilded-magpie",
  caverns: "glowmoth",
  reef: "reef-puffer",
  jungle: "canopy-howler",
  highlands: "highland-ibex",
};

interface PulseRow {
  state: { blight: { hearts: Array<{ id: number; cell: number; hp: number; maxHp: number }> } };
}

interface Ledger {
  week: number;
  seasonStartWeek: number;
  chapters: Array<{
    chapter: number;
    heartId: number;
    week: number;
    biome: string;
    region: string | null;
    clanName: string | null;
    brokenByTribe: string | null;
    defeatedAt: string | null;
  }>;
  hearts: Array<{
    id: number;
    week: number;
    hp: number;
    maxHp: number;
    damage: number;
    chapter: number | null;
    brokenByMe: boolean;
    brokenByTribe: string | null;
    region: string | null;
    myDamage: number;
    myStrikes: number;
    tribes: Array<{ tribe: string | null; damage: number; strikers: number }>;
    clans: Array<{ clanName: string; damage: number }>;
  }>;
}

function iso(ms: number): string {
  return new Date(ms).toISOString();
}

async function tickHearts(
  db: PGlite,
  nowMs: number,
): Promise<PulseRow["state"]["blight"]["hearts"]> {
  const res = await db.query<{ pulse: PulseRow }>(
    "select public.world_tick($1::timestamptz) as pulse",
    [iso(nowMs)],
  );
  return res.rows[0]?.pulse.state.blight.hearts ?? [];
}

async function strike(
  db: PGlite,
  args: { user: string; heart: number; requestId: string; damage: number; now: number },
): Promise<Record<string, unknown>> {
  const res = await db.query<{ r: Record<string, unknown> }>(
    `select public.heart_strike_apply($1::uuid, $2::bigint, $3::text, $4::int, $5::text,
       $6::jsonb, $7::int, $8::timestamptz, $9::int, $10::int, $11::int, $12::jsonb) as r`,
    [
      args.user,
      args.heart,
      args.requestId,
      args.damage,
      "seed-0123456789abcdef",
      JSON.stringify({ v: 2, sides: [] }),
      HEART_STRIKE.energyCost,
      iso(args.now),
      HEART_STRIKE.intervalMs,
      HEART_STRIKE.dailyCap,
      HEART_STRIKE.blightshards,
      JSON.stringify(REWARDS),
    ],
  );
  return res.rows[0]?.r as Record<string, unknown>;
}

async function ledger(db: PGlite, user: string, nowMs: number): Promise<Ledger> {
  const res = await db.query<{ r: Ledger }>(
    "select public.heart_ledger($1::uuid, $2::timestamptz) as r",
    [user, iso(nowMs)],
  );
  return res.rows[0]?.r as Ledger;
}

describe("heart ledger (0092)", () => {
  let db: PGlite;
  let heartId: number;
  let maxHp: number;

  beforeEach(async () => {
    db = await createTestDb();
    await createProfile(db, USER_A, "A");
    await createProfile(db, USER_B, "B");
    await db.query("update public.profiles set tribe_id = 'mossborn' where id = $1", [USER_A]);
    await db.query("update public.profiles set tribe_id = 'tidewalkers' where id = $1", [USER_B]);
    const hearts = await tickHearts(db, WEEK_START + 5 * 60_000);
    const first = hearts[0];
    if (!first) throw new Error("no heart placed");
    heartId = first.id;
    maxHp = first.maxHp;
  });

  afterEach(async () => {
    await db.close();
  });

  it("lists this week's Hearts with their HP and no chapters", async () => {
    const now = WEEK_START + 60_000;
    const result = await ledger(db, USER_A, now);
    expect(result.week).toBe(Math.floor(now / 3_600_000 / 168));
    expect(result.seasonStartWeek).toBe(Math.floor(result.week / 4) * 4);
    expect(result.chapters).toEqual([]);
    const heart = result.hearts.find((h) => h.id === heartId);
    expect(heart?.hp).toBe(maxHp);
    expect(heart?.myDamage).toBe(0);
    expect(heart?.chapter).toBeNull();
    expect(heart?.tribes).toEqual([]);
  });

  it("records damage by tribe, the breaking blow and the season chapter", async () => {
    const live = await db.query("update public.blight_hearts set hp = 100 where id = $1", [
      heartId,
    ]);
    expect(live.affectedRows ?? 0).toBeGreaterThanOrEqual(0);
    await strike(db, {
      user: USER_A,
      heart: heartId,
      requestId: "ledger-strike-01",
      damage: 12,
      now: WEEK_START + 60_000,
    });
    await db.query("update public.blight_hearts set hp = 1 where id = $1", [heartId]);
    const broke = await strike(db, {
      user: USER_B,
      heart: heartId,
      requestId: "ledger-strike-02",
      damage: 30,
      now: WEEK_START + 120_000,
    });
    expect(broke.broke).toBe(true);
    const now = WEEK_START + 180_000;

    const forB = await ledger(db, USER_B, now);
    const heart = forB.hearts.find((h) => h.id === heartId);
    expect(heart?.hp).toBe(0);
    expect(heart?.damage).toBe(maxHp);
    expect(heart?.chapter).toBe(1);
    expect(heart?.brokenByMe).toBe(true);
    expect(heart?.brokenByTribe).toBe("tidewalkers");
    expect(heart?.region).toBeNull();
    expect(heart?.tribes.map((t) => t.tribe).sort()).toEqual(["mossborn", "tidewalkers"]);
    const byTribe = new Map(heart?.tribes.map((t) => [t.tribe, t.damage]));
    expect(byTribe.get("mossborn")).toBe(12);
    expect(forB.chapters).toHaveLength(1);
    expect(forB.chapters[0]).toMatchObject({
      chapter: 1,
      heartId,
      brokenByTribe: "tidewalkers",
    });
    expect(forB.chapters[0]?.region).toBeNull();

    const forA = await ledger(db, USER_A, now);
    const mine = forA.hearts.find((h) => h.id === heartId);
    expect(mine?.brokenByMe).toBe(false);
    expect(mine?.myDamage).toBe(12);
    expect(mine?.myStrikes).toBe(1);
  });

  it("names the region in the chapter once a clan has named the land", async () => {
    // A two-member clan the striker joined over 24 h ago.
    const clan = await db.query<{ id: string }>(
      `insert into public.clans (tribe_id, name, banner_seed, created_by, created_at, member_count, active_members, cached_at)
       values ('mossborn', 'Fern Wardens', '0123456789abcdef0123456789abcdef', $1, $2::timestamptz, 2, 2, $2::timestamptz)
       returning id`,
      [USER_A, iso(WEEK_START - 48 * 3_600_000)],
    );
    const clanId = clan.rows[0]?.id as string;
    for (const player of [USER_A, USER_B]) {
      await db.query(
        `insert into public.clan_members (player_id, clan_id, rank, warband, joined_at, last_active_at, week, day_index)
         values ($1, $2, 'member', 1, $3::timestamptz, $3::timestamptz, 1, 1)`,
        [player, clanId, iso(WEEK_START - 48 * 3_600_000)],
      );
    }
    await db.query("update public.blight_hearts set hp = 5 where id = $1", [heartId]);
    const broke = await strike(db, {
      user: USER_A,
      heart: heartId,
      requestId: "ledger-region-01",
      damage: 30,
      now: WEEK_START + 60_000,
    });
    expect(broke.broke).toBe(true);
    const result = await ledger(db, USER_A, WEEK_START + 120_000);
    const chapter = result.chapters[0];
    expect(chapter?.chapter).toBe(1);
    expect(chapter?.clanName).toBe("Fern Wardens");
    expect(chapter?.region).toBeTruthy();
    const heart = result.hearts.find((h) => h.id === heartId);
    expect(heart?.region).toBe(chapter?.region);
    expect(heart?.clans).toEqual([{ clanName: "Fern Wardens", damage: 5 }]);
  });

  it("keeps the ledger function to the service role", async () => {
    const fn = await db.query<{ ok: boolean }>(
      `select has_function_privilege('anon', 'public.heart_ledger(uuid, timestamptz)', 'execute') as ok`,
    );
    expect(fn.rows[0]?.ok).toBe(false);
  });
});
