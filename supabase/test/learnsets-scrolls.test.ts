import type { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { applyMigrationFile, createProfile, createTestDb, STATS } from "./helpers";

// Migration 0044 (ADR-0195): learnsets, scrolls and part techniques storage.

const USER = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";

async function insertCreature(db: PGlite, owner: string): Promise<string> {
  const res = await db.query<{ id: string }>(
    "insert into public.creatures (owner_id, species_id, stats) values ($1, 'bognewt', $2::jsonb) returning id",
    [owner, STATS],
  );
  return res.rows[0]?.id as string;
}

type TeachResult = {
  outcome: string;
  creature?: { id: string; known_techniques: string[] };
};

async function grantScroll(
  db: PGlite,
  user: string,
  scrollId: string | null,
): Promise<{ outcome: string; scrolls?: string[] }> {
  const res = await db.query<{ r: { outcome: string; scrolls?: string[] } }>(
    "select public.grant_scroll($1, $2) as r",
    [user, scrollId],
  );
  return res.rows[0]?.r as { outcome: string; scrolls?: string[] };
}

async function teach(
  db: PGlite,
  user: string,
  id: string,
  scrollId: string | null,
  technique: string | null,
): Promise<TeachResult> {
  const res = await db.query<{ r: TeachResult }>(
    "select public.teach_creature_scroll($1, $2, $3, $4) as r",
    [user, id, scrollId, technique],
  );
  return res.rows[0]?.r as TeachResult;
}

describe("migration 0068 (ADR-0195)", () => {
  let db: PGlite;

  beforeEach(async () => {
    db = await createTestDb();
  });

  afterEach(async () => {
    await db.close();
  });

  it("defaults known techniques and scrolls to empty arrays", async () => {
    await createProfile(db, USER);
    const creatureId = await insertCreature(db, USER);
    const creature = await db.query<{ known_techniques: string[] }>(
      "select known_techniques from public.creatures where id = $1",
      [creatureId],
    );
    expect(creature.rows[0]?.known_techniques).toEqual([]);
    const profile = await db.query<{ scrolls: string[] }>(
      "select scrolls from public.profiles where id = $1",
      [USER],
    );
    expect(profile.rows[0]?.scrolls).toEqual([]);
  });

  it("rejects malformed technique and scroll lists at the table", async () => {
    await createProfile(db, USER);
    const creatureId = await insertCreature(db, USER);
    await expect(
      db.query("update public.creatures set known_techniques = $2::text[] where id = $1", [
        creatureId,
        ["zap", "zap"],
      ]),
    ).rejects.toThrow(/creatures_known_techniques_shape/);
    await expect(
      db.query("update public.creatures set known_techniques = $2::text[] where id = $1", [
        creatureId,
        ["Zap"],
      ]),
    ).rejects.toThrow(/creatures_known_techniques_shape/);
    await expect(
      db.query("update public.profiles set scrolls = $2::text[] where id = $1", [
        USER,
        ["scroll-bog-surge", "scroll-bog-surge"],
      ]),
    ).rejects.toThrow(/profiles_scrolls_shape/);
    await db.query("update public.creatures set known_techniques = $2::text[] where id = $1", [
      creatureId,
      ["bog-surge", "tackle"],
    ]);
  });

  it("grants reusable scrolls idempotently and rejects bad ids", async () => {
    await createProfile(db, USER);
    expect(await grantScroll(db, USER, null)).toEqual({ outcome: "invalid_scroll" });
    expect(await grantScroll(db, USER, "Scroll-Bog")).toEqual({ outcome: "invalid_scroll" });
    expect(await grantScroll(db, USER, "scroll-bog-surge")).toEqual({
      outcome: "granted",
      scrolls: ["scroll-bog-surge"],
    });
    expect(await grantScroll(db, USER, "scroll-bog-surge")).toEqual({
      outcome: "granted",
      scrolls: ["scroll-bog-surge"],
    });
    expect(await grantScroll(db, USER, "scroll-zap")).toEqual({
      outcome: "granted",
      scrolls: ["scroll-bog-surge", "scroll-zap"],
    });
    expect(await grantScroll(db, OTHER, "scroll-zap")).toEqual({ outcome: "profile_missing" });
  });

  it("teaches an owned scroll once, keeps the scroll, and refuses unowned or foreign rows", async () => {
    await createProfile(db, USER);
    await createProfile(db, OTHER);
    const creatureId = await insertCreature(db, USER);
    const foreignId = await insertCreature(db, OTHER);
    await grantScroll(db, USER, "scroll-bog-surge");

    expect(await teach(db, USER, creatureId, "scroll-bog-surge", "bog-surge")).toMatchObject({
      outcome: "taught",
      creature: { id: creatureId, known_techniques: ["bog-surge"] },
    });
    expect(await teach(db, USER, creatureId, "scroll-bog-surge", "bog-surge")).toMatchObject({
      outcome: "already_known",
      creature: { known_techniques: ["bog-surge"] },
    });
    // The scroll is reusable and never consumed.
    const shelf = await db.query<{ scrolls: string[] }>(
      "select scrolls from public.profiles where id = $1",
      [USER],
    );
    expect(shelf.rows[0]?.scrolls).toEqual(["scroll-bog-surge"]);

    expect(await teach(db, USER, creatureId, "scroll-zap", "zap")).toEqual({
      outcome: "missing_scroll",
    });
    expect(await teach(db, USER, foreignId, "scroll-bog-surge", "bog-surge")).toEqual({
      outcome: "creature_not_found",
    });
    expect(await teach(db, USER, creatureId, "scroll-bog-surge", "Bad Move")).toEqual({
      outcome: "invalid_technique",
    });
    expect(await teach(db, OTHER, creatureId, "scroll-bog-surge", "bog-surge")).toEqual({
      outcome: "missing_scroll",
    });
  });

  it("upgrades an existing database without touching existing rows", async () => {
    await db.close();
    db = await createTestDb({ before: "0044" });
    await createProfile(db, USER);
    const creatureId = await insertCreature(db, USER);
    await applyMigrationFile(db, "0068_learnsets_scrolls.sql");
    const creature = await db.query<{ known_techniques: string[] }>(
      "select known_techniques from public.creatures where id = $1",
      [creatureId],
    );
    expect(creature.rows[0]?.known_techniques).toEqual([]);
    const profile = await db.query<{ scrolls: string[] }>(
      "select scrolls from public.profiles where id = $1",
      [USER],
    );
    expect(profile.rows[0]?.scrolls).toEqual([]);
  });
});
