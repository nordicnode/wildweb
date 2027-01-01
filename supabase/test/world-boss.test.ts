import type { PGlite } from "@electric-sql/pglite";
import { WORLD_BOSS, worldBossFor } from "@wildweb/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createProfile, createTestDb } from "./helpers";

// World bosses in Postgres (0094, ADR-0283): the week's boss is opened once,
// a strike feeds its shared HP under the profile lock, and the fall pays every
// striker once in existing economies only (Blightshards, Shells, full energy).

const USER_A = "11111111-1111-4111-8111-111111111111";
const USER_B = "22222222-2222-4222-8222-222222222222";
const WEEK = 2974;
const BOSS = worldBossFor(WEEK);
const OPEN_AT = BOSS.opensAt + 3_600_000;
const REWARDS = {
  blightshards: WORLD_BOSS.rewards.blightshards,
  top_shards: WORLD_BOSS.rewards.topShards,
  shells: WORLD_BOSS.rewards.shells,
};

function iso(ms: number): string {
  return new Date(ms).toISOString();
}

async function ensure(db: PGlite, week = WEEK, name = BOSS.name): Promise<Record<string, unknown>> {
  const res = await db.query<{ r: Record<string, unknown> }>(
    `select public.world_boss_ensure($1::int, $2::text, $3::text, $4::text, $5::int,
       $6::timestamptz, $7::timestamptz, $8::timestamptz) as r`,
    [
      week,
      BOSS.biome,
      BOSS.speciesId,
      name,
      BOSS.maxHp,
      iso(BOSS.opensAt),
      iso(BOSS.closesAt),
      iso(OPEN_AT),
    ],
  );
  return res.rows[0]?.r as Record<string, unknown>;
}

interface StrikeArgs {
  user: string;
  requestId: string;
  damage: number;
  now: number;
  week?: number;
  cap?: number;
  cost?: number;
}

async function strike(db: PGlite, args: StrikeArgs): Promise<Record<string, unknown>> {
  const res = await db.query<{ r: Record<string, unknown> }>(
    `select public.world_boss_strike_apply($1::uuid, $2::int, $3::text, $4::int, $5::text,
       $6::jsonb, $7::int, $8::timestamptz, $9::int, $10::int, $11::jsonb) as r`,
    [
      args.user,
      args.week ?? WEEK,
      args.requestId,
      args.damage,
      "seed-0123456789abcdef",
      JSON.stringify({ v: 2, sides: [] }),
      args.cost ?? WORLD_BOSS.energyCost,
      iso(args.now),
      WORLD_BOSS.intervalMs,
      args.cap ?? WORLD_BOSS.dailyCap,
      JSON.stringify(REWARDS),
    ],
  );
  return res.rows[0]?.r as Record<string, unknown>;
}

async function bossHp(db: PGlite, week = WEEK): Promise<{ hp: number; max_hp: number }> {
  const res = await db.query<{ hp: number; max_hp: number }>(
    "select hp, max_hp from public.world_bosses where week = $1",
    [week],
  );
  return res.rows[0] as { hp: number; max_hp: number };
}

async function profile(
  db: PGlite,
  user: string,
): Promise<{ shells: number; energy: number; materials: Record<string, number> }> {
  const res = await db.query<{
    shells: number;
    energy: number;
    materials: Record<string, number>;
  }>("select shells, energy, materials from public.profiles where id = $1", [user]);
  return res.rows[0] as { shells: number; energy: number; materials: Record<string, number> };
}

describe("world bosses (0094)", () => {
  let db: PGlite;

  beforeEach(async () => {
    db = await createTestDb();
    await createProfile(db, USER_A, "A");
    await createProfile(db, USER_B, "B");
  });

  afterEach(async () => {
    await db.close();
  });

  it("opens the week's boss once and answers the stored one to later callers", async () => {
    const first = await ensure(db);
    expect(first.week).toBe(WEEK);
    expect(first.biome).toBe(BOSS.biome);
    expect(first.species_id).toBe(BOSS.speciesId);
    expect(first.name).toBe(BOSS.name);
    expect(first.hp).toBe(WORLD_BOSS.maxHp);
    expect(first.max_hp).toBe(WORLD_BOSS.maxHp);
    expect(first.defeated_at).toBeNull();
    const second = await ensure(db, WEEK, "another name");
    expect(second.name).toBe(BOSS.name);
    expect(second.hp).toBe(WORLD_BOSS.maxHp);
    const rows = await db.query("select 1 from public.world_bosses where week = $1", [WEEK]);
    expect(rows.rows).toHaveLength(1);
  });

  it("feeds the shared HP, spends energy and records the strike", async () => {
    await ensure(db);
    const first = await strike(db, {
      user: USER_A,
      requestId: "boss-aaaa-0001",
      damage: 18,
      now: OPEN_AT,
    });
    expect(first.outcome).toBe("struck");
    expect(first.damage).toBe(18);
    expect(first.hp).toBe(WORLD_BOSS.maxHp - 18);
    expect(first.hp_before).toBe(WORLD_BOSS.maxHp);
    expect(first.your_damage).toBe(18);
    expect(first.top_damage).toBe(18);
    expect(first.top).toBe(true);
    expect(first.defeated).toBe(false);
    expect(first.energy).toBe(12 - WORLD_BOSS.energyCost);
    expect((await bossHp(db)).hp).toBe(WORLD_BOSS.maxHp - 18);

    const second = await strike(db, {
      user: USER_B,
      requestId: "boss-bbbb-0001",
      damage: 8,
      now: OPEN_AT + 60_000,
    });
    expect(second.outcome).toBe("struck");
    expect(second.hp).toBe(WORLD_BOSS.maxHp - 26);
    expect(second.your_damage).toBe(8);
    expect(second.top_damage).toBe(18);
    expect(second.top).toBe(false);
  });

  it("refuses a strike outside the window, inside the interval and past the daily cap", async () => {
    await ensure(db);
    const early = await strike(db, {
      user: USER_A,
      requestId: "boss-early-0001",
      damage: 10,
      now: BOSS.opensAt - 60_000,
    });
    expect(early.outcome).toBe("boss_closed");
    const throttled = await strike(db, {
      user: USER_A,
      requestId: "boss-throttle-0001",
      damage: 10,
      now: OPEN_AT,
    });
    expect(throttled.outcome).toBe("struck");
    const again = await strike(db, {
      user: USER_A,
      requestId: "boss-throttle-0002",
      damage: 10,
      now: OPEN_AT + 500,
    });
    expect(again.outcome).toBe("throttled");
    expect(Date.parse(String(again.retry_at))).toBe(OPEN_AT + WORLD_BOSS.intervalMs);
    for (let i = 1; i < (WORLD_BOSS.dailyCap as number); i++) {
      const res = await strike(db, {
        user: USER_A,
        requestId: `boss-cap-000${i}`,
        damage: 1,
        now: OPEN_AT + i * 60_000,
      });
      expect(res.outcome).toBe("struck");
      await db.query(
        "update public.profiles set energy = 12, energy_updated_at = $2::timestamptz where id = $1",
        [USER_A, iso(OPEN_AT + i * 60_000)],
      );
    }
    const capped = await strike(db, {
      user: USER_A,
      requestId: "boss-cap-9999",
      damage: 1,
      now: OPEN_AT + (WORLD_BOSS.dailyCap + 1) * 60_000,
    });
    expect(capped.outcome).toBe("daily_cap");
    const late = await strike(db, {
      user: USER_B,
      requestId: "boss-late-0001",
      damage: 10,
      now: BOSS.closesAt + 1,
    });
    expect(late.outcome).toBe("boss_gone");
  });

  it("pays every striker once in existing economies when the boss falls", async () => {
    await ensure(db);
    await strike(db, { user: USER_A, requestId: "boss-hit-0001", damage: 20, now: OPEN_AT });
    await db.query("update public.profiles set energy = 12 where id = $1", [USER_A]);
    await db.query("update public.world_bosses set hp = 5 where week = $1", [WEEK]);
    const fell = await strike(db, {
      user: USER_B,
      requestId: "boss-fell-0001",
      damage: 40,
      now: OPEN_AT + 120_000,
    });
    expect(fell.outcome).toBe("struck");
    expect(fell.damage).toBe(5);
    expect(fell.hp).toBe(0);
    expect(fell.defeated).toBe(true);
    expect(fell.defeated_at).not.toBeNull();
    expect(fell.rewarded).toBe(2);
    // The top striker (A dealt 20, B dealt 5) earns the bonus Blightshards.
    expect(fell.top_damage).toBe(20);
    expect(fell.top).toBe(false);
    const a = await profile(db, USER_A);
    const b = await profile(db, USER_B);
    expect(a.materials.blightshard).toBe(
      WORLD_BOSS.rewards.blightshards + WORLD_BOSS.rewards.topShards,
    );
    expect(b.materials.blightshard).toBe(WORLD_BOSS.rewards.blightshards);
    expect(a.shells).toBe(WORLD_BOSS.rewards.shells);
    expect(b.shells).toBe(WORLD_BOSS.rewards.shells);
    expect(a.energy).toBe(12);
    expect(b.energy).toBe(12);

    // A later strike against the fallen boss is refused and pays nothing more.
    const gone = await strike(db, {
      user: USER_A,
      requestId: "boss-after-0001",
      damage: 10,
      now: OPEN_AT + 180_000,
    });
    expect(gone.outcome).toBe("boss_gone");
    expect((await profile(db, USER_A)).materials.blightshard).toBe(
      WORLD_BOSS.rewards.blightshards + WORLD_BOSS.rewards.topShards,
    );
  });

  it("answers a retried request idempotently", async () => {
    await ensure(db);
    const first = await strike(db, {
      user: USER_A,
      requestId: "boss-retry-0001",
      damage: 14,
      now: OPEN_AT,
    });
    expect(first.outcome).toBe("struck");
    const energyAfter = (await profile(db, USER_A)).energy;
    const retry = await strike(db, {
      user: USER_A,
      requestId: "boss-retry-0001",
      damage: 14,
      now: OPEN_AT + 10_000,
    });
    expect(retry.outcome).toBe("duplicate");
    const stored = retry.stored as {
      week: number;
      seed: string;
      result: { damage: number; hp: number };
    };
    expect(stored.week).toBe(WEEK);
    expect(stored.seed).toBe("seed-0123456789abcdef");
    expect(stored.result.damage).toBe(14);
    expect(stored.result.hp).toBe(WORLD_BOSS.maxHp - 14);
    expect((await bossHp(db)).hp).toBe(WORLD_BOSS.maxHp - 14);
    expect((await profile(db, USER_A)).energy).toBe(energyAfter);
  });

  it("refuses a strike on a week nobody opened and without energy", async () => {
    const missing = await strike(db, {
      user: USER_A,
      requestId: "boss-missing-0001",
      damage: 10,
      now: OPEN_AT,
    });
    expect(missing.outcome).toBe("boss_missing");
    await ensure(db);
    await db.query(
      "update public.profiles set energy = 1, energy_updated_at = $2::timestamptz where id = $1",
      [USER_A, iso(OPEN_AT)],
    );
    const tired = await strike(db, {
      user: USER_A,
      requestId: "boss-tired-0001",
      damage: 10,
      now: OPEN_AT,
    });
    expect(tired.outcome).toBe("insufficient_energy");
  });
});
