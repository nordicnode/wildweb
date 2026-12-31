import type { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { applyMigrationFile, createProfile, createTestDb, STATS } from "./helpers";

// Migration 0018 (ADR-0102): egg hatching — hatch_at, genome, training,
// hatched_at and hatch_egg.

const USER_A = "11111111-1111-4111-8111-111111111111";
const USER_B = "22222222-2222-4222-8222-222222222222";
const USER_C = "33333333-3333-4333-8333-333333333333";
const FOUND = "2027-01-03T12:00:00.000Z";
const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
const foundMs = Date.parse(FOUND);
const at = (ms: number) => new Date(ms).toISOString();
const ROSTER = 200;

type Json = Record<string, unknown>;

async function call(db: PGlite, sql: string, params: unknown[]): Promise<Json> {
  const res = await db.query<{ r: Json }>(`select ${sql} as r`, params);
  return res.rows[0]?.r as Json;
}

async function addEgg(
  db: PGlite,
  ownerId: string,
  options: {
    speciesId?: string;
    foundAt?: string;
    hatchAt?: string | null;
    genome?: unknown;
    training?: unknown;
  } = {},
): Promise<string> {
  const res = await db.query<{ id: string }>(
    `insert into public.eggs (owner_id, species_id, domain, found_at, hatch_at, genome, training)
     values ($1, $2, 'quest:d1', $3::timestamptz, $4::timestamptz, $5::jsonb, $6::jsonb)
     returning id`,
    [
      ownerId,
      options.speciesId ?? "bognewt",
      options.foundAt ?? FOUND,
      options.hatchAt ?? null,
      options.genome === undefined ? null : JSON.stringify(options.genome),
      options.training === undefined ? null : JSON.stringify(options.training),
    ],
  );
  return res.rows[0]?.id as string;
}

const hatch = (db: PGlite, user: string, eggId: string, nowMs: number, cap = ROSTER) =>
  call(db, "public.hatch_egg($1, $2, $3::timestamptz, $4)", [user, eggId, at(nowMs), cap]);

describe("0018 egg hatching", () => {
  let db: PGlite;

  beforeEach(async () => {
    db = await createTestDb();
  });

  afterEach(async () => {
    await db.close();
  });

  it("gives existing eggs hatch_at = found_at + 24 h and keeps them unhatched", async () => {
    const old = await createTestDb({ before: "0018" });
    try {
      await createProfile(old, USER_A);
      const inserted = await old.query<{ id: string }>(
        `insert into public.eggs (owner_id, species_id, domain, found_at)
         values ($1, 'bognewt', 'quest:d1', $2::timestamptz) returning id`,
        [USER_A, FOUND],
      );
      await applyMigrationFile(old, "0018_egg_hatching.sql");
      const row = await old.query<{
        hatch_at: string;
        hatched_at: string | null;
        genome: unknown;
        training: unknown;
      }>("select hatch_at, hatched_at, genome, training from public.eggs where id = $1", [
        inserted.rows[0]?.id,
      ]);
      expect(Date.parse(row.rows[0]?.hatch_at ?? "")).toBe(foundMs + DAY_MS);
      expect(row.rows[0]?.hatched_at).toBeNull();
      expect(row.rows[0]?.genome).toBeNull();
      expect(row.rows[0]?.training).toBeNull();
    } finally {
      await old.close();
    }
  });

  it("defaults new eggs to found_at + 24 h and keeps an explicit hatch_at", async () => {
    await createProfile(db, USER_A);
    const plain = await addEgg(db, USER_A);
    const explicit = await addEgg(db, USER_A, { hatchAt: at(foundMs + 48 * HOUR_MS) });
    const rows = await db.query<{ id: string; hatch_at: string | Date }>(
      "select id, hatch_at from public.eggs order by hatch_at",
    );
    expect(Date.parse(String(rows.rows.find((r) => r.id === plain)?.hatch_at))).toBe(
      foundMs + DAY_MS,
    );
    expect(Date.parse(String(rows.rows.find((r) => r.id === explicit)?.hatch_at))).toBe(
      foundMs + 48 * HOUR_MS,
    );
  });

  it("hatch_egg refuses an early egg, another player's egg, an unknown egg and a missing profile", async () => {
    await createProfile(db, USER_A);
    await createProfile(db, USER_B);

    const early = await addEgg(db, USER_A, { hatchAt: at(foundMs + HOUR_MS) });
    const tooEarly = await hatch(db, USER_A, early, foundMs);
    expect(tooEarly.outcome).toBe("not_ready");
    expect(Date.parse(String(tooEarly.hatch_at))).toBe(foundMs + HOUR_MS);
    const stillWaiting = await db.query<{ hatched_at: string | null }>(
      "select hatched_at from public.eggs where id = $1",
      [early],
    );
    expect(stillWaiting.rows[0]?.hatched_at).toBeNull();

    const theirs = await addEgg(db, USER_B, { hatchAt: at(foundMs - HOUR_MS) });
    expect((await hatch(db, USER_A, theirs, foundMs)).outcome).toBe("egg_not_found");
    const untouched = await db.query<{ hatched_at: string | null }>(
      "select hatched_at from public.eggs where id = $1",
      [theirs],
    );
    expect(untouched.rows[0]?.hatched_at).toBeNull();

    const unknown = "44444444-4444-4444-8444-444444444444";
    expect((await hatch(db, USER_A, unknown, foundMs)).outcome).toBe("egg_not_found");
    expect((await hatch(db, USER_C, theirs, foundMs)).outcome).toBe("profile_missing");
  });

  it("hatch_egg hatches a ready egg once into a level 1 creature with hashed genes", async () => {
    await createProfile(db, USER_A);
    const egg = await addEgg(db, USER_A);
    const readyAt = foundMs + DAY_MS;

    const result = await hatch(db, USER_A, egg, readyAt);
    expect(result.outcome).toBe("hatched");
    const creature = result.creature as Json;
    expect(creature.species_id).toBe("bognewt");
    expect(creature.is_starter).toBe(false);
    expect(creature.genome).toBeNull();
    expect(creature.xp).toBe(0);
    expect(creature.stats).toEqual({ vigor: 5, bite: 5, guard: 4, wits: 4 });
    expect(String(creature.genes)).toMatch(/^[0-9a-f]{7}$/);
    const hashed = await db.query<{ genes: string; temperament: string }>(
      "select public.creature_hash_genes($1::uuid) as genes, public.creature_hash_temperament($1::uuid) as temperament",
      [creature.id],
    );
    expect(creature.genes).toBe(hashed.rows[0]?.genes);
    expect(creature.temperament).toBe(hashed.rows[0]?.temperament);

    const profile = await db.query<{ energy: number }>(
      "select energy from public.profiles where id = $1",
      [USER_A],
    );
    expect(profile.rows[0]?.energy).toBe(12);

    const kept = await db.query<{ hatched_at: string | Date | null }>(
      "select hatched_at from public.eggs where id = $1",
      [egg],
    );
    expect(Date.parse(String(kept.rows[0]?.hatched_at))).toBe(readyAt);

    expect((await hatch(db, USER_A, egg, readyAt + HOUR_MS)).outcome).toBe("already_hatched");
    const creatures = await db.query("select id from public.creatures where owner_id = $1", [
      USER_A,
    ]);
    expect(creatures.rows).toHaveLength(1);
  });

  it("hatch_egg copies a bred egg's genome and training", async () => {
    await createProfile(db, USER_A);
    const genome = { v: "1", body: "bognewt", shiny: true };
    const egg = await addEgg(db, USER_A, {
      genome,
      training: { genes: "0123456", temperament: "bold" },
    });

    const result = await hatch(db, USER_A, egg, foundMs + DAY_MS);
    expect(result.outcome).toBe("hatched");
    const creature = result.creature as Json;
    expect(creature.genome).toEqual(genome);
    expect(creature.genes).toBe("0123456");
    expect(creature.temperament).toBe("bold");
    expect(creature.xp).toBe(0);
  });

  it("hatch_egg refuses when the roster is full", async () => {
    await createProfile(db, USER_A);
    await db.query(
      "insert into public.creatures (owner_id, species_id, stats, is_starter) values ($1, 'bognewt', $2, true)",
      [USER_A, STATS],
    );
    const egg = await addEgg(db, USER_A, { hatchAt: at(foundMs - HOUR_MS) });

    const full = await hatch(db, USER_A, egg, foundMs, 1);
    expect(full.outcome).toBe("roster_full");
    const waiting = await db.query<{ hatched_at: string | null }>(
      "select hatched_at from public.eggs where id = $1",
      [egg],
    );
    expect(waiting.rows[0]?.hatched_at).toBeNull();

    const ok = await hatch(db, USER_A, egg, foundMs, 2);
    expect(ok.outcome).toBe("hatched");
  });

  it("refuses malformed egg genomes and training", async () => {
    await createProfile(db, USER_A);
    await expect(addEgg(db, USER_A, { genome: { v: "1", body: "glowmoth" } })).rejects.toThrow(
      /check constraint/i,
    );
    await expect(addEgg(db, USER_A, { genome: { v: "2", body: "bognewt" } })).rejects.toThrow(
      /check constraint/i,
    );
    await expect(
      addEgg(db, USER_A, { training: { genes: "xyz", temperament: "bold" } }),
    ).rejects.toThrow(/check constraint/i);
    await expect(
      addEgg(db, USER_A, { training: { genes: "0123456", temperament: "nope" } }),
    ).rejects.toThrow(/check constraint/i);
    await expect(
      addEgg(db, USER_A, { training: { genes: "0123456", temperament: "bold", xp: "abc" } }),
    ).rejects.toThrow(/check constraint/i);
    await expect(
      addEgg(db, USER_A, { training: { genes: "0123456", temperament: "bold", xp: 99999 } }),
    ).rejects.toThrow(/check constraint/i);
    await expect(
      addEgg(db, USER_A, { training: { genes: "0123456", temperament: "bold", xp: 0 } }),
    ).resolves.toBeTypeOf("string");
  });

  it("grants hatch_egg only to service_role", async () => {
    for (const role of ["anon", "authenticated"]) {
      const fn = await db.query<{ ok: boolean }>(
        "select has_function_privilege($1, 'public.hatch_egg(uuid, uuid, timestamptz, int)', 'execute') as ok",
        [role],
      );
      expect(fn.rows[0]?.ok).toBe(false);
      const trigger = await db.query<{ ok: boolean }>(
        "select has_function_privilege($1, 'public.eggs_set_hatch_at()', 'execute') as ok",
        [role],
      );
      expect(trigger.rows[0]?.ok).toBe(false);
    }
    const service = await db.query<{ ok: boolean }>(
      "select has_function_privilege('service_role', 'public.hatch_egg(uuid, uuid, timestamptz, int)', 'execute') as ok",
    );
    expect(service.rows[0]?.ok).toBe(true);
  });
});
