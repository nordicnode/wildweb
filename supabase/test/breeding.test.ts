import type { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { applyMigrationFile, createProfile, createTestDb, STATS } from "./helpers";

// Migration 0019 (ADR-0103): breeding — creatures.bred_at, eggs.request_id and
// breed_creatures.

const USER_A = "11111111-1111-4111-8111-111111111111";
const USER_B = "22222222-2222-4222-8222-222222222222";
const NOW = "2027-01-05T12:00:00.000Z";
const NOW_MS = Date.parse(NOW);
const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
const at = (ms: number) => new Date(ms).toISOString();
const GENOME = JSON.stringify({ v: "1", body: "bognewt" });
const TRAINING = JSON.stringify({ genes: "0123456", temperament: "bold" });

type Json = Record<string, unknown>;

async function call(db: PGlite, sql: string, params: unknown[]): Promise<Json> {
  const res = await db.query<{ r: Json }>(`select ${sql} as r`, params);
  return res.rows[0]?.r as Json;
}

async function addCreature(
  db: PGlite,
  ownerId: string,
  options: {
    speciesId?: string;
    status?: string;
    koUntil?: string | null;
    bredAt?: string | null;
  } = {},
): Promise<string> {
  const res = await db.query<{ id: string }>(
    `insert into public.creatures (owner_id, species_id, stats, is_starter, status, ko_until, bred_at)
     values ($1, $2, $3::jsonb, false, $4, $5::timestamptz, $6::timestamptz)
     returning id`,
    [
      ownerId,
      options.speciesId ?? "bognewt",
      STATS,
      options.status ?? "home",
      options.koUntil ?? null,
      options.bredAt ?? null,
    ],
  );
  return res.rows[0]?.id as string;
}

const breed = (
  db: PGlite,
  user: string,
  a: string,
  b: string,
  requestId: string,
  options: {
    nowMs?: number;
    genome?: string | null;
    training?: string | null;
    cap?: number;
    cooldown?: number;
  } = {},
) =>
  call(
    db,
    "public.breed_creatures($1, $2, $3, $4, $5::jsonb, $6::jsonb, $7::timestamptz, $8, $9)",
    [
      user,
      a,
      b,
      requestId,
      options.genome === undefined ? GENOME : options.genome,
      options.training === undefined ? TRAINING : options.training,
      at(options.nowMs ?? NOW_MS),
      options.cap ?? 2,
      options.cooldown ?? 72,
    ],
  );

describe("0019 breeding", () => {
  let db: PGlite;

  beforeEach(async () => {
    db = await createTestDb();
  });

  afterEach(async () => {
    await db.close();
  });

  it("adds bred_at and request_id to existing rows as null", async () => {
    const old = await createTestDb({ before: "0019" });
    try {
      await createProfile(old, USER_A);
      const creature = await old.query<{ id: string }>(
        "insert into public.creatures (owner_id, species_id, stats, is_starter) values ($1, 'bognewt', $2, true) returning id",
        [USER_A, STATS],
      );
      await old.query(
        "insert into public.eggs (owner_id, species_id, domain, found_at) values ($1, 'bognewt', 'quest:d1', $2::timestamptz)",
        [USER_A, NOW],
      );
      await applyMigrationFile(old, "0019_breeding.sql");
      const bred = await old.query<{ bred_at: string | null }>(
        "select bred_at from public.creatures where id = $1",
        [creature.rows[0]?.id],
      );
      expect(bred.rows[0]?.bred_at).toBeNull();
      const egg = await old.query<{ request_id: string | null; hatched_at: string | null }>(
        "select request_id, hatched_at from public.eggs",
      );
      expect(egg.rows[0]).toEqual({ request_id: null, hatched_at: null });
    } finally {
      await old.close();
    }
  });

  it("inserts a bred egg with genome, training, request_id and a 24 h hatch, and stamps both parents", async () => {
    await createProfile(db, USER_A);
    const a = await addCreature(db, USER_A);
    const b = await addCreature(db, USER_A, { speciesId: "glowmoth" });

    const result = await breed(db, USER_A, a, b, "req-00000001");
    expect(result.outcome).toBe("bred");
    const egg = result.egg as { id: string; species_id: string; hatch_at: string };
    expect(egg.species_id).toBe("bognewt");

    const row = await db.query<{
      owner_id: string;
      species_id: string;
      domain: string;
      hatch_at: string | Date;
      genome: unknown;
      training: unknown;
      request_id: string;
      hatched_at: string | null;
    }>(
      "select owner_id, species_id, domain, hatch_at, genome, training, request_id, hatched_at from public.eggs where id = $1",
      [egg.id],
    );
    expect(row.rows[0]).toMatchObject({
      owner_id: USER_A,
      species_id: "bognewt",
      domain: "breed",
      genome: { v: "1", body: "bognewt" },
      training: { genes: "0123456", temperament: "bold" },
      request_id: "req-00000001",
      hatched_at: null,
    });
    expect(Date.parse(String(row.rows[0]?.hatch_at))).toBe(NOW_MS + DAY_MS);

    const parents = await db.query<{ id: string; bred_at: string | Date; status: string }>(
      "select id, bred_at, status from public.creatures order by id",
    );
    for (const parent of parents.rows) {
      expect(Date.parse(String(parent.bred_at))).toBe(NOW_MS);
      expect(parent.status).toBe("home");
    }
    const count = await db.query<{ n: string }>(
      "select count(*) as n from public.creatures where owner_id = $1",
      [USER_A],
    );
    expect(Number(count.rows[0]?.n)).toBe(2);

    // The egg hatches into a level 1 creature with the stored genome and training.
    const hatched = await call(db, "public.hatch_egg($1, $2, $3::timestamptz, $4)", [
      USER_A,
      egg.id,
      at(NOW_MS + DAY_MS),
      200,
    ]);
    expect(hatched.outcome).toBe("hatched");
    const creature = hatched.creature as Json;
    expect(creature.genome).toEqual({ v: "1", body: "bognewt" });
    expect(creature.genes).toBe("0123456");
    expect(creature.temperament).toBe("bold");
    expect(creature.xp).toBe(0);
  });

  it("answers a retried requestId with the same egg and no second egg or stamp", async () => {
    await createProfile(db, USER_A);
    const a = await addCreature(db, USER_A);
    const b = await addCreature(db, USER_A);
    const first = await breed(db, USER_A, a, b, "req-00000001");
    const firstEgg = first.egg as { id: string; hatch_at: string };

    const retry = await breed(db, USER_A, a, b, "req-00000001", { nowMs: NOW_MS + HOUR_MS });
    expect(retry.outcome).toBe("already_bred");
    const retryEgg = retry.egg as { id: string; hatch_at: string };
    expect(retryEgg.id).toBe(firstEgg.id);
    expect(Date.parse(String(retryEgg.hatch_at))).toBe(Date.parse(String(firstEgg.hatch_at)));

    const eggs = await db.query("select id from public.eggs where owner_id = $1", [USER_A]);
    expect(eggs.rows).toHaveLength(1);
    const parent = await db.query<{ bred_at: string | Date }>(
      "select bred_at from public.creatures where id = $1",
      [a],
    );
    expect(Date.parse(String(parent.rows[0]?.bred_at))).toBe(NOW_MS);
  });

  it("enforces ownership, distinct parents, profile and input shape", async () => {
    await createProfile(db, USER_A);
    await createProfile(db, USER_B);
    const a = await addCreature(db, USER_A);
    const b = await addCreature(db, USER_A);
    const theirs = await addCreature(db, USER_B);

    expect((await breed(db, USER_A, a, theirs, "req-00000001")).outcome).toBe("creature_not_found");
    expect(
      (await breed(db, USER_A, a, "44444444-4444-4444-8444-444444444444", "req-00000002")).outcome,
    ).toBe("creature_not_found");
    expect((await breed(db, USER_A, a, a, "req-00000003")).outcome).toBe("same_parent");
    expect(
      (await breed(db, "55555555-5555-4555-8555-555555555555", a, b, "req-00000004")).outcome,
    ).toBe("profile_missing");
    expect((await breed(db, USER_A, a, b, "short")).outcome).toBe("invalid");
    expect((await breed(db, USER_A, a, b, "req-00000005", { genome: null })).outcome).toBe(
      "invalid",
    );
    expect(
      (await breed(db, USER_A, a, b, "req-00000006", { genome: JSON.stringify({ v: "1" }) }))
        .outcome,
    ).toBe("invalid");
    await expect(
      breed(db, USER_A, a, b, "req-00000007", {
        training: JSON.stringify({ genes: "xyz", temperament: "bold" }),
      }),
    ).rejects.toThrow(/check constraint/i);
    const eggs = await db.query("select id from public.eggs");
    expect(eggs.rows).toHaveLength(0);
  });

  it("refuses a knocked-out parent but allows a recovered or posted one", async () => {
    await createProfile(db, USER_A);
    const a = await addCreature(db, USER_A, { status: "posted" });
    const resting = await addCreature(db, USER_A, {
      status: "ko",
      koUntil: at(NOW_MS + 5 * HOUR_MS),
    });
    const ko = await breed(db, USER_A, a, resting, "req-00000001");
    expect(ko.outcome).toBe("parent_ko");

    const recovered = await addCreature(db, USER_A, {
      status: "ko",
      koUntil: at(NOW_MS - 1),
    });
    const ok = await breed(db, USER_A, a, recovered, "req-00000002");
    expect(ok.outcome).toBe("bred");
  });

  it("enforces the 72 h cooldown per parent with retry_at", async () => {
    await createProfile(db, USER_A);
    const cooling = await addCreature(db, USER_A, { bredAt: at(NOW_MS - 71 * HOUR_MS) });
    const fresh = await addCreature(db, USER_A);
    const result = await breed(db, USER_A, cooling, fresh, "req-00000001");
    expect(result.outcome).toBe("parent_cooldown");
    expect(Date.parse(String(result.retry_at))).toBe(NOW_MS + HOUR_MS);

    const after = await breed(db, USER_A, cooling, fresh, "req-00000002", {
      nowMs: NOW_MS + HOUR_MS,
    });
    expect(after.outcome).toBe("bred");
  });

  it("allows 2 bred eggs per player per UTC day and counts nothing else", async () => {
    await createProfile(db, USER_A);
    await createProfile(db, USER_B);
    const a1 = await addCreature(db, USER_A);
    const a2 = await addCreature(db, USER_A);
    const a3 = await addCreature(db, USER_A);
    const a4 = await addCreature(db, USER_A);
    const a5 = await addCreature(db, USER_A);
    const a6 = await addCreature(db, USER_A);
    const b1 = await addCreature(db, USER_B);
    const b2 = await addCreature(db, USER_B);

    // A non-bred egg from earlier today does not count toward the cap.
    await db.query(
      "insert into public.eggs (owner_id, species_id, domain, found_at) values ($1, 'bognewt', 'quest:d1', $2::timestamptz)",
      [USER_A, at(NOW_MS - HOUR_MS)],
    );

    expect((await breed(db, USER_A, a1, a2, "req-00000001")).outcome).toBe("bred");
    expect((await breed(db, USER_A, a3, a4, "req-00000002")).outcome).toBe("bred");
    const capped = await breed(db, USER_A, a5, a6, "req-00000003");
    expect(capped.outcome).toBe("daily_cap");

    // Another player's count is their own.
    expect((await breed(db, USER_B, b1, b2, "req-00000004")).outcome).toBe("bred");

    // The next UTC day resets the cap.
    const nextDay = await breed(db, USER_A, a5, a6, "req-00000005", {
      nowMs: NOW_MS + DAY_MS,
    });
    expect(nextDay.outcome).toBe("bred");
  });

  it("grants breed_creatures only to service_role", async () => {
    for (const role of ["anon", "authenticated"]) {
      const res = await db.query<{ ok: boolean }>(
        "select has_function_privilege($1, 'public.breed_creatures(uuid, uuid, uuid, text, jsonb, jsonb, timestamptz, int, int)', 'execute') as ok",
        [role],
      );
      expect(res.rows[0]?.ok).toBe(false);
    }
    const service = await db.query<{ ok: boolean }>(
      "select has_function_privilege('service_role', 'public.breed_creatures(uuid, uuid, uuid, text, jsonb, jsonb, timestamptz, int, int)', 'execute') as ok",
    );
    expect(service.rows[0]?.ok).toBe(true);
  });
});
