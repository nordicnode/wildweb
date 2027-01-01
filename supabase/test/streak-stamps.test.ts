import type { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createProfile, createTestDb } from "./helpers";

// Streak stamp card (0122, ADR-0431): the streak bonus counts completed streak
// days on a counter (`quest_streaks.stamps`) a missed day never resets, so a
// player who misses a day every week still earns the bonus.

const USER = "11111111-1111-4111-8111-111111111111";
const DAY0 = 2000;

async function claimDay(db: PGlite, day: number, slot: number) {
  const res = await db.query<{ result: Record<string, unknown> }>(
    `select public.quest_claim($1, 'daily', $2, $3, 'catch-any', 15, 0, 40, null, $2,
       ($4::int * interval '1 day' + timestamptz '2027-01-01 12:00:00+00'), 3, 7, 100, 'bognewt', 12) as result`,
    [USER, day, slot, day - DAY0],
  );
  return res.rows[0]?.result as Record<string, unknown>;
}

async function streakRow(db: PGlite) {
  const res = await db.query<{ current: number; best: number; stamps: number; bonuses: number }>(
    "select current, best, stamps, bonuses from public.quest_streaks where player_id = $1",
    [USER],
  );
  return res.rows[0];
}

describe("quest_streaks.stamps (ADR-0431)", () => {
  let db: PGlite;

  beforeEach(async () => {
    db = await createTestDb();
    await createProfile(db, USER, "Ada");
  });

  afterEach(async () => {
    await db.close();
  });

  it("counts completed streak days across a missed day and still pays on the seventh", async () => {
    // Days 0-5 played, day 6 missed, then days 7-10 played: 10 completed days.
    let bonuses = 0;
    for (let day = DAY0; day <= DAY0 + 5; day++) {
      for (let slot = 0; slot < 3; slot++) {
        const result = await claimDay(db, day, slot);
        if (result.bonus) {
          bonuses += 1;
        }
      }
    }
    let row = await streakRow(db);
    expect(row).toMatchObject({ current: 6, best: 6, stamps: 6, bonuses: 0 });

    // Day 6 is missed. Day 7 restarts the live run but stamps carry on to 7.
    let bonusOnDay7 = false;
    for (let slot = 0; slot < 3; slot++) {
      const result = await claimDay(db, DAY0 + 7, slot);
      if (result.bonus) {
        bonusOnDay7 = true;
        const bonus = result.bonus as { days: number; shells: number };
        expect(bonus.days).toBe(7);
        expect(bonus.shells).toBe(100);
      }
    }
    expect(bonusOnDay7).toBe(true);
    expect(bonuses).toBe(0);
    row = await streakRow(db);
    expect(row).toMatchObject({ current: 1, best: 6, stamps: 7, bonuses: 1 });
  });

  it("keeps the every-day run paying on the same day as before", async () => {
    let bonuses = 0;
    for (let day = DAY0; day <= DAY0 + 6; day++) {
      for (let slot = 0; slot < 3; slot++) {
        const result = await claimDay(db, day, slot);
        if (result.bonus) {
          bonuses += 1;
        }
      }
    }
    expect(bonuses).toBe(1);
    expect(await streakRow(db)).toMatchObject({ current: 7, best: 7, stamps: 7, bonuses: 1 });
  });

  it("a repeated claim on the same day never counts a second stamp", async () => {
    for (let slot = 0; slot < 3; slot++) {
      await claimDay(db, DAY0, slot);
    }
    await claimDay(db, DAY0, 0);
    expect(await streakRow(db)).toMatchObject({ current: 1, stamps: 1 });
  });
});
