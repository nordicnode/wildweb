import type { PGlite } from "@electric-sql/pglite";
import { BOND, BOND_TIERS, bondTierOf } from "@wildweb/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createProfile, createTestDb, STATS } from "./helpers";

// Migration 0058 (ADR-0175): bond storage and growth.

const USER = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const T0 = "2027-01-01T12:10:00Z";

interface CreatureRow {
  id: string;
  bond: number;
  bond_tier: number;
  bond_day: number | null;
  bond_day_gain: number;
  nickname: string | null;
}

async function insertCreature(
  db: PGlite,
  owner: string,
  species = "bognewt",
): Promise<CreatureRow> {
  const res = await db.query<CreatureRow>(
    `insert into public.creatures (owner_id, species_id, stats, is_starter)
     values ($1, $2, $3::jsonb, false) returning *`,
    [owner, species, STATS],
  );
  return res.rows[0] as CreatureRow;
}

async function award(
  db: PGlite,
  user: string,
  awards: unknown,
  now = T0,
): Promise<{
  outcome: string;
  creatures?: Array<{ creature_id: string; bond: number; bond_tier: number; added: number }>;
}> {
  const res = await db.query<{ r: { outcome: string; creatures?: unknown } }>(
    "select public.award_bond($1, $2::jsonb, $3::timestamptz) as r",
    [user, JSON.stringify(awards), now],
  );
  return res.rows[0]?.r as never;
}

async function bondOf(db: PGlite, id: string): Promise<CreatureRow> {
  const res = await db.query<CreatureRow>("select * from public.creatures where id = $1", [id]);
  return res.rows[0] as CreatureRow;
}

describe("bond storage (migration 0058, ADR-0175)", () => {
  let db: PGlite;

  beforeEach(async () => {
    db = await createTestDb();
    await createProfile(db, USER);
    await createProfile(db, OTHER);
  });

  afterEach(async () => {
    await db.close();
  });

  it("gives a new creature bond 0 and tier 0", async () => {
    const creature = await insertCreature(db, USER);
    expect(creature.bond).toBe(0);
    expect(creature.bond_tier).toBe(0);
    expect(creature.nickname).toBeNull();
  });

  it("awards bond, records the day's gain and raises the tier", async () => {
    const creature = await insertCreature(db, USER);
    const dry = await award(db, USER, [{ creature_id: creature.id, amount: BOND.max }]);
    // The per-award ceiling is 5.
    expect(dry.creatures?.[0]?.added).toBe(5);
    expect(dry.creatures?.[0]?.bond).toBe(5);

    await award(db, USER, [{ creature_id: creature.id, amount: 5 }]);
    const row = await bondOf(db, creature.id);
    expect(row.bond).toBe(10);
    expect(row.bond_tier).toBe(1);
    expect(row.bond_day_gain).toBe(10);
  });

  it("caps one creature at 12 bond a UTC day and resets the next day", async () => {
    const creature = await insertCreature(db, USER);
    await award(db, USER, [{ creature_id: creature.id, amount: 5 }]);
    await award(db, USER, [{ creature_id: creature.id, amount: 5 }]);
    const third = await award(db, USER, [{ creature_id: creature.id, amount: 5 }]);
    expect(third.creatures?.[0]?.added).toBe(2);
    expect((await bondOf(db, creature.id)).bond).toBe(12);
    const fourth = await award(db, USER, [{ creature_id: creature.id, amount: 5 }]);
    expect(fourth.creatures ?? []).toEqual([]);
    expect((await bondOf(db, creature.id)).bond).toBe(12);

    const tomorrow = await award(
      db,
      USER,
      [{ creature_id: creature.id, amount: 2 }],
      "2027-01-02T00:30:00Z",
    );
    expect(tomorrow.creatures?.[0]?.added).toBe(2);
    expect((await bondOf(db, creature.id)).bond).toBe(14);
  });

  it("awards the partner (first creature) when asked", async () => {
    const creature = await insertCreature(db, USER);
    const res = await award(db, USER, [{ partner: true, amount: 2 }]);
    expect(res.creatures?.[0]?.creature_id).toBe(creature.id);
    expect((await bondOf(db, creature.id)).bond).toBe(2);
  });

  it("never touches another player's creature", async () => {
    const mine = await insertCreature(db, USER);
    const theirs = await insertCreature(db, OTHER);
    const res = await award(db, USER, [{ creature_id: theirs.id, amount: 4 }]);
    expect(res.creatures ?? []).toEqual([]);
    expect((await bondOf(db, theirs.id)).bond).toBe(0);
    expect((await bondOf(db, mine.id)).bond).toBe(0);
  });

  it("never decays below the last tier reached", async () => {
    const creature = await insertCreature(db, USER);
    await award(db, USER, [{ creature_id: creature.id, amount: 5 }]);
    await award(db, USER, [{ creature_id: creature.id, amount: 5 }]);
    // Known: tier 1 at bond 10. Bring it to tier 2 (30) by hand, then decay.
    await db.query("update public.creatures set bond = 30 where id = $1", [creature.id]);
    expect((await bondOf(db, creature.id)).bond_tier).toBe(2);
    await db.query("update public.creatures set bond = 0 where id = $1", [creature.id]);
    const clamped = await bondOf(db, creature.id);
    expect(clamped.bond).toBe(30);
    expect(clamped.bond_tier).toBe(2);
  });

  it("does not allow a decrease below the floor of the highest tier", async () => {
    const creature = await insertCreature(db, USER);
    await db.query("update public.creatures set bond = 62 where id = $1", [creature.id]);
    await db.query("update public.creatures set bond = 55 where id = $1", [creature.id]);
    const row = await bondOf(db, creature.id);
    expect(row.bond).toBe(60);
    expect(row.bond_tier).toBe(3);
  });

  it("invests bond up to 100 and stops there", async () => {
    const creature = await insertCreature(db, USER);
    await db.query("update public.creatures set bond = 98 where id = $1", [creature.id]);
    const res = await award(db, USER, [{ creature_id: creature.id, amount: 5 }]);
    expect(res.creatures?.[0]?.bond).toBe(100);
    expect(res.creatures?.[0]?.added).toBe(2);
  });

  it("rejects a malformed or oversized award list", async () => {
    const creature = await insertCreature(db, USER);
    const tooMany = Array.from({ length: 13 }, () => ({ creature_id: creature.id, amount: 1 }));
    expect((await award(db, USER, tooMany)).outcome).toBe("invalid");
    expect((await award(db, USER, "nope")).outcome).toBe("invalid");
  });

  it("keeps the SQL tier thresholds identical to the shared BOND_TIERS", async () => {
    for (let bond = 0; bond <= 100; bond++) {
      const res = await db.query<{ t: number }>("select public.bond_tier_of($1) as t", [bond]);
      expect(res.rows[0]?.t).toBe(bondTierOf(bond));
    }
    for (const tier of BOND_TIERS) {
      const res = await db.query<{ f: number }>(
        "select public.bond_tier_floor($1::smallint) as f",
        [tier.tier],
      );
      expect(res.rows[0]?.f).toBe(tier.min);
    }
  });
});

describe("nickname (migration 0058, ADR-0175)", () => {
  let db: PGlite;

  beforeEach(async () => {
    db = await createTestDb();
    await createProfile(db, USER);
  });

  afterEach(async () => {
    await db.close();
  });

  async function nickname(
    id: string,
    name: string | null,
  ): Promise<{ outcome: string; creature?: CreatureRow }> {
    const res = await db.query<{ r: { outcome: string; creature?: CreatureRow } }>(
      "select public.set_creature_nickname($1, $2, $3) as r",
      [USER, id, name],
    );
    return res.rows[0]?.r as { outcome: string };
  }

  it("refuses before Trusted (bond 30), then saves and clears it", async () => {
    const creature = await insertCreature(db, USER);
    expect((await nickname(creature.id, "Pip")).outcome).toBe("bond_low");

    await db.query("update public.creatures set bond = 30 where id = $1", [creature.id]);
    const saved = await nickname(creature.id, "  Pip  ");
    expect(saved.outcome).toBe("updated");
    expect(saved.creature?.nickname).toBe("Pip");

    const cleared = await nickname(creature.id, "   ");
    expect(cleared.outcome).toBe("updated");
    expect(cleared.creature?.nickname).toBeNull();
  });

  it("refuses a name over 16 characters and an unknown creature", async () => {
    const creature = await insertCreature(db, USER);
    await db.query("update public.creatures set bond = 40 where id = $1", [creature.id]);
    expect((await nickname(creature.id, "abcdefghijklmnopq")).outcome).toBe("invalid_nickname");
    expect((await nickname("99999999-9999-4999-8999-999999999999", "Pip")).outcome).toBe(
      "creature_not_found",
    );
  });
});
