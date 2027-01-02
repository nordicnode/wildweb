import type { PGlite } from "@electric-sql/pglite";
import { WORLD_BOSS, worldBossFor } from "@wildweb/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { applyMigrationFile, createProfile, createTestDb, STATS } from "./helpers";

// World boss v1 in Postgres (0143 + 0153 chest, ADR-0573/ADR-0704): the week's boss is opened once,
// a strike feeds its one shared HP pool under the profile lock, KO is
// recovery-only, and the fall pays each striker once on their own action
// tier, hard-capped, in existing economies only.

const USER_A = "11111111-1111-4111-8111-111111111111";
const USER_B = "22222222-2222-4222-8222-222222222222";
const WEEK = 2974;
const BOSS = worldBossFor(WEEK);
/** A turnout-sized pool the server would pass to ensure. */
const BOSS_HP = 1_500;
const OPEN_AT = BOSS.opensAt + 3_600_000;
const REWARDS = {
  tiers: [
    { blightshards: 6, shells: 40, egg: false, scroll: null },
    { blightshards: 12, shells: 65, egg: false, scroll: null },
    { blightshards: 20, shells: 90, egg: true, scroll: "any" },
  ],
  tier2Actions: 4,
  tier3Actions: 10,
  newAccountDays: 3,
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
      BOSS_HP,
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
  knockedOut?: string[];
  squad?: string[];
  rewards?: unknown;
}

async function strike(db: PGlite, args: StrikeArgs): Promise<Record<string, unknown>> {
  const res = await db.query<{ r: Record<string, unknown> }>(
    `select public.world_boss_strike_apply($1::uuid, $2::int, $3::text, $4::int, $5::text,
       $6::jsonb, $7::int, $8::timestamptz, $9::int, $10::int, $11::uuid[],
       $12::timestamptz, $13::jsonb, $14::uuid[]) as r`,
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
      args.knockedOut ?? [],
      iso(args.now + 8 * 3_600_000),
      JSON.stringify(args.rewards ?? REWARDS),
      args.squad ?? [],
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

describe("world boss v1 (0143)", () => {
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
    expect(first.hp).toBe(BOSS_HP);
    expect(first.max_hp).toBe(BOSS_HP);
    expect(first.defeated_at).toBeNull();
    const second = await ensure(db, WEEK, "another name");
    expect(second.name).toBe(BOSS.name);
    expect(second.hp).toBe(BOSS_HP);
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
    expect(first.hp).toBe(BOSS_HP - 18);
    expect(first.hp_before).toBe(BOSS_HP);
    expect(first.your_damage).toBe(18);
    expect(first.your_actions).toBe(1);
    expect(first.tier).toBe(1);
    expect(first.reward).toBeNull();
    expect(first.defeated).toBe(false);
    expect(first.energy).toBe(12 - WORLD_BOSS.energyCost);
    expect((await bossHp(db)).hp).toBe(BOSS_HP - 18);

    const second = await strike(db, {
      user: USER_B,
      requestId: "boss-bbbb-0001",
      damage: 8,
      now: OPEN_AT + 60_000,
    });
    expect(second.outcome).toBe("struck");
    expect(second.hp).toBe(BOSS_HP - 26);
    expect(second.your_damage).toBe(8);
    expect(second.your_actions).toBe(1);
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

  it("pays each striker on their own tier once when the boss falls, capped", async () => {
    await ensure(db);
    // A is an old account with 4 actions (T2); B is brand new with 1 (T1).
    // Damage does not buy a bigger chest: B lands the fall and still gets T1.
    await db.query("update public.profiles set created_at = $2::timestamptz where id = $1", [
      USER_A,
      iso(OPEN_AT - 30 * 86_400_000),
    ]);
    await db.query("update public.profiles set created_at = $2::timestamptz where id = $1", [
      USER_B,
      iso(OPEN_AT - 86_400_000),
    ]);
    for (let i = 0; i < 4; i++) {
      const res = await strike(db, {
        user: USER_A,
        requestId: `boss-hit-000${i}`,
        damage: 20,
        now: OPEN_AT + i * 60_000,
      });
      expect(res.outcome).toBe("struck");
      await db.query("update public.profiles set energy = 12 where id = $1", [USER_A]);
    }
    await db.query("update public.world_bosses set hp = 5 where week = $1", [WEEK]);
    // Even an inflated rewards payload from a buggy caller is clamped to the
    // hard per-player cap (20 Blightshards / 90 Shells, ADR-0704), and an
    // egg flag on T1/T2 pays no egg.
    const fell = await strike(db, {
      user: USER_B,
      requestId: "boss-fell-0001",
      damage: 40,
      now: OPEN_AT + 300_000,
      rewards: {
        tiers: [
          { blightshards: 9999, shells: 9999, egg: true },
          { blightshards: 9999, shells: 9999, egg: true },
          { blightshards: 9999, shells: 9999, egg: true },
        ],
        tier2Actions: 4,
        tier3Actions: 10,
        newAccountDays: 3,
      },
    });
    expect(fell.outcome).toBe("struck");
    expect(fell.damage).toBe(5);
    expect(fell.hp).toBe(0);
    expect(fell.defeated).toBe(true);
    expect(fell.rewarded).toBe(2);
    expect(fell.tier).toBe(1);
    expect(fell.reward).toEqual({
      blightshards: 20,
      shells: 90,
      egg: false,
      scroll: null,
      scroll_shells: 0,
    });
    const a = await profile(db, USER_A);
    const b = await profile(db, USER_B);
    // Both clamped at the cap; with honest amounts A (T2) would get 12/65
    // and B (T1) 6/40 — the cap is a ceiling, not the payout.
    expect(a.materials.blightshard).toBe(20);
    expect(b.materials.blightshard).toBe(20);
    // Nobody reached T3, so the inflated egg flags paid no eggs.
    const eggs = await db.query("select id from public.eggs where domain = $1", [
      `world-boss:${WEEK}`,
    ]);
    expect(eggs.rows).toHaveLength(0);
    expect(a.shells).toBe(90);
    expect(b.shells).toBe(90);
    expect(a.energy).toBe(12);
    expect(b.energy).toBe(12);

    // A later strike against the fallen boss is refused and pays nothing more.
    const gone = await strike(db, {
      user: USER_A,
      requestId: "boss-after-0001",
      damage: 10,
      now: OPEN_AT + 360_000,
    });
    expect(gone.outcome).toBe("boss_gone");
    expect((await profile(db, USER_A)).shells).toBe(90);
  });

  it("pays honest tier amounts: T2 for 4 actions, T1 for a new account", async () => {
    await ensure(db);
    await db.query("update public.profiles set created_at = $2::timestamptz where id = $1", [
      USER_A,
      iso(OPEN_AT - 30 * 86_400_000),
    ]);
    await db.query("update public.profiles set created_at = $2::timestamptz where id = $1", [
      USER_B,
      iso(OPEN_AT - 86_400_000),
    ]);
    for (let i = 0; i < 4; i++) {
      await strike(db, {
        user: USER_A,
        requestId: `boss-tier-000${i}`,
        damage: 10,
        now: OPEN_AT + i * 60_000,
      });
      await db.query("update public.profiles set energy = 12 where id = $1", [USER_A]);
    }
    await db.query("update public.world_bosses set hp = 5 where week = $1", [WEEK]);
    const fell = await strike(db, {
      user: USER_B,
      requestId: "boss-tier-fell",
      damage: 40,
      now: OPEN_AT + 300_000,
    });
    expect(fell.tier).toBe(1);
    expect(fell.reward).toEqual({
      blightshards: 6,
      shells: 40,
      egg: false,
      scroll: null,
      scroll_shells: 0,
    });
    const a = await profile(db, USER_A);
    const b = await profile(db, USER_B);
    expect(a.materials.blightshard).toBe(12);
    expect(a.shells).toBe(65);
    expect(b.materials.blightshard).toBe(6);
    expect(b.shells).toBe(40);
  });

  it("writes KO-only recovery: the creature rests, is never deleted or taken", async () => {
    await ensure(db);
    const made = await db.query<{ id: string }>(
      "insert into public.creatures (owner_id, species_id, stats) values ($1, 'bognewt', $2::jsonb) returning id",
      [USER_A, STATS],
    );
    const creatureId = made.rows[0]?.id as string;
    const res = await strike(db, {
      user: USER_A,
      requestId: "boss-ko-0001",
      damage: 10,
      now: OPEN_AT,
      knockedOut: [creatureId],
    });
    expect(res.outcome).toBe("struck");
    const rows = await db.query<{ owner_id: string; status: string; ko_until: string }>(
      "select owner_id, status, ko_until from public.creatures where id = $1",
      [creatureId],
    );
    expect(rows.rows).toHaveLength(1);
    expect(rows.rows[0]?.owner_id).toBe(USER_A);
    expect(rows.rows[0]?.status).toBe("ko");
    expect(Date.parse(rows.rows[0]?.ko_until ?? "")).toBe(OPEN_AT + 8 * 3_600_000);
    // Another player's creature named in the list is untouched.
    const other = await db.query<{ id: string }>(
      "insert into public.creatures (owner_id, species_id, stats) values ($1, 'bognewt', $2::jsonb) returning id",
      [USER_B, STATS],
    );
    await strike(db, {
      user: USER_A,
      requestId: "boss-ko-0002",
      damage: 10,
      now: OPEN_AT + 60_000,
      knockedOut: [other.rows[0]?.id as string],
    });
    const untouched = await db.query<{ status: string }>(
      "select status from public.creatures where id = $1",
      [other.rows[0]?.id],
    );
    expect(untouched.rows[0]?.status).toBe("home");
  });

  it("refuses a posted or KO squad creature in SQL, spending no energy (task #214)", async () => {
    await ensure(db);
    const made = await db.query<{ id: string }>(
      "insert into public.creatures (owner_id, species_id, stats, status) values ($1, 'bognewt', $2::jsonb, 'posted') returning id",
      [USER_A, STATS],
    );
    const creatureId = made.rows[0]?.id as string;
    const before = await profile(db, USER_A);
    const posted = await strike(db, {
      user: USER_A,
      requestId: "boss-squad-posted-1",
      damage: 10,
      now: OPEN_AT,
      squad: [creatureId],
    });
    expect(posted.outcome).toBe("creature_posted");
    expect((await profile(db, USER_A)).energy).toBe(before.energy);
    expect((await bossHp(db)).hp).toBe(BOSS_HP);

    await db.query(
      "update public.creatures set status = 'ko', ko_until = $2::timestamptz where id = $1",
      [creatureId, iso(OPEN_AT + 3_600_000)],
    );
    const ko = await strike(db, {
      user: USER_A,
      requestId: "boss-squad-ko-0001",
      damage: 10,
      now: OPEN_AT + 60_000,
      squad: [creatureId],
    });
    expect(ko.outcome).toBe("creature_ko");
    expect((await profile(db, USER_A)).energy).toBe(before.energy);

    // Recovered (ko_until past) and home again: the strike lands.
    await db.query("update public.creatures set ko_until = $2::timestamptz where id = $1", [
      creatureId,
      iso(OPEN_AT - 60_000),
    ]);
    const home = await strike(db, {
      user: USER_A,
      requestId: "boss-squad-home-001",
      damage: 10,
      now: OPEN_AT + 120_000,
      squad: [creatureId],
    });
    expect(home.outcome).toBe("struck");
  });

  it("migrations 0143 + 0153 are idempotent when pasted twice in deploy order", async () => {
    await applyMigrationFile(db, "0143_world_boss.sql");
    await applyMigrationFile(db, "0153_world_boss_chest.sql");
    await applyMigrationFile(db, "0153_world_boss_chest.sql");
    await ensure(db);
    const res = await strike(db, {
      user: USER_A,
      requestId: "boss-idem-0001",
      damage: 10,
      now: OPEN_AT,
    });
    expect(res.outcome).toBe("struck");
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
    expect(stored.result.hp).toBe(BOSS_HP - 14);
    expect((await bossHp(db)).hp).toBe(BOSS_HP - 14);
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

describe("turnout sizing and full-bag payout (Hark blockers 1-2)", () => {
  let db: PGlite;
  beforeEach(async () => {
    db = await createTestDb();
    await createProfile(db, USER_A, "A");
    await createProfile(db, USER_B, "B");
  });
  afterEach(async () => {
    await db.close();
  });

  async function ensureHp(week: number, maxHp: number): Promise<Record<string, unknown>> {
    const boss = worldBossFor(week);
    const res = await db.query<{ r: Record<string, unknown> }>(
      `select public.world_boss_ensure($1::int, $2::text, $3::text, $4::text, $5::int,
         $6::timestamptz, $7::timestamptz, $8::timestamptz) as r`,
      [
        week,
        boss.biome,
        boss.speciesId,
        boss.name,
        maxHp,
        iso(boss.opensAt),
        iso(boss.closesAt),
        iso(OPEN_AT),
      ],
    );
    return res.rows[0]?.r as Record<string, unknown>;
  }

  it("clamps the server-computed pool to 500..2,000,000 in SQL", async () => {
    expect((await ensureHp(WEEK, 10)).max_hp).toBe(500);
    expect((await ensureHp(WEEK + 1, 99_000_000)).max_hp).toBe(2_000_000);
    expect((await ensureHp(WEEK + 2, 169_000)).max_hp).toBe(169_000);
  });

  it("turnout counts 7-day actives, last week's median damage and outcome", async () => {
    // Last week: fell inside its first day (early kill), strikes 10/20/30.
    const prev = worldBossFor(WEEK - 1);
    await ensureHp(WEEK - 1, 1_500);
    for (const [i, damage] of [10, 20, 30].entries()) {
      await strike(db, {
        user: USER_A,
        requestId: `boss-prev-000${i}`,
        damage,
        now: prev.opensAt + (i + 1) * 60_000,
        week: WEEK - 1,
      });
      await db.query("update public.profiles set energy = 12 where id = $1", [USER_A]);
    }
    await db.query(
      "update public.world_bosses set defeated_at = $2::timestamptz, hp = 0 where week = $1",
      [WEEK - 1, iso(prev.opensAt + 3_600_000)],
    );
    // A spent energy inside 7 days, B did not (set after the prev strikes,
    // which also touch energy_updated_at).
    await db.query("update public.profiles set energy_updated_at = $2::timestamptz where id = $1", [
      USER_A,
      iso(OPEN_AT - 86_400_000),
    ]);
    await db.query("update public.profiles set energy_updated_at = $2::timestamptz where id = $1", [
      USER_B,
      iso(OPEN_AT - 30 * 86_400_000),
    ]);
    const res = await db.query<{ r: Record<string, unknown> }>(
      "select public.world_boss_turnout($1::int, $2::timestamptz) as r",
      [WEEK, iso(OPEN_AT)],
    );
    expect(res.rows[0]?.r).toEqual({
      active_players_7d: 1,
      median_bout_damage: 20,
      previous_outcome: "early-kill",
    });
    // A survived previous boss reports "survived"; no previous boss, nulls.
    await db.query("update public.world_bosses set defeated_at = null, hp = 10 where week = $1", [
      WEEK - 1,
    ]);
    const survived = await db.query<{ r: Record<string, unknown> }>(
      "select public.world_boss_turnout($1::int, $2::timestamptz) as r",
      [WEEK, iso(OPEN_AT)],
    );
    expect(survived.rows[0]?.r.previous_outcome).toBe("survived");
    const none = await db.query<{ r: Record<string, unknown> }>(
      "select public.world_boss_turnout($1::int, $2::timestamptz) as r",
      [WEEK + 5, iso(OPEN_AT)],
    );
    expect(none.rows[0]?.r.previous_outcome).toBeNull();
    expect(none.rows[0]?.r.median_bout_damage).toBeNull();
  });

  it("pays the T3 egg once, to T3 strikers only (0153)", async () => {
    await ensure(db);
    await db.query("update public.profiles set created_at = $2::timestamptz where id = $1", [
      USER_A,
      iso(OPEN_AT - 30 * 86_400_000),
    ]);
    await db.query("update public.profiles set created_at = $2::timestamptz where id = $1", [
      USER_B,
      iso(OPEN_AT - 86_400_000),
    ]);
    // USER_A seeds 9 actions in the ledger (old account: T3 at 10), USER_B
    // has 12 but is a new account (T1 only, no egg).
    for (let i = 0; i < 9; i++) {
      await db.query(
        `insert into public.world_boss_strikes
           (player_id, request_id, week, damage, seed, input, created_at)
         values ($1, $2, $3, 10, 'seed-0123456789abcdef', '{"v":2,"sides":[]}'::jsonb, $4::timestamptz)`,
        [USER_A, `boss-egg-seed-a-${i}`, WEEK, iso(OPEN_AT - 86_400_000 + i * 60_000)],
      );
    }
    for (let i = 0; i < 12; i++) {
      await db.query(
        `insert into public.world_boss_strikes
           (player_id, request_id, week, damage, seed, input, created_at)
         values ($1, $2, $3, 10, 'seed-0123456789abcdef', '{"v":2,"sides":[]}'::jsonb, $4::timestamptz)`,
        [USER_B, `boss-egg-seed-b-${i}`, WEEK, iso(OPEN_AT - 86_400_000 + i * 60_000)],
      );
    }
    await db.query("update public.world_bosses set hp = 5 where week = $1", [WEEK]);
    const fell = await strike(db, {
      user: USER_A,
      requestId: "boss-egg-fell-01",
      damage: 40,
      now: OPEN_AT + 300_000,
    });
    expect(fell.tier).toBe(3);
    expect(fell.reward).toMatchObject({
      blightshards: 20,
      shells: 90,
      egg: true,
      scroll_shells: 0,
    });
    expect((fell.reward as { scroll?: string }).scroll).toMatch(/^scroll-/);
    const eggs = await db.query<{ owner_id: string; species_id: string; domain: string }>(
      "select owner_id, species_id, domain from public.eggs where domain = $1",
      [`world-boss:${WEEK}`],
    );
    expect(eggs.rows).toHaveLength(1);
    expect(eggs.rows[0]?.owner_id).toBe(USER_A);
    expect(eggs.rows[0]?.species_id).toBe(BOSS.speciesId);
    expect((await profile(db, USER_B)).materials.blightshard).toBe(6);
    // A retry of the killing strike pays no second egg.
    const retry = await strike(db, {
      user: USER_A,
      requestId: "boss-egg-fell-01",
      damage: 40,
      now: OPEN_AT + 360_000,
    });
    expect(retry.outcome).toBe("duplicate");
    const after = await db.query("select id from public.eggs where domain = $1", [
      `world-boss:${WEEK}`,
    ]);
    expect(after.rows).toHaveLength(1);
  });

  it("a full Blightshard bag does not eat the payout", async () => {
    await ensure(db);
    await db.query(
      "update public.profiles set materials = '{\"blightshard\": 1000}'::jsonb where id = $1",
      [USER_A],
    );
    await strike(db, { user: USER_A, requestId: "boss-fullbag-01", damage: 10, now: OPEN_AT });
    await db.query("update public.world_bosses set hp = 5 where week = $1", [WEEK]);
    await db.query("update public.profiles set energy = 12 where id = $1", [USER_A]);
    const fell = await strike(db, {
      user: USER_A,
      requestId: "boss-fullbag-02",
      damage: 40,
      now: OPEN_AT + 60_000,
    });
    expect(fell.defeated).toBe(true);
    expect((await profile(db, USER_A)).materials.blightshard).toBe(1_006);
  });
});
