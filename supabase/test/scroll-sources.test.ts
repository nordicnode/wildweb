import type { PGlite } from "@electric-sql/pglite";
import { SCROLLS, worldBossFor } from "@wildweb/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { applyMigrationFile, createProfile, createTestDb } from "./helpers";

// Scroll sources (ADR-0705, migration 0154): quest_claim grants the
// Worker-chosen scroll through grant_scroll (0068) in the claim transaction,
// and the Titan T3 chest pays one scroll (or 20 Shells when the shelf is
// full). Both are idempotent: a repeat claim / retried strike pays nothing.

const USER_A = "11111111-1111-4111-8111-111111111111";
const USER_B = "22222222-2222-4222-8222-222222222222";
const DAY = 20_820;
const at = (day: number) => new Date(day * 86_400_000 + 12 * 3_600_000).toISOString();

type Json = Record<string, unknown>;

async function call(db: PGlite, sql: string, params: unknown[]): Promise<Json> {
  const res = await db.query<{ r: Json }>(`select ${sql} as r`, params);
  return res.rows[0]?.r as Json;
}

function claimScroll(
  db: PGlite,
  user: string,
  o: { slot: number; scrollId: string | null; scrollShells: number },
) {
  return call(
    db,
    "public.quest_claim($1, 'weekly', $2, $3, 'w-win', 90, 4, 150, 'bognewt', $4, $5::timestamptz, 3, 7, 100, 'bognewt', 12, 2, null, 0, $6, $7)",
    [user, Math.floor((DAY + 3) / 7), o.slot, DAY, at(DAY), o.scrollId, o.scrollShells],
  );
}

async function profile(db: PGlite, user: string) {
  const res = await db.query<{ shells: number; scrolls: string[] }>(
    "select shells, scrolls from public.profiles where id = $1",
    [user],
  );
  return res.rows[0] as { shells: number; scrolls: string[] };
}

describe("scroll sources (0154, ADR-0705)", () => {
  let db: PGlite;
  beforeEach(async () => {
    db = await createTestDb();
    await createProfile(db, USER_A, "A");
    await createProfile(db, USER_B, "B");
  });
  afterEach(async () => {
    await db.close();
  });

  it("quest_claim grants the Worker-chosen scroll once; a repeat pays nothing", async () => {
    const res = await claimScroll(db, USER_A, {
      slot: 0,
      scrollId: "scroll-bog-surge",
      scrollShells: 0,
    });
    expect(res.outcome).toBe("claimed");
    expect((res.reward as Json).scroll).toBe("scroll-bog-surge");
    expect((res.reward as Json).scroll_shells).toBe(0);
    expect((await profile(db, USER_A)).scrolls).toEqual(["scroll-bog-surge"]);

    const again = await claimScroll(db, USER_A, {
      slot: 0,
      scrollId: "scroll-miasma",
      scrollShells: 0,
    });
    expect(again.outcome).toBe("already_claimed");
    expect((again.reward as Json).scroll).toBe("scroll-bog-surge");
    expect((await profile(db, USER_A)).scrolls).toEqual(["scroll-bog-surge"]);
  });

  it("quest_claim pays the 20-Shells fallback and refuses a bad scroll id", async () => {
    const before = (await profile(db, USER_A)).shells;
    const res = await claimScroll(db, USER_A, { slot: 1, scrollId: null, scrollShells: 20 });
    expect(res.outcome).toBe("claimed");
    expect((res.reward as Json).scroll).toBeNull();
    expect((res.reward as Json).scroll_shells).toBe(20);
    expect((await profile(db, USER_A)).shells).toBe(before + 90 + 20);
    expect((await profile(db, USER_A)).scrolls).toEqual([]);

    // A scroll the shelf already holds (concurrent claim) pays 20 instead.
    await db.query("update public.profiles set scrolls = array['scroll-zap'] where id = $1", [
      USER_B,
    ]);
    const dupe = await claimScroll(db, USER_B, {
      slot: 1,
      scrollId: "scroll-zap",
      scrollShells: 0,
    });
    expect(dupe.outcome).toBe("claimed");
    expect((dupe.reward as Json).scroll).toBeNull();
    expect((dupe.reward as Json).scroll_shells).toBe(20);
    expect((await profile(db, USER_B)).scrolls).toEqual(["scroll-zap"]);

    const bad = await claimScroll(db, USER_A, { slot: 2, scrollId: "zap", scrollShells: 0 });
    expect(bad.outcome).toBe("invalid");
    const greedy = await claimScroll(db, USER_B, { slot: 0, scrollId: null, scrollShells: 21 });
    expect(greedy.outcome).toBe("invalid");
  });

  it("the Titan T3 chest pays one scroll; T1 pays none", async () => {
    const week = 2974;
    const boss = worldBossFor(week);
    const openAt = boss.opensAt + 3_600_000;
    const iso = (ms: number) => new Date(ms).toISOString();
    await call(
      db,
      "public.world_boss_ensure($1::int, $2::text, $3::text, $4::text, $5::int, $6::timestamptz, $7::timestamptz, $8::timestamptz)",
      [
        week,
        boss.biome,
        boss.speciesId,
        boss.name,
        1500,
        iso(boss.opensAt),
        iso(boss.closesAt),
        iso(openAt),
      ],
    );
    // Old accounts, so the tier is earned on actions alone.
    await db.query("update public.profiles set created_at = $1::timestamptz", [
      iso(openAt - 30 * 86_400_000),
    ]);
    const rewards = {
      tiers: [
        { blightshards: 6, shells: 40, egg: false, scroll: null },
        { blightshards: 12, shells: 65, egg: false, scroll: null },
        { blightshards: 20, shells: 90, egg: true, scroll: "any" },
      ],
      tier2Actions: 4,
      tier3Actions: 10,
      newAccountDays: 3,
    };
    const strike = (user: string, requestId: string, damage: number, now: number) =>
      call(
        db,
        `public.world_boss_strike_apply($1::uuid, $2::int, $3::text, $4::int, 'seed-scroll-01',
           '{"v":2}'::jsonb, 3, $5::timestamptz, 3000, 6, null, $6::timestamptz, $7::jsonb)`,
        [
          user,
          week,
          requestId,
          damage,
          iso(now),
          iso(now + 8 * 3_600_000),
          JSON.stringify(rewards),
        ],
      );
    // A: 10 actions over two days (6-a-day cap) = T3. B: 1 action = T1.
    for (let i = 0; i < 6; i++) {
      await strike(USER_A, `scroll-a-day1-${i}`, 10, openAt + i * 60_000);
      await db.query("update public.profiles set energy = 12 where id = $1", [USER_A]);
    }
    for (let i = 0; i < 3; i++) {
      await strike(USER_A, `scroll-a-day2-${i}`, 10, openAt + 86_400_000 + i * 60_000);
      await db.query("update public.profiles set energy = 12 where id = $1", [USER_A]);
    }
    await strike(USER_B, "scroll-b-only-01", 10, openAt + 86_400_000 + 600_000);
    await db.query("update public.world_bosses set hp = 5 where week = $1", [week]);
    const fell = await strike(USER_A, "scroll-a-fell-01", 40, openAt + 86_400_000 + 900_000);
    expect(fell.tier).toBe(3);
    const reward = fell.reward as Json;
    expect(reward.blightshards).toBe(20);
    expect(reward.egg).toBe(true);
    expect(reward.shells).toBe(90);
    expect(typeof reward.scroll).toBe("string");
    expect(SCROLLS.some((s) => s.id === reward.scroll)).toBe(true);
    expect(reward.scroll_shells).toBe(0);
    expect((await profile(db, USER_A)).scrolls).toEqual([reward.scroll]);
    expect((await profile(db, USER_B)).scrolls).toEqual([]);
    // A retried killing strike pays no second scroll.
    const retry = await strike(USER_A, "scroll-a-fell-01", 40, openAt + 86_400_000 + 960_000);
    expect(retry.outcome).toBe("duplicate");
    expect((await profile(db, USER_A)).scrolls).toEqual([reward.scroll]);
  });

  it("migration 0154 is idempotent when pasted twice", async () => {
    await applyMigrationFile(db, "0154_scroll_sources.sql");
    await applyMigrationFile(db, "0154_scroll_sources.sql");
    const res = await claimScroll(db, USER_A, { slot: 0, scrollId: "scroll-zap", scrollShells: 0 });
    expect(res.outcome).toBe("claimed");
    expect((await profile(db, USER_A)).scrolls).toEqual(["scroll-zap"]);
  });
});
