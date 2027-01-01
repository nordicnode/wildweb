import type { PGlite } from "@electric-sql/pglite";
import { EMPTY_TRAIL_RECORD, mergeTrailRecord, type TrailRecord } from "@wildweb/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createProfile, createTestDb } from "./helpers";

// Migration 0061 (ADR-0128): tutorial progress on the account, pinned quest
// unlocks for new players and the count-only First Trail funnel.

const USER_A = "11111111-1111-4111-8111-111111111111";
const USER_B = "22222222-2222-4222-8222-222222222222";
const USER_C = "33333333-3333-4333-8333-333333333333";
const USER_D = "44444444-4444-4444-8444-444444444444";
const GHOST = "99999999-9999-4999-8999-999999999999";
const DAY_MS = 86_400_000;
const DAY = 20_820; // 2027-01-03
const WEEK = Math.floor((DAY + 3) / 7);
const at = (day: number, hours = 12) => new Date(day * DAY_MS + hours * 3_600_000).toISOString();
const SEED = "0123456789abcdef0123456789abcdef";

type Json = Record<string, unknown>;

async function call(db: PGlite, sql: string, params: unknown[]): Promise<Json> {
  const res = await db.query<{ r: Json }>(`select ${sql} as r`, params);
  return res.rows[0]?.r as Json;
}

const save = (
  db: PGlite,
  user: string,
  o: { done?: number; steps?: number; skipped?: boolean; show?: boolean | null; now?: string },
) =>
  call(db, "public.trail_save($1, $2, $3, $4, $5, $6::timestamptz)", [
    user,
    o.done ?? 0,
    o.steps ?? 0,
    o.skipped ?? false,
    o.show === undefined ? null : o.show,
    o.now ?? at(DAY),
  ]);

const pin = (db: PGlite, user: string, daily: number | null, weekly: number | null, day = DAY) =>
  call(db, "public.quest_pin_systems($1, $2, $3, $4, $5, $6::timestamptz)", [
    user,
    day,
    Math.floor((day + 3) / 7),
    daily,
    weekly,
    at(day),
  ]);

const state = (db: PGlite, user: string, day = DAY) =>
  call(db, "public.quest_state($1, $2, $3, $4, $5, $6::timestamptz)", [
    user,
    day,
    Math.floor((day + 3) / 7),
    Math.floor((day + 3) / 7) * 7 - 3,
    SEED,
    at(day),
  ]);

/** The SQL record in the shape shared/src/onboarding.ts uses. */
function asRecord(trail: Json): TrailRecord {
  return {
    done: Number(trail.done),
    steps: Number(trail.steps),
    skippedAt: trail.skipped_at === null ? null : new Date(String(trail.skipped_at)).toISOString(),
    showEverything: trail.show_everything === true,
  };
}

describe("migration 0061: trail progress on the account", () => {
  let db: PGlite;

  beforeEach(async () => {
    db = await createTestDb();
    await createProfile(db, USER_A);
  });

  afterEach(async () => {
    await db.close();
  });

  it("starts every existing and new account with an empty record", async () => {
    const res = await db.query<Json>(
      `select trail_done, trail_steps, trail_skipped_at, trail_show_everything, trail_updated_at
         from public.profiles where id = $1`,
      [USER_A],
    );
    expect(res.rows[0]).toEqual({
      trail_done: 0,
      trail_steps: 0,
      trail_skipped_at: null,
      trail_show_everything: false,
      trail_updated_at: null,
    });
  });

  it("adds finished trails and steps from any device and never clears one", async () => {
    let r = await save(db, USER_A, { done: 0b0001, steps: 0b00011 });
    expect(r).toMatchObject({ outcome: "saved", trail: { done: 1, steps: 3 } });
    // A second device that knows about different trails adds to them.
    r = await save(db, USER_A, { done: 0b1000, steps: 0b00100 });
    expect(r).toMatchObject({ trail: { done: 9, steps: 7 } });
    // A stale device sending nothing keeps what the account has.
    r = await save(db, USER_A, { done: 0, steps: 0 });
    expect(r).toMatchObject({ trail: { done: 9, steps: 7 } });
  });

  it("sets the skip time once and keeps Show everything unless it is sent", async () => {
    let r = await save(db, USER_A, { skipped: true, show: true, now: at(DAY, 9) });
    expect(new Date(String((r.trail as Json).skipped_at)).toISOString()).toBe(at(DAY, 9));
    expect((r.trail as Json).show_everything).toBe(true);
    r = await save(db, USER_A, { skipped: true, now: at(DAY + 1) });
    expect(new Date(String((r.trail as Json).skipped_at)).toISOString()).toBe(at(DAY, 9));
    expect((r.trail as Json).show_everything).toBe(true);
    r = await save(db, USER_A, { show: false });
    expect((r.trail as Json).show_everything).toBe(false);
  });

  it("agrees with the shared mergeTrailRecord over a long random sequence", async () => {
    let expected: TrailRecord = { ...EMPTY_TRAIL_RECORD };
    let x = 12345;
    const next = () => {
      x = (x * 1103515245 + 12345) % 2147483648;
      return x;
    };
    for (let i = 0; i < 40; i++) {
      const done = next() % 512;
      const steps = next() % 32;
      const skipped = next() % 9 === 0;
      const showRoll = next() % 3;
      const show = showRoll === 0 ? null : showRoll === 1;
      const now = at(DAY, i % 24);
      const r = await save(db, USER_A, { done, steps, skipped, show, now });
      expected = mergeTrailRecord(
        expected,
        {
          done,
          steps,
          ...(skipped ? { skipped: true as const } : {}),
          ...(show === null ? {} : { showEverything: show }),
        },
        now,
      );
      expect(asRecord(r.trail as Json), `step ${i}`).toEqual(expected);
    }
  });

  it("refuses out-of-range bits and unknown players without writing", async () => {
    expect(await save(db, USER_A, { done: 512 })).toEqual({ outcome: "invalid" });
    expect(await save(db, USER_A, { steps: 32 })).toEqual({ outcome: "invalid" });
    expect(await save(db, USER_A, { done: -1 })).toEqual({ outcome: "invalid" });
    expect(await save(db, GHOST, { done: 1 })).toEqual({ outcome: "profile_missing" });
    const res = await db.query<{ trail_done: number; trail_updated_at: Date | null }>(
      "select trail_done, trail_updated_at from public.profiles where id = $1",
      [USER_A],
    );
    expect(res.rows[0]).toEqual({ trail_done: 0, trail_updated_at: null });
  });

  it("guards the row itself: a direct write cannot clear a bit or move the skip time", async () => {
    await save(db, USER_A, { done: 0b11, steps: 0b1, skipped: true });
    await expect(
      db.query("update public.profiles set trail_done = 1 where id = $1", [USER_A]),
    ).rejects.toThrow(/cannot be cleared/);
    await expect(
      db.query("update public.profiles set trail_steps = 0 where id = $1", [USER_A]),
    ).rejects.toThrow(/cannot be cleared/);
    await expect(
      db.query("update public.profiles set trail_skipped_at = null where id = $1", [USER_A]),
    ).rejects.toThrow(/set/);
    await expect(
      db.query("update public.profiles set trail_done = 1024 where id = $1", [USER_A]),
    ).rejects.toThrow();
  });
});

describe("migration 0061: pinned quest unlocks", () => {
  let db: PGlite;

  beforeEach(async () => {
    db = await createTestDb();
    await createProfile(db, USER_A);
  });

  afterEach(async () => {
    await db.close();
  });

  it("keeps the first value pinned for a day and a week", async () => {
    expect(await pin(db, USER_A, 15, 15)).toEqual({
      outcome: "pinned",
      daily_systems: 15,
      weekly_systems: 15,
    });
    // A later request with more systems (a trail finished mid-day) gets the pin.
    expect(await pin(db, USER_A, 127, 127)).toEqual({
      outcome: "pinned",
      daily_systems: 15,
      weekly_systems: 15,
    });
    // Tomorrow is a new day in the same week: a fresh daily pin, the week's stays.
    expect(Math.floor((DAY + 1 + 3) / 7)).toBe(WEEK);
    expect(await pin(db, USER_A, 63, 127, DAY + 1)).toEqual({
      outcome: "pinned",
      daily_systems: 63,
      weekly_systems: 15,
    });
  });

  it("pins nothing for a period sent as null, and refuses bad masks and unknown players", async () => {
    expect(await pin(db, USER_A, null, 15)).toEqual({
      outcome: "pinned",
      daily_systems: null,
      weekly_systems: 15,
    });
    expect(await pin(db, USER_A, 128, null)).toEqual({ outcome: "invalid" });
    expect(await pin(db, USER_A, null, -1)).toEqual({ outcome: "invalid" });
    expect(await pin(db, GHOST, 15, 15)).toEqual({ outcome: "profile_missing" });
  });

  it("returns the hatch time, trail record and pins from quest_state, next to what 0017 returned", async () => {
    await db.query("update public.profiles set hatched_at = $2 where id = $1", [
      USER_A,
      at(DAY, 8),
    ]);
    let r = await state(db, USER_A);
    expect(r).toMatchObject({
      outcome: "ok",
      week_seed: SEED,
      shells: 0,
      reroll_slot: null,
      claims: [],
      streak: null,
      trail: { done: 0, steps: 0, skipped_at: null, show_everything: false },
      daily_systems: null,
      weekly_systems: null,
    });
    expect(new Date(String(r.hatched_at)).toISOString()).toBe(at(DAY, 8));
    expect(r.day_counters).toMatchObject({ "dex.new": 0, win: 0, flip: 0, "hold.hours": 0 });
    await save(db, USER_A, { done: 8, steps: 5 });
    await pin(db, USER_A, 47, 15);
    r = await state(db, USER_A);
    expect(r).toMatchObject({
      trail: { done: 8, steps: 5 },
      daily_systems: 47,
      weekly_systems: 15,
    });
    // Another day has no daily pin yet; the week's pin still stands.
    r = await state(db, USER_A, DAY + 1);
    expect(r.daily_systems).toBeNull();
  });

  it("drops pins with the old quest counters in quest_cleanup", async () => {
    await pin(db, USER_A, 15, 15, DAY - 30);
    await pin(db, USER_A, 15, 15, DAY);
    await db.query("select public.quest_cleanup($1)", [DAY - 14]);
    const res = await db.query<{ period_kind: string; period: number }>(
      "select period_kind, period from public.quest_unlocks order by period_kind, period",
    );
    expect(res.rows).toEqual([
      { period_kind: "daily", period: DAY },
      { period_kind: "weekly", period: WEEK },
    ]);
  });

  it("is gone with the account", async () => {
    await pin(db, USER_A, 15, 15);
    await db.query("delete from auth.users where id = $1", [USER_A]);
    const res = await db.query<{ n: number }>(
      "select count(*)::int as n from public.quest_unlocks",
    );
    expect(res.rows[0]?.n).toBe(0);
  });
});

describe("migration 0061: onboarding_funnel", () => {
  let db: PGlite;

  beforeEach(async () => {
    db = await createTestDb();
  });

  afterEach(async () => {
    await db.close();
  });

  async function player(
    id: string,
    o: {
      createdDay: number;
      tribe?: boolean;
      hatched?: boolean;
      caught?: boolean;
      seenOnly?: boolean;
      done?: number;
      steps?: number;
      skipped?: boolean;
    },
  ) {
    await createProfile(db, id);
    await db.query("update public.profiles set created_at = $2 where id = $1", [
      id,
      at(o.createdDay),
    ]);
    if (o.tribe) {
      await db.query("update public.profiles set tribe_id = 'mossborn' where id = $1", [id]);
    }
    if (o.hatched) {
      await db.query("update public.profiles set hatched_at = $2 where id = $1", [
        id,
        at(o.createdDay, 13),
      ]);
    }
    if (o.caught || o.seenOnly) {
      await db.query(
        `insert into public.player_dex (player_id, species_id, times_seen, first_seen_at, times_caught, first_caught_at)
         values ($1, 'glowmoth', 1, $2, $3, $4)`,
        [id, at(o.createdDay, 14), o.caught ? 1 : 0, o.caught ? at(o.createdDay, 14) : null],
      );
    }
    if (o.done || o.steps || o.skipped) {
      await save(db, id, {
        done: o.done ?? 0,
        steps: o.steps ?? 0,
        skipped: o.skipped ?? false,
      });
    }
  }

  const funnel = async (from: string, to: string) =>
    (
      await db.query<{ step_no: number; step: string; players: number }>(
        "select step_no, step, players::int as players from public.onboarding_funnel($1, $2)",
        [from, to],
      )
    ).rows;

  it("counts how many players in the sign-up window reached each First Trail step", async () => {
    // A: the whole First Trail. B: caught, opened the dex, then stopped.
    // C: hatched, only saw a creature (no catch), then skipped. D: signed up only.
    // E: signed up before the window and finished everything (not counted).
    await player(USER_A, {
      createdDay: DAY,
      tribe: true,
      hatched: true,
      caught: true,
      done: 0b101,
      steps: 0b11111,
    });
    await player(USER_B, {
      createdDay: DAY,
      tribe: true,
      hatched: true,
      caught: true,
      steps: 0b11,
    });
    await player(USER_C, {
      createdDay: DAY + 1,
      tribe: true,
      hatched: true,
      seenOnly: true,
      skipped: true,
    });
    await player(USER_D, { createdDay: DAY + 2 });
    await player(GHOST, {
      createdDay: DAY - 5,
      tribe: true,
      hatched: true,
      caught: true,
      done: 1,
      steps: 31,
    });

    expect(await funnel(at(DAY, 0), at(DAY + 3, 0))).toEqual([
      { step_no: 1, step: "signed_up", players: 4 },
      { step_no: 2, step: "picked_tribe", players: 3 },
      { step_no: 3, step: "hatched", players: 3 },
      { step_no: 4, step: "first_catch", players: 2 },
      { step_no: 5, step: "opened_dex", players: 2 },
      { step_no: 6, step: "scouted", players: 1 },
      { step_no: 7, step: "guarded", players: 1 },
      { step_no: 8, step: "saw_map", players: 1 },
      { step_no: 9, step: "finished_first_trail", players: 1 },
      { step_no: 10, step: "skipped_tutorial", players: 1 },
      { step_no: 11, step: "first_den", players: 0 },
      { step_no: 12, step: "first_trade", players: 0 },
      { step_no: 13, step: "day_2_return", players: 0 },
    ]);

    // The window is half-open and narrows the cohort.
    const firstDay = await funnel(at(DAY, 0), at(DAY + 1, 0));
    expect(firstDay.find((r) => r.step === "signed_up")?.players).toBe(2);
    expect(firstDay.find((r) => r.step === "skipped_tutorial")?.players).toBe(0);
  });

  it("counts a held den, a trade and a return on a later day (migration 0106, ADR-0320)", async () => {
    await player(USER_A, { createdDay: DAY, tribe: true });
    await player(USER_B, { createdDay: DAY, tribe: true });
    await player(USER_C, { createdDay: DAY, tribe: true });
    await player(USER_D, { createdDay: DAY, tribe: true });
    // A holds a den (a guard posted on a site), D never does.
    await db.query("insert into public.dens (domain, biome) values ($1, 'swamp')", [
      "hidden-site.example",
    ]);
    const guard = await db.query<{ id: string }>(
      "insert into public.creatures (owner_id, species_id, stats, status, is_starter) values ($1, 'bognewt', $2::jsonb, 'posted', false) returning id",
      [USER_A, JSON.stringify({ vigor: 4, bite: 2, guard: 10, wits: 2 })],
    );
    await db.query(
      "insert into public.den_guards (den_domain, creature_id, player_id, posted_at) values ($1, $2, $3, $4::timestamptz)",
      ["hidden-site.example", guard.rows[0]?.id, USER_A, at(DAY, 15)],
    );
    // B bought from the Trader once.
    await db.query(
      "insert into public.trades (user_id, request_id, sku, price, outcome, created_at) values ($1, 'req-12345678', 'item:berry-pouch', 40, '{}'::jsonb, $2::timestamptz)",
      [USER_B, at(DAY, 15)],
    );
    // C came back the next UTC day; D only played on the sign-up day.
    await db.query(
      "insert into public.quest_activity (player_id, day, counters, updated_at) values ($1, $2, '{}'::jsonb, $3::timestamptz), ($4, $5, '{}'::jsonb, $6::timestamptz)",
      [USER_C, DAY + 1, at(DAY + 1, 10), USER_D, DAY, at(DAY, 10)],
    );

    const rows = await funnel(at(DAY, 0), at(DAY + 3, 0));
    const count = (step: string) => rows.find((r) => r.step === step)?.players;
    expect(count("signed_up")).toBe(4);
    expect(count("first_den")).toBe(1);
    expect(count("first_trade")).toBe(1);
    expect(count("day_2_return")).toBe(1);
    // Counts only, and nothing about where anyone browsed or held a den.
    const text = JSON.stringify(rows);
    expect(text).not.toContain("hidden-site.example");
    expect(text).not.toContain("http");
    expect(text).not.toContain(USER_A);
    expect(text).not.toContain(USER_C);
  });

  it("returns counts only: three columns, no ids or times", async () => {
    await player(USER_A, { createdDay: DAY, hatched: true });
    const res = await db.query("select * from public.onboarding_funnel($1, $2)", [
      at(DAY, 0),
      at(DAY + 1, 0),
    ]);
    expect(res.fields.map((f) => f.name)).toEqual(["step_no", "step", "players"]);
    expect(JSON.stringify(res.rows)).not.toContain(USER_A);
  });

  it("is for the service role only", async () => {
    const res = await db.query<{ role: string; can: boolean }>(
      `select r as role, has_function_privilege(r, 'public.onboarding_funnel(timestamptz, timestamptz)', 'execute') as can
         from unnest(array['anon', 'authenticated', 'service_role']) r`,
    );
    expect(res.rows).toEqual([
      { role: "anon", can: false },
      { role: "authenticated", can: false },
      { role: "service_role", can: true },
    ]);
    for (const fn of [
      "public.trail_save(uuid, int, int, boolean, boolean, timestamptz)",
      "public.quest_pin_systems(uuid, int, int, int, int, timestamptz)",
    ]) {
      const r = await db.query<{ anon: boolean; authed: boolean }>(
        `select has_function_privilege('anon', $1, 'execute') as anon,
                has_function_privilege('authenticated', $1, 'execute') as authed`,
        [fn],
      );
      expect(r.rows[0], fn).toEqual({ anon: false, authed: false });
    }
    const table = await db.query<{ can: boolean }>(
      "select has_table_privilege('authenticated', 'public.quest_unlocks', 'select') as can",
    );
    expect(table.rows[0]?.can).toBe(false);
  });
});
