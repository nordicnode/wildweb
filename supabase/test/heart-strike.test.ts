import type { PGlite } from "@electric-sql/pglite";
import { HEART_STRIKE, heartPhase } from "@wildweb/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createProfile, createTestDb } from "./helpers";

// Blight Heart strikes in Postgres (0072, ADR-0215): the Heart's shared HP,
// phase transitions, Blightshards paid once on a break, idempotent redirects
// and the season story chapter.

const USER_A = "11111111-1111-4111-8111-111111111111";
const USER_B = "22222222-2222-4222-8222-222222222222";
const USER_C = "33333333-3333-4333-8333-333333333333";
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

interface StrikeArgs {
  user: string;
  heart: number;
  requestId: string;
  damage: number;
  now: number;
  cap?: number;
  shards?: number;
}

async function strike(db: PGlite, args: StrikeArgs): Promise<Record<string, unknown>> {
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
      args.cap ?? HEART_STRIKE.dailyCap,
      args.shards ?? HEART_STRIKE.blightshards,
      JSON.stringify(REWARDS),
    ],
  );
  return res.rows[0]?.r as Record<string, unknown>;
}

async function heartHp(db: PGlite, id: number): Promise<{ hp: number; max_hp: number }> {
  const res = await db.query<{ hp: number; max_hp: number }>(
    "select hp, max_hp from public.blight_hearts where id = $1",
    [id],
  );
  return res.rows[0] as { hp: number; max_hp: number };
}

async function setHeartHp(db: PGlite, id: number, hp: number): Promise<void> {
  await db.query("update public.blight_hearts set hp = $2 where id = $1", [id, hp]);
}

async function materials(db: PGlite, user: string): Promise<Record<string, number>> {
  const res = await db.query<{ materials: Record<string, number> }>(
    "select materials from public.profiles where id = $1",
    [user],
  );
  return res.rows[0]?.materials ?? {};
}

async function addClan(
  db: PGlite,
  tribe: string,
  name: string,
  players: string[],
  joinedAt: number,
): Promise<string> {
  const clan = await db.query<{ id: string }>(
    `insert into public.clans (tribe_id, name, banner_seed, created_by, created_at, member_count, active_members, cached_at)
     values ($1, $2, '0123456789abcdef0123456789abcdef', $3, $4::timestamptz, $5, $5, $4::timestamptz)
     returning id`,
    [tribe, name, players[0], iso(joinedAt), players.length],
  );
  const id = clan.rows[0]?.id as string;
  for (const player of players) {
    await db.query(
      `insert into public.clan_members (player_id, clan_id, rank, warband, joined_at, last_active_at, week, day_index)
       values ($1, $2, 'member', 1, $3::timestamptz, $3::timestamptz, 1, 1)`,
      [player, id, iso(joinedAt)],
    );
  }
  return id;
}

describe("heart strikes (0072)", () => {
  let db: PGlite;
  let heartId: number;
  let maxHp: number;

  beforeEach(async () => {
    db = await createTestDb();
    await createProfile(db, USER_A, "A");
    await createProfile(db, USER_B, "B");
    await createProfile(db, USER_C, "C");
    const hearts = await tickHearts(db, WEEK_START + 5 * 60_000);
    const first = hearts[0];
    if (!first) {
      throw new Error("no heart placed");
    }
    heartId = first.id;
    maxHp = first.maxHp;
  });

  afterEach(async () => {
    await db.close();
  });

  it("heart_phase matches the shared phase thresholds", async () => {
    const cases: Array<[number, number]> = [
      [300, 300],
      [201, 300],
      [200, 300],
      [150, 300],
      [101, 300],
      [100, 300],
      [99, 300],
      [0, 300],
      [500, 0],
    ];
    for (const [hp, max] of cases) {
      const res = await db.query<{ p: number }>("select public.heart_phase($1, $2) as p", [
        hp,
        max,
      ]);
      expect(res.rows[0]?.p, `${hp}/${max}`).toBe(heartPhase(hp, max));
    }
  });

  it("a strike feeds the shared HP, spends energy and records the contribution", async () => {
    const before = await heartHp(db, heartId);
    const first = await strike(db, {
      user: USER_A,
      heart: heartId,
      requestId: "strike-aaaa-0001",
      damage: 18,
      now: WEEK_START + 60_000,
    });
    expect(first.outcome).toBe("struck");
    expect(first.damage).toBe(18);
    expect((first.heart as { hp: number }).hp).toBe(before.hp - 18);
    expect(first.energy).toBe(12 - HEART_STRIKE.energyCost);
    expect(first.broke).toBe(false);

    // A second striker feeds the same shared HP.
    const second = await strike(db, {
      user: USER_B,
      heart: heartId,
      requestId: "strike-bbbb-0001",
      damage: 22,
      now: WEEK_START + 120_000,
    });
    expect(second.outcome).toBe("struck");
    expect((second.heart as { hp: number }).hp).toBe(before.hp - 18 - 22);
    expect(await heartHp(db, heartId)).toEqual({ hp: before.hp - 40, max_hp: maxHp });

    const contrib = await db.query<{ damage: number; strikes: number }>(
      "select damage, strikes from public.blight_heart_contributions where heart_id = $1 and player_id = $2",
      [heartId, USER_A],
    );
    expect(contrib.rows[0]).toEqual({ damage: 18, strikes: 1 });
  });

  it("moves the Heart's phase by HP", async () => {
    // Half HP is Raging; a quarter of the Heart in damage leaves it at Last stand.
    await setHeartHp(db, heartId, Math.floor(maxHp / 2));
    const res = await strike(db, {
      user: USER_A,
      heart: heartId,
      requestId: "strike-phase-001",
      damage: Math.floor(maxHp / 4),
      now: WEEK_START + 60_000,
    });
    expect(res.phase_before).toBe(2);
    expect(res.phase_after).toBe(3);
    expect(res.broke).toBe(false);
  });

  it("pays Blightshards once to every striker when the Heart breaks", async () => {
    await setHeartHp(db, heartId, 10);
    // A chips the Heart, then B lands the breaking blow.
    await strike(db, {
      user: USER_A,
      heart: heartId,
      requestId: "strike-break-01",
      damage: 4,
      now: WEEK_START + 60_000,
    });
    const broke = await strike(db, {
      user: USER_B,
      heart: heartId,
      requestId: "strike-break-02",
      damage: 30,
      now: WEEK_START + 120_000,
    });
    expect(broke.outcome).toBe("struck");
    expect(broke.broke).toBe(true);
    expect(broke.damage).toBe(6); // capped at the Heart's remaining HP
    expect(broke.rewarded).toBe(2);
    expect(await materials(db, USER_A)).toEqual({ blightshard: HEART_STRIKE.blightshards });
    expect(await materials(db, USER_B)).toEqual({ blightshard: HEART_STRIKE.blightshards });
    expect(await materials(db, USER_C)).toEqual({});
    const eggs = await db.query<{ owner_id: string }>(
      "select owner_id from public.eggs where domain = $1 order by owner_id",
      [`blight:heart:${heartId}`],
    );
    expect(eggs.rows.map((r) => r.owner_id)).toEqual([USER_A, USER_B]);

    // A retry of the breaking request never pays twice.
    const retry = await strike(db, {
      user: USER_B,
      heart: heartId,
      requestId: "strike-break-02",
      damage: 30,
      now: WEEK_START + 180_000,
    });
    expect(retry.outcome).toBe("duplicate");
    expect(await materials(db, USER_A)).toEqual({ blightshard: HEART_STRIKE.blightshards });

    // A new request against the broken Heart is refused.
    const gone = await strike(db, {
      user: USER_C,
      heart: heartId,
      requestId: "strike-break-03",
      damage: 5,
      now: WEEK_START + 240_000,
    });
    expect(gone.outcome).toBe("heart_gone");
  });

  it("answers a retried request with the stored strike and never damages twice", async () => {
    const before = await heartHp(db, heartId);
    const first = await strike(db, {
      user: USER_A,
      heart: heartId,
      requestId: "strike-retry-001",
      damage: 15,
      now: WEEK_START + 60_000,
    });
    expect(first.outcome).toBe("struck");
    const retry = await strike(db, {
      user: USER_A,
      heart: heartId,
      requestId: "strike-retry-001",
      damage: 15,
      now: WEEK_START + 61_000,
    });
    expect(retry.outcome).toBe("duplicate");
    const stored = retry.stored as { result: { damage: number; heart: { hp: number } } };
    expect(stored.result.damage).toBe(15);
    expect(stored.result.heart.hp).toBe(before.hp - 15);
    expect(await heartHp(db, heartId)).toEqual({ hp: before.hp - 15, max_hp: maxHp });
    const profile = await db.query<{ energy: number }>(
      "select energy from public.profiles where id = $1",
      [USER_A],
    );
    expect(profile.rows[0]?.energy).toBe(12 - HEART_STRIKE.energyCost);
  });

  it("enforces the strike interval, the daily cap and energy", async () => {
    const now = WEEK_START + 60_000;
    await strike(db, {
      user: USER_A,
      heart: heartId,
      requestId: "strike-limit-001",
      damage: 5,
      now,
    });
    const throttled = await strike(db, {
      user: USER_A,
      heart: heartId,
      requestId: "strike-limit-002",
      damage: 5,
      now: now + 1_000,
    });
    expect(throttled.outcome).toBe("throttled");
    const capped = await strike(db, {
      user: USER_A,
      heart: heartId,
      requestId: "strike-limit-003",
      damage: 5,
      now: now + 10_000,
      cap: 1,
    });
    expect(capped.outcome).toBe("daily_cap");
    await db.query("update public.profiles set energy = 1 where id = $1", [USER_A]);
    const low = await strike(db, {
      user: USER_A,
      heart: heartId,
      requestId: "strike-limit-004",
      damage: 5,
      now: now + 20_000,
    });
    expect(low.outcome).toBe("insufficient_energy");
  });

  it("names the region for the top clan and reports the season story chapter", async () => {
    // A's clan has two members who joined over 24 h ago; the break names the land.
    await addClan(db, "mossborn", "Fern Wardens", [USER_A, USER_B], WEEK_START - 48 * 3_600_000);
    await setHeartHp(db, heartId, 10);
    await strike(db, {
      user: USER_A,
      heart: heartId,
      requestId: "strike-clan-001",
      damage: 4,
      now: WEEK_START + 60_000,
    });
    const broke = await strike(db, {
      user: USER_B,
      heart: heartId,
      requestId: "strike-clan-002",
      damage: 30,
      now: WEEK_START + 120_000,
    });
    expect(broke.broke).toBe(true);
    expect(broke.chapter).toBe(1);
    const named = broke.named_region as { name: string; clan_name: string } | null;
    expect(named?.clan_name).toBe("Fern Wardens");
    expect(named?.name.length).toBeGreaterThan(0);
    const landmarks = await db.query<{ name: string; heart_id: number }>(
      "select name, heart_id from public.landmark_names where cell = (select cell from public.blight_hearts where id = $1)",
      [heartId],
    );
    expect(landmarks.rows[0]).toEqual({ name: named?.name, heart_id: heartId });
  });

  it("records the ceremony in the activity Log and keeps the kinds closed", async () => {
    const res = await db.query<{ id: number }>(
      `select public.activity_event_add(null, 'heart_ceremony', null, $1::jsonb, $2::timestamptz) as id`,
      [
        JSON.stringify({ biome: "caverns", region: "Glowmere", clan: "Fernwatch", chapter: 2 }),
        iso(WEEK_START + 60_000),
      ],
    );
    expect(Number(res.rows[0]?.id)).toBeGreaterThan(0);
    await expect(
      db.query(
        `select public.activity_event_add(null, 'not_a_kind', null, '{}'::jsonb, $1::timestamptz)`,
        [iso(WEEK_START + 60_000)],
      ),
    ).rejects.toThrow(/unknown activity kind/);
  });

  it("keeps the strike function and table to the service role", async () => {
    const fn = await db.query<{ ok: boolean }>(
      `select has_function_privilege('anon', 'public.heart_strike_apply(uuid, bigint, text, int, text, jsonb, int, timestamptz, int, int, int, jsonb)', 'execute') as ok`,
    );
    expect(fn.rows[0]?.ok).toBe(false);
    const table = await db.query<{ ok: boolean }>(
      "select has_table_privilege('anon', 'public.blight_heart_strikes', 'select') as ok",
    );
    expect(table.rows[0]?.ok).toBe(false);
  });
});
