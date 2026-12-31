import type { PGlite } from "@electric-sql/pglite";
import { blightGuardShiftMs, DEN_DECAY_MS, denStrengthAt } from "@wildweb/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createProfile, createTestDb } from "./helpers";

// Migration 0023 (ADR-0110): age_den_guards moves guard posts back in time and
// den_guard_keys lists the dens that hold guards.

const USER = "11111111-1111-4111-8111-111111111111";
const T0 = Date.UTC(2027, 0, 1, 12);
const HOUR_MS = 3_600_000;
const at = (ms: number) => new Date(ms).toISOString();

async function addGuard(db: PGlite, domain: string, postedAt: number): Promise<void> {
  const stats = JSON.stringify({ vigor: 4, bite: 2, guard: 6, wits: 2 });
  const res = await db.query<{ id: string }>(
    "insert into public.creatures (owner_id, species_id, stats, is_starter) values ($1, 'bognewt', $2::jsonb, false) returning id",
    [USER, stats],
  );
  await db.query(
    "insert into public.dens (domain, biome, owner_tribe, strength, updated_at) values ($1, 'jungle', 'mossborn', 0, $2::timestamptz) on conflict do nothing",
    [domain, at(T0)],
  );
  await db.query(
    "insert into public.den_guards (den_domain, creature_id, player_id, posted_at) values ($1, $2, $3, $4::timestamptz)",
    [domain, res.rows[0]?.id, USER, at(postedAt)],
  );
}

describe("0023 Blight guard decay", () => {
  let db: PGlite;

  beforeEach(async () => {
    db = await createTestDb();
    await createProfile(db, USER);
    await db.query("update public.profiles set tribe_id = 'mossborn' where id = $1", [USER]);
  });

  afterEach(async () => {
    await db.close();
  });

  it("lists each guarded den once", async () => {
    await addGuard(db, "a.com", T0);
    await addGuard(db, "a.com", T0);
    await addGuard(db, "b.com", T0);
    const res = await db.query<{ keys: string[] }>("select public.den_guard_keys() as keys");
    expect(res.rows[0]?.keys).toEqual(["a.com", "b.com"]);
  });

  it("ages only the named dens by the shift and matches the shared maths", async () => {
    await addGuard(db, "a.com", T0);
    await addGuard(db, "b.com", T0);
    const shiftS = Math.round(blightGuardShiftMs(HOUR_MS) / 1000);
    const aged = await db.query<{ n: number }>(
      "select public.age_den_guards($1::text[], $2) as n",
      [["a.com"], shiftS],
    );
    expect(aged.rows[0]?.n).toBe(1);
    const strength = async (domain: string) =>
      Number(
        (
          await db.query<{ s: string }>(
            "select public.current_den_strength($1, $2::timestamptz) as s",
            [domain, at(T0 + 24 * HOUR_MS)],
          )
        ).rows[0]?.s,
      );
    expect(await strength("a.com")).toBeCloseTo(
      denStrengthAt(
        [{ guardStat: 6, postedAt: T0 - blightGuardShiftMs(HOUR_MS) }],
        T0 + 24 * HOUR_MS,
      ),
      6,
    );
    expect(await strength("b.com")).toBeCloseTo(
      denStrengthAt([{ guardStat: 6, postedAt: T0 }], T0 + 24 * HOUR_MS),
      6,
    );
    expect(await strength("a.com")).toBeLessThan(await strength("b.com"));
  });

  it("ignores an empty list and a non-positive shift", async () => {
    await addGuard(db, "a.com", T0);
    for (const [keys, shift] of [
      [[], 1800],
      [["a.com"], 0],
      [["a.com"], -5],
    ] as const) {
      const res = await db.query<{ n: number }>(
        "select public.age_den_guards($1::text[], $2) as n",
        [keys, shift],
      );
      expect(res.rows[0]?.n).toBe(0);
    }
    const left = await db.query<{ p: Date }>("select posted_at as p from public.den_guards");
    expect(left.rows[0]?.p.getTime()).toBe(T0);
    expect(DEN_DECAY_MS).toBeGreaterThan(0);
  });
});
