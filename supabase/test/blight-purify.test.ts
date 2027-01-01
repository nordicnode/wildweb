import type { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createProfile, createTestDb, STATS } from "./helpers";

// Migration 0021 (ADR-0108): a Blighted creature is caught normally, then seven
// distinct UTC days with a successful POST /tend (tend_creature) purify it and
// set cleansed_at. No stats change; existing creatures keep null timestamps.

const USER = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const T0 = Date.UTC(2027, 0, 1, 12);
const at = (ms: number) => new Date(ms).toISOString();

interface BlightColumns {
  status: string;
  ko_until: string | null;
  ko_tends: number;
  blighted_at: string | null;
  cleansed_at: string | null;
  blight_care_days: number;
  blight_care_day: string | null;
  stats: unknown;
}

type CatchResult = {
  outcome: string;
  creature?: BlightColumns & { id: string };
};

type TendResult = {
  outcome: string;
  retry_at?: string;
  tends_left?: number;
  creature?: BlightColumns;
};

let slotCounter = 0;

async function seedPlayer(db: PGlite, userId = USER): Promise<void> {
  await createProfile(db, userId);
  await db.query(
    "update public.profiles set tribe_id = 'mossborn', energy_updated_at = $2 where id = $1",
    [userId, at(T0)],
  );
}

async function catchCreature(
  db: PGlite,
  options: {
    user?: string;
    blighted?: boolean;
    caught?: boolean;
    now?: number;
    species?: string;
  } = {},
): Promise<CatchResult> {
  slotCounter += 1;
  const slot = new Date(Date.UTC(2027, 0, 1) - slotCounter * HOUR).toISOString();
  const res = await db.query<{ result: CatchResult }>(
    "select public.attempt_catch($1, $2, $3::timestamptz, $4, 'common', $5, $6::jsonb, 1, $7::timestamptz, 30, 200, null, null, $8) as result",
    [
      options.user ?? USER,
      "wilds:jungle:1234",
      slot,
      options.species ?? "glowmoth",
      options.caught ?? true,
      STATS,
      at(options.now ?? T0),
      options.blighted ?? false,
    ],
  );
  return res.rows[0]?.result as CatchResult;
}

async function tend(
  db: PGlite,
  userId: string,
  creatureId: string,
  atMs: number,
  careDays?: number,
) {
  const res =
    careDays === undefined
      ? await db.query<{ result: TendResult }>(
          "select public.tend_creature($1, $2, $3::timestamptz) as result",
          [userId, creatureId, at(atMs)],
        )
      : await db.query<{ result: TendResult }>(
          "select public.tend_creature($1, $2, $3::timestamptz, 1800, 4, 3600, $4) as result",
          [userId, creatureId, at(atMs), careDays],
        );
  return res.rows[0]?.result as TendResult;
}

async function columnsOf(db: PGlite, creatureId: string): Promise<BlightColumns> {
  const res = await db.query<BlightColumns>(
    "select status, ko_until, ko_tends, blighted_at, cleansed_at, blight_care_days, blight_care_day, stats from public.creatures where id = $1",
    [creatureId],
  );
  return res.rows[0] as BlightColumns;
}

function iso(value: unknown): string | null {
  if (value === null || value === undefined) {
    return null;
  }
  return new Date(value as string | Date).toISOString();
}

/** JSONB timestamps render with +00:00; normalise every row to ISO Z strings. */
function blightView(row: BlightColumns | undefined) {
  if (!row) {
    return null;
  }
  return {
    status: row.status,
    ko_until: iso(row.ko_until),
    ko_tends: row.ko_tends,
    blighted_at: iso(row.blighted_at),
    cleansed_at: iso(row.cleansed_at),
    blight_care_days: row.blight_care_days,
    blight_care_day: row.blight_care_day
      ? new Date(row.blight_care_day as string | Date).toISOString().slice(0, 10)
      : null,
    stats: row.stats,
  };
}

describe("Blighted creature purification (0021)", () => {
  let db: PGlite;

  beforeEach(async () => {
    db = await createTestDb();
  });

  afterEach(async () => {
    await db.close();
  });

  it("leaves existing creatures unaffected and stamps blighted_at only on a Blighted catch", async () => {
    await seedPlayer(db);
    const legacy = await db.query<{ id: string }>(
      "insert into public.creatures (owner_id, species_id, stats) values ($1, 'bognewt', $2::jsonb) returning id",
      [USER, STATS],
    );
    const legacyRow = await columnsOf(db, legacy.rows[0]?.id as string);
    expect(legacyRow).toMatchObject({
      blighted_at: null,
      cleansed_at: null,
      blight_care_days: 0,
      blight_care_day: null,
    });

    const plain = await catchCreature(db, { blighted: false });
    expect(plain.outcome).toBe("caught");
    expect(blightView(plain.creature)).toMatchObject({
      blighted_at: null,
      cleansed_at: null,
      blight_care_days: 0,
      blight_care_day: null,
    });

    const blighted = await catchCreature(db, { blighted: true });
    expect(blighted.outcome).toBe("caught");
    expect(blightView(blighted.creature)).toMatchObject({
      blighted_at: at(T0),
      cleansed_at: null,
      blight_care_days: 0,
      blight_care_day: null,
      stats: JSON.parse(STATS),
    });

    const escaped = await catchCreature(db, { blighted: true, caught: false });
    expect(escaped.outcome).toBe("escaped");
    expect(escaped.creature).toBeNull();

    // The 0014 13-argument call still works: p_blighted defaults to false.
    slotCounter += 1;
    const slot = new Date(Date.UTC(2027, 0, 1) - slotCounter * HOUR).toISOString();
    const oldCall = await db.query<{ result: CatchResult }>(
      "select public.attempt_catch($1, $2, $3::timestamptz, 'glowmoth', 'common', true, $4::jsonb, 1, $5::timestamptz, 30, 200, null, null) as result",
      [USER, "wilds:jungle:1234", slot, STATS, at(T0)],
    );
    expect(blightView(oldCall.rows[0]?.result.creature)).toMatchObject({ blighted_at: null });
  });

  it("tends a healthy Blighted creature once per UTC day and cleanses it on the seventh day", async () => {
    await seedPlayer(db);
    const caught = await catchCreature(db, { blighted: true });
    const id = caught.creature?.id as string;
    const energyBefore = await db.query<{ energy: number }>(
      "select energy from public.profiles where id = $1",
      [USER],
    );

    const first = await tend(db, USER, id, T0);
    expect(first.outcome).toBe("tended");
    expect(blightView(first.creature)).toMatchObject({
      status: "home",
      blighted_at: at(T0),
      cleansed_at: null,
      blight_care_days: 1,
      blight_care_day: "2027-01-01",
    });

    // Same UTC day: refused until 00:00 UTC, no extra day counted.
    const sameDay = await tend(db, USER, id, T0 + HOUR);
    expect(sameDay.outcome).toBe("tend_cooldown");
    expect(new Date(sameDay.retry_at as string).toISOString()).toBe("2027-01-02T00:00:00.000Z");
    expect((await columnsOf(db, id)).blight_care_days).toBe(1);

    // 00:00 UTC is a new care day even though only 12 h passed.
    const midnight = await tend(db, USER, id, Date.UTC(2027, 0, 2, 0, 0));
    expect(midnight.outcome).toBe("tended");
    expect(blightView(midnight.creature)).toMatchObject({
      blight_care_days: 2,
      blight_care_day: "2027-01-02",
    });

    for (let day = 2; day <= 6; day++) {
      const now = Date.UTC(2027, 0, 1 + day, 12);
      const res = await tend(db, USER, id, now);
      expect(res.outcome, `day ${day + 1}`).toBe("tended");
      expect(res.creature?.blight_care_days, `day ${day + 1}`).toBe(day + 1);
      expect(iso(res.creature?.cleansed_at), `day ${day + 1}`).toBe(day === 6 ? at(now) : null);
    }
    const done = blightView(await columnsOf(db, id));
    expect(done).toMatchObject({
      blighted_at: at(T0),
      cleansed_at: at(Date.UTC(2027, 0, 7, 12)),
      blight_care_days: 7,
      blight_care_day: "2027-01-07",
      stats: JSON.parse(STATS),
    });

    // Cleansed: no longer blighted, so a healthy creature cannot be tended.
    const after = await tend(db, USER, id, Date.UTC(2027, 0, 8, 12));
    expect(after.outcome).toBe("not_ko");
    expect((await columnsOf(db, id)).blight_care_days).toBe(7);
    const energyAfter = await db.query<{ energy: number }>(
      "select energy from public.profiles where id = $1",
      [USER],
    );
    expect(energyAfter.rows[0]?.energy).toBe(energyBefore.rows[0]?.energy);
  });

  it("counts a KO tend on a Blighted creature as one care day without changing the KO rules", async () => {
    await seedPlayer(db);
    const caught = await catchCreature(db, { blighted: true });
    const id = caught.creature?.id as string;
    await db.query("update public.creatures set status = 'ko', ko_until = $2 where id = $1", [
      id,
      at(T0 + 8 * HOUR),
    ]);

    const first = await tend(db, USER, id, T0);
    expect(first.outcome).toBe("tended");
    expect(blightView(first.creature)).toMatchObject({
      status: "ko",
      ko_tends: 1,
      blight_care_days: 1,
      blight_care_day: "2027-01-01",
      cleansed_at: null,
    });
    expect(new Date(first.creature?.ko_until as string).getTime()).toBe(T0 + 7.5 * HOUR);

    // A second KO tend the same UTC day still cuts the KO but adds no care day.
    const second = await tend(db, USER, id, T0 + HOUR);
    expect(second.outcome).toBe("tended");
    expect(blightView(second.creature)).toMatchObject({ ko_tends: 2, blight_care_days: 1 });
    expect(new Date(second.creature?.ko_until as string).getTime()).toBe(T0 + 7 * HOUR);

    // Reaching the seventh care day through a KO tend sets cleansed_at too.
    await db.query(
      "update public.creatures set blight_care_days = 6, blight_care_day = '2026-12-31', status = 'ko', ko_until = $2 where id = $1",
      [id, at(T0 + 2 * HOUR + 8 * HOUR)],
    );
    const seventh = await tend(db, USER, id, T0 + 2 * HOUR);
    expect(seventh.outcome).toBe("tended");
    expect(blightView(seventh.creature)).toMatchObject({
      status: "ko",
      blight_care_days: 7,
      blight_care_day: "2027-01-01",
      cleansed_at: at(T0 + 2 * HOUR),
    });
    expect(new Date(seventh.creature?.ko_until as string).getTime()).toBe(
      T0 + 2 * HOUR + 7.5 * HOUR,
    );

    // KO cap still refuses before any care day is counted (fresh blighted creature).
    const other = await catchCreature(db, { blighted: true });
    const cappedId = other.creature?.id as string;
    await db.query(
      "update public.creatures set status = 'ko', ko_until = $2, blight_care_days = 2, blight_care_day = '2026-12-31' where id = $1",
      [cappedId, at(T0 + 24 * HOUR + 8 * HOUR)],
    );
    // The new-KO trigger resets ko_tends; set the cap in a second update.
    await db.query("update public.creatures set ko_tends = 4 where id = $1", [cappedId]);
    const capped = await tend(db, USER, cappedId, T0 + 24 * HOUR);
    expect(capped.outcome).toBe("tend_cap");
    expect((await columnsOf(db, cappedId)).blight_care_days).toBe(2);
  });

  it("honours the p_care_days argument passed by the Worker", async () => {
    await seedPlayer(db);
    const caught = await catchCreature(db, { blighted: true });
    const id = caught.creature?.id as string;
    await db.query(
      "update public.creatures set blight_care_days = 5, blight_care_day = '2026-12-31' where id = $1",
      [id],
    );
    const res = await tend(db, USER, id, T0, 6);
    expect(res.outcome).toBe("tended");
    expect(blightView(res.creature)).toMatchObject({
      blight_care_days: 6,
      cleansed_at: at(T0),
    });
  });

  it("refuses healthy non-Blighted creatures, other players' creatures and missing profiles", async () => {
    await seedPlayer(db);
    await seedPlayer(db, OTHER);
    const plain = await catchCreature(db, { blighted: false });
    expect((await tend(db, USER, plain.creature?.id as string, T0)).outcome).toBe("not_ko");

    const theirs = await catchCreature(db, { user: OTHER, blighted: true });
    expect((await tend(db, USER, theirs.creature?.id as string, T0)).outcome).toBe(
      "creature_not_found",
    );
    const ghost = "99999999-9999-4999-8999-999999999999";
    expect((await tend(db, ghost, theirs.creature?.id as string, T0)).outcome).toBe(
      "profile_missing",
    );
  });

  it("grants execute only to service_role on the new function signatures", async () => {
    for (const [role, allowed] of [
      ["anon", false],
      ["authenticated", false],
      ["service_role", true],
    ] as const) {
      for (const signature of [
        // 0060 added a trailing p_first_wild (ADR-0127).
        "public.attempt_catch(uuid, text, timestamptz, text, text, boolean, jsonb, int, timestamptz, int, int, jsonb, jsonb, boolean, boolean)",
        "public.tend_creature(uuid, uuid, timestamptz, int, int, int, int)",
      ]) {
        const res = await db.query<{ allowed: boolean }>(
          "select has_function_privilege($1, $2, 'execute') as allowed",
          [role, signature],
        );
        expect(res.rows[0]?.allowed, `${role} ${signature}`).toBe(allowed);
      }
    }
    const old = await db.query<{ attempt: string | null; tend: string | null }>(
      "select to_regprocedure('public.attempt_catch(uuid, text, timestamptz, text, text, boolean, jsonb, int, timestamptz, int, int, jsonb, jsonb)')::text as attempt, to_regprocedure('public.tend_creature(uuid, uuid, timestamptz, int, int, int)')::text as tend",
    );
    expect(old.rows[0]).toEqual({ attempt: null, tend: null });
  });
});
