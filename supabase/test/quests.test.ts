import type { PGlite } from "@electric-sql/pglite";
import { advanceStreak, type QuestStreak } from "@wildweb/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createProfile, createTestDb, STATS } from "./helpers";

// Migration 0017 (ADR-0100): quest counters, claims, rerolls, streaks, Shells.
const USER_A = "11111111-1111-4111-8111-111111111111";
const USER_B = "22222222-2222-4222-8222-222222222222";
const DAY_MS = 86_400_000;
const DAY = 20_820; // 2027-01-03
const at = (day: number, hours = 12) => new Date(day * DAY_MS + hours * 3_600_000).toISOString();
const SEED = "0123456789abcdef0123456789abcdef";

type Json = Record<string, unknown>;

async function call(db: PGlite, sql: string, params: unknown[]): Promise<Json> {
  const res = await db.query<{ r: Json }>(`select ${sql} as r`, params);
  return res.rows[0]?.r as Json;
}

const note = (db: PGlite, user: string, day: number, tags: string[]) =>
  call(db, "public.quest_note($1, $2, $3::text[], $4::timestamptz)", [user, day, tags, at(day)]);

const state = (db: PGlite, user: string, day: number, seed: string | null = SEED) =>
  call(db, "public.quest_state($1, $2, $3, $4, $5, $6::timestamptz)", [
    user,
    day,
    Math.floor((day + 3) / 7),
    Math.floor((day + 3) / 7) * 7 - 3,
    seed,
    at(day),
  ]);

function claim(
  db: PGlite,
  user: string,
  o: {
    kind?: "daily" | "weekly";
    period?: number;
    slot: number;
    day?: number;
    shells?: number;
    energy?: number;
    xp?: number;
    egg?: string | null;
    hours?: number;
    material?: string | null;
    materialCount?: number;
  },
) {
  const day = o.day ?? DAY;
  return call(
    db,
    "public.quest_claim($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::timestamptz, 3, 7, 100, 'bognewt', 12, 0, $12, $13)",
    [
      user,
      o.kind ?? "daily",
      o.period ?? day,
      o.slot,
      "catch-any",
      o.shells ?? 15,
      o.energy ?? 0,
      o.xp ?? 40,
      o.egg ?? null,
      day,
      at(day, o.hours ?? 12),
      o.material ?? null,
      o.materialCount ?? 0,
    ],
  );
}

async function wallet(db: PGlite, user: string) {
  const res = await db.query<{ shells: number; energy: number; eggs: number }>(
    `select p.shells, p.energy, (select count(*)::int from public.eggs e where e.owner_id = p.id) as eggs
       from public.profiles p where p.id = $1`,
    [user],
  );
  return res.rows[0] as { shells: number; energy: number; eggs: number };
}

async function eggDomains(db: PGlite, user: string): Promise<string[]> {
  const res = await db.query<{ domain: string }>(
    "select domain from public.eggs where owner_id = $1 order by found_at, domain",
    [user],
  );
  return res.rows.map((row) => row.domain);
}

describe("quests (0017)", () => {
  let db: PGlite;

  beforeEach(async () => {
    db = await createTestDb();
    await createProfile(db, USER_A);
    await createProfile(db, USER_B);
  });

  afterEach(async () => {
    await db.close();
  });

  it("adds a shells column that starts at 0 and cannot go negative", async () => {
    expect((await wallet(db, USER_A)).shells).toBe(0);
    await expect(
      db.query("update public.profiles set shells = -1 where id = $1", [USER_A]),
    ).rejects.toThrow();
  });

  it("counts noted tags per player per day, ignoring junk tags", async () => {
    await note(db, USER_A, DAY, ["catch", "catch.biome.swamp"]);
    await note(db, USER_A, DAY, ["catch", "Bad Tag!", "x".repeat(65)]);
    await note(db, USER_A, DAY + 1, ["catch"]);
    await note(db, USER_B, DAY, ["scout"]);
    const s = await state(db, USER_A, DAY);
    expect(s.day_counters).toMatchObject({ catch: 2, "catch.biome.swamp": 1 });
    expect(s.day_counters).not.toHaveProperty("Bad Tag!");
    expect((s.day_counters as Json).scout).toBeUndefined();
    expect((await state(db, USER_B, DAY)).day_counters).toMatchObject({ scout: 1 });
    expect((await note(db, "33333333-3333-4333-8333-333333333333", DAY, ["catch"])).outcome).toBe(
      "profile_missing",
    );
  });

  it("caps a note at 16 tags and a counter at 1000", async () => {
    const many = Array.from({ length: 30 }, (_, i) => `t${i}`);
    expect((await note(db, USER_A, DAY, many)).tags).toBe(16);
    await db.query(
      `update public.quest_activity set counters = jsonb_set(counters, '{t0}', '1000') where player_id = $1`,
      [USER_A],
    );
    await note(db, USER_A, DAY, ["t0"]);
    expect(((await state(db, USER_A, DAY)).day_counters as Json).t0).toBe(1000);
  });

  it("sums the week's days and derives readings from the server's own tables", async () => {
    const weekStart = Math.floor((DAY + 3) / 7) * 7 - 3;
    await note(db, USER_A, weekStart, ["cleanse", "cleanse.biome.reef"]);
    await note(db, USER_A, DAY, ["cleanse"]);
    await note(db, USER_A, weekStart - 1, ["cleanse"]); // last week: not counted
    // A dex catch today, a won challenge and a guard posted 7 hours ago at a tribe den.
    await db.query("update public.profiles set tribe_id = 'mossborn' where id = $1", [USER_A]);
    await db.query(
      "insert into public.player_dex (player_id, species_id, times_seen, first_seen_at, times_caught, first_caught_at) values ($1, 'glowmoth', 1, $2, 1, $2)",
      [USER_A, at(DAY, 9)],
    );
    await db.query(
      `insert into public.battles (attacker_id, attacker_tribe, defender_tribe, den_domain, winner, flipped, request_id, seed, input, created_at)
       values ($1, 'mossborn', 'emberclaw', 'github.com', 'attacker', true, 'req-00000001', 's', '{}', $2)`,
      [USER_A, at(DAY, 10)],
    );
    const creature = await db.query<{ id: string }>(
      "insert into public.creatures (owner_id, species_id, stats, status) values ($1, 'bognewt', $2, 'posted') returning id",
      [USER_A, STATS],
    );
    await db.query(
      "insert into public.dens (domain, biome, owner_tribe, strength) values ('github.com', 'caverns', 'mossborn', 3)",
    );
    await db.query(
      "insert into public.den_guards (den_domain, creature_id, player_id, posted_at) values ('github.com', $1, $2, $3)",
      [creature.rows[0]?.id, USER_A, at(DAY, 5)],
    );
    const s = await state(db, USER_A, DAY);
    expect(s.week_counters).toMatchObject({
      cleanse: 2,
      "cleanse.biome.reef": 1,
      "dex.new": 1,
      win: 1,
      flip: 1,
      "hold.hours": 7,
    });
    expect(s.day_counters).toMatchObject({ cleanse: 1, "dex.new": 1, win: 1, "hold.hours": 7 });
    // The den flips to another tribe: the hold no longer counts.
    await db.query("update public.dens set owner_tribe = 'emberclaw'");
    expect(((await state(db, USER_A, DAY)).day_counters as Json)["hold.hours"]).toBe(0);
  });

  it("records the first week seed it sees and keeps it", async () => {
    expect((await state(db, USER_A, DAY, SEED)).week_seed).toBe(SEED);
    expect((await state(db, USER_B, DAY, "f".repeat(32))).week_seed).toBe(SEED);
    expect((await state(db, USER_A, DAY, "not-a-seed")).week_seed).toBe(SEED);
  });

  it("grants a claim exactly once (idempotent per quest per period)", async () => {
    const first = await claim(db, USER_A, {
      slot: 0,
      shells: 15,
      energy: 0,
      xp: 45,
      egg: "glowmoth",
    });
    expect(first.outcome).toBe("claimed");
    expect(first.reward).toEqual({
      shells: 15,
      energy: 0,
      xp: 45,
      tp: 0,
      egg_species: "glowmoth",
      material: null,
      scroll: null,
      scroll_shells: 0,
    });
    expect(first.shells).toBe(15);
    const again = await claim(db, USER_A, {
      slot: 0,
      shells: 15,
      energy: 0,
      xp: 45,
      egg: "glowmoth",
    });
    expect(again.outcome).toBe("already_claimed");
    expect(again.reward).toEqual(first.reward);
    expect(await wallet(db, USER_A)).toMatchObject({ shells: 15, eggs: 1 });
    // Same slot on another day or as a weekly quest is a different quest.
    expect((await claim(db, USER_A, { slot: 0, day: DAY + 1 })).outcome).toBe("claimed");
    const week = Math.floor((DAY + 3) / 7);
    expect((await claim(db, USER_A, { kind: "weekly", period: week, slot: 0 })).outcome).toBe(
      "claimed",
    );
    expect((await wallet(db, USER_A)).shells).toBe(45);
    const claims = (await state(db, USER_A, DAY)).claims as Json[];
    expect(claims.map((c) => `${c.period_kind}:${c.slot}`)).toEqual(["daily:0", "weekly:0"]);
  });

  it("pays a quest's material with the claim, once (ADR-0255)", async () => {
    const first = await claim(db, USER_A, { slot: 0, material: "peat", materialCount: 2 });
    expect(first.outcome).toBe("claimed");
    expect(first.reward).toMatchObject({ material: { id: "peat", count: 2 } });
    const materials = await db.query<{ materials: Record<string, number> }>(
      "select materials from public.profiles where id = $1",
      [USER_A],
    );
    expect(materials.rows[0]?.materials.peat).toBe(2);
    const again = await claim(db, USER_A, { slot: 0, material: "peat", materialCount: 2 });
    expect(again.outcome).toBe("already_claimed");
    const after = await db.query<{ materials: Record<string, number> }>(
      "select materials from public.profiles where id = $1",
      [USER_A],
    );
    expect(after.rows[0]?.materials.peat).toBe(2);
  });

  it("puts quest eggs under a site-less quest domain", async () => {
    const week = Math.floor((DAY + 3) / 7);
    await claim(db, USER_A, { slot: 0, egg: "bognewt" });
    await claim(db, USER_A, { kind: "weekly", period: week, slot: 1, egg: "glowmoth" });
    expect(await eggDomains(db, USER_A)).toEqual([`quest:d${DAY}`, `quest:w${week}`]);
  });

  it("refuses malformed claims without granting anything", async () => {
    expect((await claim(db, USER_A, { slot: 0, xp: -1 })).outcome).toBe("invalid");
    expect((await claim(db, USER_A, { slot: 0, xp: 201 })).outcome).toBe("invalid");
    expect((await claim(db, USER_A, { slot: 0, shells: -1 })).outcome).toBe("invalid");
    expect((await claim(db, USER_A, { slot: 3 })).outcome).toBe("invalid");
    expect(
      (
        await call(
          db,
          "public.quest_claim($1, 'monthly', $2, 0, 'catch-any', 10, 0, 40, null, $2, $3::timestamptz)",
          [USER_A, DAY, at(DAY)],
        )
      ).outcome,
    ).toBe("invalid");
    expect(await wallet(db, USER_A)).toMatchObject({ shells: 0, eggs: 0 });
  });

  it("adds energy after banking regen and never past the cap", async () => {
    await db.query("update public.profiles set energy = 3, energy_updated_at = $2 where id = $1", [
      USER_A,
      at(DAY, 11.5), // 30 minutes before the claim: one regen tick banked
    ]);
    const r = await claim(db, USER_A, { slot: 0, energy: 2 });
    expect(r.energy).toBe(6);
    await db.query("update public.profiles set energy = 11 where id = $1", [USER_A]);
    expect((await claim(db, USER_A, { slot: 1, energy: 3 })).energy).toBe(12);
  });

  it("rerolls once a day, never a claimed slot", async () => {
    const reroll = (slot: number, day = DAY) =>
      call(db, "public.quest_reroll($1, $2, $3, $4::timestamptz)", [USER_A, day, slot, at(day)]);
    await claim(db, USER_A, { slot: 0 });
    expect((await reroll(0)).outcome).toBe("claimed");
    expect((await reroll(1)).outcome).toBe("rerolled");
    expect((await reroll(2)).outcome).toBe("already_rerolled");
    expect((await state(db, USER_A, DAY)).reroll_slot).toBe(1);
    expect((await reroll(2, DAY + 1)).outcome).toBe("rerolled");
  });

  it("advances the streak on full days exactly like advanceStreak, with a 7th-day bonus", async () => {
    let expected: QuestStreak | null = null;
    const days = [0, 1, 2, 3, 4, 5, 6, 8, 9].map((d) => DAY + d);
    let bonuses = 0;
    for (const day of days) {
      for (const slot of [0, 1, 2]) {
        const r = await claim(db, USER_A, { slot, day, shells: 10 });
        if (slot < 2) {
          expect(r.bonus).toBeNull();
        } else {
          const next = advanceStreak(expected, day);
          expected = { current: next.current, best: next.best, lastDay: next.lastDay };
          expect(r.streak).toEqual({
            current: next.current,
            best: next.best,
            last_day: next.lastDay,
          });
          expect(r.bonus !== null).toBe(next.bonus);
          if (next.bonus) bonuses += 1;
        }
      }
    }
    expect(bonuses).toBe(1);
    // 27 quests x 10 + one bonus of 100, and the bonus egg (site-less domain).
    expect(await wallet(db, USER_A)).toMatchObject({ shells: 370, eggs: 1 });
    expect(await eggDomains(db, USER_A)).toEqual([`quest:streak:${DAY + 6}`]);
    // Re-claiming a quest of a finished day changes nothing.
    expect((await claim(db, USER_A, { slot: 2, day: DAY + 9 })).outcome).toBe("already_claimed");
    expect((await wallet(db, USER_A)).shells).toBe(370);
  });

  it("serialises concurrent claims of the same quest", async () => {
    const results = await Promise.all(
      Array.from({ length: 5 }, () => claim(db, USER_A, { slot: 1, shells: 20 })),
    );
    expect(results.filter((r) => r.outcome === "claimed")).toHaveLength(1);
    expect((await wallet(db, USER_A)).shells).toBe(20);
  });

  it("cleans up old counters, rerolls and claims", async () => {
    await note(db, USER_A, DAY - 20, ["catch"]);
    await note(db, USER_A, DAY, ["catch"]);
    await claim(db, USER_A, { slot: 0, day: DAY - 80 });
    await claim(db, USER_A, { slot: 0, day: DAY });
    const deleted = await db.query<{ n: number }>("select public.quest_cleanup($1) as n", [
      DAY - 14,
    ]);
    expect(deleted.rows[0]?.n).toBe(2);
    const left = await db.query("select day from public.quest_activity");
    expect(left.rows).toEqual([{ day: DAY }]);
  });

  it("is closed to clients (service role only)", async () => {
    for (const role of ["anon", "authenticated"]) {
      await db.exec(`set role ${role}`);
      await expect(db.query("select * from public.quest_claims")).rejects.toThrow();
      await expect(
        db.query("select public.quest_note($1, 1, '{catch}', now())", [USER_A]),
      ).rejects.toThrow();
      await expect(
        db.query(
          "select public.quest_claim($1, 'daily', 1, 0, 'catch-any', 10, 0, 40, null, 1, now())",
          [USER_A],
        ),
      ).rejects.toThrow();
      await db.exec("reset role");
    }
  });
});
