import type { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createProfile, createTestDb, STATS } from "./helpers";

// Migration 0044 (ADR-0141): training points from level-ups (2 per level) and
// weekly quest rewards (stored on the claim).

const USER = "11111111-1111-4111-8111-111111111111";
const DAY = 20822;
const T0 = "2027-01-04T12:10:00Z";

interface CreatureRow {
  id: string;
  xp: number;
  tp: Record<string, number>;
  tp_unspent: number;
}

async function award(
  db: PGlite,
  user: string,
  awards: unknown,
): Promise<{ outcome: string; creatures?: Array<{ creature_id: string; tp_unspent: number }> }> {
  const res = await db.query<{ r: { outcome: string } }>(
    "select public.award_progress($1, $2::jsonb) as r",
    [user, JSON.stringify(awards)],
  );
  return res.rows[0]?.r as { outcome: string };
}

async function insertCreature(db: PGlite, owner: string, starter = true): Promise<CreatureRow> {
  const res = await db.query<CreatureRow>(
    `insert into public.creatures (owner_id, species_id, stats, is_starter)
     values ($1, 'bognewt', $2::jsonb, $3) returning *`,
    [owner, STATS, starter],
  );
  return res.rows[0] as CreatureRow;
}

async function row(db: PGlite, id: string): Promise<CreatureRow> {
  const res = await db.query<CreatureRow>("select * from public.creatures where id = $1", [id]);
  return res.rows[0] as CreatureRow;
}

async function levelFor(db: PGlite, xp: number): Promise<number> {
  const res = await db.query<{ l: number }>("select public.creature_level_for_xp($1) as l", [xp]);
  return res.rows[0]?.l as number;
}

describe("training points (0044)", () => {
  let db: PGlite;

  beforeEach(async () => {
    db = await createTestDb();
    await createProfile(db, USER);
  });

  afterEach(async () => {
    await db.close();
  });

  it("pays 2 TP for every level a creature gains, on top of the award's TP", async () => {
    const c = await insertCreature(db, USER);
    // 23 XP is level 3 on the shared curve (6 then 17 to advance).
    expect(await levelFor(db, 23)).toBe(3);
    expect((await award(db, USER, [{ creature_id: c.id, xp: 23, tp: 1 }])).outcome).toBe("ok");
    const after = await row(db, c.id);
    expect(after.xp).toBe(23);
    // 2 levels gained: 1 award TP + 2 x 2 level TP.
    expect(after.tp_unspent).toBe(5);
    // Staying inside the same level pays only the award's own TP.
    await award(db, USER, [{ creature_id: c.id, xp: 5, tp: 0 }]);
    expect((await row(db, c.id)).tp_unspent).toBe(5);
    // One more level: +2.
    const nextLevelAt = [6, 17, 31].slice(0, 3).reduce((a, b) => a + b, 0);
    expect(nextLevelAt).toBe(54);
    await award(db, USER, [{ creature_id: c.id, xp: 54 - 28, tp: 0 }]);
    expect((await row(db, c.id)).tp_unspent).toBe(7);
  });

  it("caps level TP at the 120-point budget and pays nothing for a level-50 creature", async () => {
    const c = await insertCreature(db, USER);
    await db.query(
      `update public.creatures set tp = '{"bite": 40, "guard": 40, "ward": 35}', tp_unspent = 5
        where id = $1`,
      [c.id],
    );
    await award(db, USER, [{ creature_id: c.id, xp: 23, tp: 1 }]);
    expect((await row(db, c.id)).tp_unspent).toBe(5);

    const top = await insertCreature(db, USER, false);
    await db.query("update public.creatures set xp = 59200 where id = $1", [top.id]);
    await award(db, USER, [{ creature_id: top.id, xp: 50, tp: 1 }]);
    // 59200 -> 59206 is level 49 -> 50: 1 award TP + 2 level TP.
    expect(await row(db, top.id)).toMatchObject({ xp: 59206, tp_unspent: 3 });
  });

  it("stores and returns the TP a quest pays, and keeps older callers working", async () => {
    const res = await db.query<{ r: { outcome: string; reward: Record<string, unknown> } }>(
      `select public.quest_claim($1, 'weekly', 2975, 0, 'w-catch-many', 80, 4, 130, 'bognewt',
         $2, $3::timestamptz, 3, 7, 100, 'bognewt', 12, 2) as r`,
      [USER, DAY, T0],
    );
    const claimed = res.rows[0]?.r;
    expect(claimed?.outcome).toBe("claimed");
    expect(claimed?.reward).toMatchObject({ shells: 80, energy: 4, xp: 130, tp: 2 });
    const stored = await db.query<{ reward: Record<string, unknown> }>(
      "select reward from public.quest_claims where player_id = $1 and period_kind = 'weekly'",
      [USER],
    );
    expect(stored.rows[0]?.reward).toMatchObject({ tp: 2 });
    // The same claim again answers the stored reward.
    const again = await db.query<{ r: { outcome: string; reward: Record<string, unknown> } }>(
      `select public.quest_claim($1, 'weekly', 2975, 0, 'w-catch-many', 80, 4, 130, 'bognewt',
         $2, $3::timestamptz, 3, 7, 100, 'bognewt', 12, 2) as r`,
      [USER, DAY, T0],
    );
    expect(again.rows[0]?.r.outcome).toBe("already_claimed");
    expect(again.rows[0]?.r.reward).toMatchObject({ tp: 2 });
    // An older Worker call (no p_tp) stores 0.
    const legacy = await db.query<{ r: { outcome: string; reward: Record<string, unknown> } }>(
      `select public.quest_claim($1, 'daily', $2, 0, 'catch-any', 15, 1, 40, null, $2,
         $3::timestamptz, 3, 7, 100, null, 12) as r`,
      [USER, DAY, T0],
    );
    expect(legacy.rows[0]?.r.outcome).toBe("claimed");
    expect(legacy.rows[0]?.r.reward).toMatchObject({ tp: 0 });
    // Out-of-range TP is refused.
    const bad = await db.query<{ r: { outcome: string } }>(
      `select public.quest_claim($1, 'daily', $2, 1, 'catch-any', 15, 1, 40, null, $2,
         $3::timestamptz, 3, 7, 100, null, 12, 9) as r`,
      [USER, DAY, T0],
    );
    expect(bad.rows[0]?.r.outcome).toBe("invalid");
  });

  it("keeps both RPCs service-role only", async () => {
    for (const fn of [
      "public.award_progress(uuid, jsonb)",
      "public.quest_claim(uuid, text, int, int, text, int, int, int, text, int, timestamptz, int, int, int, text, int, int, text, int, text, int)",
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
