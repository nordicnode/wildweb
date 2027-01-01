import type { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createProfile, createTestDb, STATS } from "./helpers";

// Migration 0096 (ADR-0290): one trait per creature, stored once.

const USER = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";

interface CreatureRow {
  id: string;
  trait: string | null;
}

async function insertCreature(db: PGlite, owner: string): Promise<CreatureRow> {
  const res = await db.query<CreatureRow>(
    `insert into public.creatures (owner_id, species_id, stats, is_starter)
     values ($1, 'bognewt', $2::jsonb, false) returning *`,
    [owner, STATS],
  );
  return res.rows[0] as CreatureRow;
}

async function grant(
  db: PGlite,
  user: string,
  id: string,
  trait: string | null,
): Promise<{ outcome: string; creature?: CreatureRow }> {
  const res = await db.query<{ r: { outcome: string; creature?: CreatureRow } }>(
    "select public.grant_creature_trait($1, $2, $3) as r",
    [user, id, trait],
  );
  return res.rows[0]?.r as { outcome: string };
}

describe("creature trait (migration 0096, ADR-0290)", () => {
  let db: PGlite;

  beforeEach(async () => {
    db = await createTestDb();
    await createProfile(db, USER);
    await createProfile(db, OTHER);
  });

  afterEach(async () => {
    await db.close();
  });

  it("starts with no trait and grants one once", async () => {
    const creature = await insertCreature(db, USER);
    expect(creature.trait).toBeNull();
    const first = await grant(db, USER, creature.id, "warden");
    expect(first.outcome).toBe("granted");
    expect(first.creature?.trait).toBe("warden");
    const again = await grant(db, USER, creature.id, "raider");
    expect(again.outcome).toBe("unchanged");
    expect(again.creature?.trait).toBe("warden");
  });

  it("refuses a malformed id, another player's creature and an unknown one", async () => {
    const mine = await insertCreature(db, USER);
    const theirs = await insertCreature(db, OTHER);
    expect((await grant(db, USER, mine.id, "")).outcome).toBe("invalid_trait");
    expect((await grant(db, USER, mine.id, "Not A Trait")).outcome).toBe("invalid_trait");
    expect((await grant(db, USER, mine.id, null)).outcome).toBe("invalid_trait");
    expect((await grant(db, USER, theirs.id, "warden")).outcome).toBe("creature_not_found");
    expect((await grant(db, USER, "99999999-9999-4999-8999-999999999999", "warden")).outcome).toBe(
      "creature_not_found",
    );
    expect(theirs.trait).toBeNull();
  });
});
