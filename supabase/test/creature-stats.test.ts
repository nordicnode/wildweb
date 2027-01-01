import { readFileSync } from "node:fs";
import type { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createProfile, createTestDb, STATS } from "./helpers";

// Migration 0014 (ADR-0040): genes, temperament, XP and training points.

const USER = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const T0 = "2027-01-01T12:10:00Z";
const SLOT = "2027-01-01T12:00:00Z";

const temperamentIds = (
  JSON.parse(readFileSync(new URL("../../data/temperaments.json", import.meta.url), "utf8")) as {
    temperaments: Array<{ id: string }>;
  }
).temperaments.map((t) => t.id);

interface CreatureRow {
  id: string;
  genes: string;
  temperament: string;
  xp: number;
  tp: Record<string, number>;
  tp_unspent: number;
}

async function insertCreature(db: PGlite, owner: string, starter = false): Promise<CreatureRow> {
  if (starter) {
    const res = await db.query<{ result: { creature: CreatureRow } }>(
      "select public.hatch_starter($1, 'bognewt', $2::jsonb, 0) as result",
      [owner, STATS],
    );
    return res.rows[0]?.result.creature as CreatureRow;
  }
  const res = await db.query<CreatureRow>(
    `insert into public.creatures (owner_id, species_id, stats, is_starter)
     values ($1, 'glowmoth', $2::jsonb, false) returning *`,
    [owner, STATS],
  );
  return res.rows[0] as CreatureRow;
}

async function award(db: PGlite, user: string, awards: unknown): Promise<{ outcome: string }> {
  const res = await db.query<{ r: { outcome: string } }>(
    "select public.award_progress($1, $2::jsonb) as r",
    [user, JSON.stringify(awards)],
  );
  return res.rows[0]?.r as { outcome: string };
}

async function train(
  db: PGlite,
  user: string,
  id: string,
  stat: string,
  points: number,
): Promise<{ outcome: string; creature?: CreatureRow }> {
  const res = await db.query<{ r: { outcome: string; creature?: CreatureRow } }>(
    "select public.train_creature($1, $2, $3, $4) as r",
    [user, id, stat, points],
  );
  return res.rows[0]?.r as { outcome: string; creature?: CreatureRow };
}

async function row(db: PGlite, id: string): Promise<CreatureRow> {
  const res = await db.query<CreatureRow>("select * from public.creatures where id = $1", [id]);
  return res.rows[0] as CreatureRow;
}

describe("creature stats (0014)", () => {
  let db: PGlite;

  beforeEach(async () => {
    db = await createTestDb();
    await createProfile(db, USER);
    await createProfile(db, OTHER);
  });

  afterEach(async () => {
    await db.close();
  });

  it("keeps the SQL temperament list in the same order as data/temperaments.json", async () => {
    const res = await db.query<{ t: string[] }>("select public.creature_temperaments() as t");
    expect(res.rows[0]?.t).toEqual(temperamentIds);
  });

  it("fills deterministic genes and temperament from the id on any insert", async () => {
    const starter = await insertCreature(db, USER, true);
    const other = await insertCreature(db, OTHER);
    for (const c of [starter, other]) {
      expect(c.genes).toMatch(/^[0-9a-f]{7}$/);
      expect(temperamentIds).toContain(c.temperament);
      expect(c.xp).toBe(0);
      expect(c.tp).toEqual({});
      expect(c.tp_unspent).toBe(0);
      const again = await db.query<{ g: string; t: string }>(
        "select public.creature_hash_genes($1) as g, public.creature_hash_temperament($1) as t",
        [c.id],
      );
      expect(again.rows[0]).toEqual({ g: c.genes, t: c.temperament });
    }
  });

  it("spreads hashed temperaments over all 13", async () => {
    const res = await db.query<{ t: string; n: number }>(
      `select public.creature_hash_temperament(gen_random_uuid()) as t, 1 as n
         from generate_series(1, 1300)`,
    );
    const seen = new Set(res.rows.map((r) => r.t));
    expect(seen.size).toBe(13);
  });

  it("rejects bad genes, temperaments, XP and training budgets", async () => {
    const c = await insertCreature(db, USER);
    const bad = [
      "update public.creatures set genes = 'zzzzzzz' where id = $1",
      "update public.creatures set genes = 'abc' where id = $1",
      "update public.creatures set temperament = 'grumpy' where id = $1",
      "update public.creatures set xp = 59207 where id = $1",
      "update public.creatures set xp = -1 where id = $1",
      `update public.creatures set tp = '{"bite": 41}' where id = $1`,
      `update public.creatures set tp = '{"luck": 1}' where id = $1`,
      `update public.creatures set tp = '{"bite": 1.5}' where id = $1`,
      `update public.creatures set tp = '{"bite": 40, "guard": 40, "ward": 40}', tp_unspent = 1 where id = $1`,
      "update public.creatures set tp_unspent = -1 where id = $1",
    ];
    for (const sql of bad) {
      await expect(db.query(sql, [c.id]), sql).rejects.toThrow(/check|violates/i);
    }
  });

  it("awards XP and TP to a named creature or the partner, with every clamp", async () => {
    const starter = await insertCreature(db, USER, true);
    const other = await insertCreature(db, OTHER);
    expect(
      (
        await award(db, USER, [
          { partner: true, xp: 10, tp: 0 },
          { creature_id: other.id, xp: 9999, tp: 9 },
          { creature_id: "not-a-uuid", xp: 5 },
          { creature_id: "33333333-3333-4333-8333-333333333333", xp: 5 },
        ])
      ).outcome,
    ).toBe("ok");
    expect((await row(db, starter.id)).xp).toBe(10);
    // 200 XP: 3 award TP plus 2 per level gained (ADR-0141).
    expect(await row(db, other.id)).toMatchObject({ xp: 200, tp_unspent: 13 });
    await db.query("update public.creatures set xp = 59200 where id = $1", [other.id]);
    await award(db, OTHER, [{ creature_id: other.id, xp: 50, tp: 1 }]);
    expect((await row(db, other.id)).xp).toBe(59206);
    await db.query(
      `update public.creatures set tp = '{"bite": 40, "guard": 40, "ward": 38}', tp_unspent = 1 where id = $1`,
      [other.id],
    );
    await award(db, OTHER, [{ creature_id: other.id, xp: 0, tp: 3 }]);
    expect((await row(db, other.id)).tp_unspent).toBe(2);
    expect((await award(db, USER, new Array(13).fill({ partner: true, xp: 1 }))).outcome).toBe(
      "invalid",
    );
  });

  it("trains a stat from unspent points within the 40/120 caps, owner only", async () => {
    const c = await insertCreature(db, USER);
    expect((await train(db, USER, c.id, "bite", 1)).outcome).toBe("no_points");
    await db.query("update public.creatures set tp_unspent = 50 where id = $1", [c.id]);
    const ok = await train(db, USER, c.id, "bite", 30);
    expect(ok.outcome).toBe("trained");
    expect(ok.creature).toMatchObject({ tp: { bite: 30 }, tp_unspent: 20 });
    expect((await train(db, USER, c.id, "bite", 11)).outcome).toBe("stat_cap");
    expect((await train(db, USER, c.id, "luck", 1)).outcome).toBe("invalid_stat");
    expect((await train(db, USER, c.id, "bite", 0)).outcome).toBe("invalid_points");
    expect((await train(db, OTHER, c.id, "bite", 1)).outcome).toBe("creature_not_found");
    expect((await train(db, USER, c.id, "wits", 10)).outcome).toBe("trained");
    expect(await row(db, c.id)).toMatchObject({ tp: { bite: 30, wits: 10 }, tp_unspent: 10 });
  });

  it("stores the Worker's wild training on a catch, and still accepts older callers", async () => {
    await db.query("update public.profiles set energy_updated_at = $2 where id = $1", [USER, T0]);
    const res = await db.query<{ r: { outcome: string; creature: CreatureRow } }>(
      `select public.attempt_catch($1, 'wilds:caverns:1234', $2::timestamptz, 'glowmoth', 'rare', true,
         $3::jsonb, 1, $4::timestamptz, 30, 200, null, $5::jsonb) as r`,
      [USER, SLOT, STATS, T0, JSON.stringify({ genes: "f0f0f0f", temperament: "bold", xp: 300 })],
    );
    expect(res.rows[0]?.r.creature).toMatchObject({
      genes: "f0f0f0f",
      temperament: "bold",
      xp: 300,
    });
    const legacy = await db.query<{ r: { creature: CreatureRow } }>(
      `select public.attempt_catch($1, 'wilds:reef:5678', $2::timestamptz, 'glowmoth', 'common', true,
         $3::jsonb, 1, $4::timestamptz, 30, 200) as r`,
      [USER, SLOT, STATS, T0],
    );
    expect(legacy.rows[0]?.r.creature.genes).toMatch(/^[0-9a-f]{7}$/);
    expect(legacy.rows[0]?.r.creature.xp).toBe(0);
  });

  it("keeps the new RPCs service-role only", async () => {
    for (const fn of [
      "public.award_progress(uuid, jsonb)",
      "public.train_creature(uuid, uuid, text, int)",
    ]) {
      for (const role of ["anon", "authenticated"]) {
        const res = await db.query<{ ok: boolean }>(
          "select has_function_privilege($1, $2, 'execute') as ok",
          [role, fn],
        );
        expect(res.rows[0]?.ok, `${role} ${fn}`).toBe(false);
      }
    }
  });
});
