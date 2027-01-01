import type { PGlite } from "@electric-sql/pglite";
import { evolutionBranches } from "@wildweb/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createProfile, createTestDb, STATS } from "./helpers";

// Migration 0139 (ADR-0176): evolution with branches.

const USER = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const NOW = "2027-01-01T12:10:00Z";

interface CreatureRow {
  id: string;
  stage: number;
  evolution: string | null;
  evolved_from: { stage: number; species_id: string } | null;
  evolved_at: string | null;
  loadout: string[];
  xp: number;
  bond: number;
}

async function insertCreature(
  db: PGlite,
  owner: string,
  overrides: { xp?: number; bond?: number; loadout?: string[] } = {},
): Promise<CreatureRow> {
  const res = await db.query<CreatureRow>(
    `insert into public.creatures (owner_id, species_id, stats, is_starter, xp, bond, loadout)
     values ($1, 'bognewt', $2::jsonb, false, $3, $4, $5::text[]) returning *`,
    [owner, STATS, overrides.xp ?? 0, overrides.bond ?? 0, overrides.loadout ?? []],
  );
  return res.rows[0] as CreatureRow;
}

const BRANCH = evolutionBranches("bognewt")[0]?.key ?? "weather:clear";

async function evolve(
  db: PGlite,
  user: string,
  id: string,
  options: { branch?: string; minXp?: number; minBond?: number; signature?: string } = {},
): Promise<{ outcome: string; branch?: string; creature?: CreatureRow }> {
  const res = await db.query<{ r: { outcome: string; branch?: string; creature?: CreatureRow } }>(
    "select public.evolve_creature($1, $2, $3, $4, $5, $6, $7::timestamptz) as r",
    [
      user,
      id,
      options.branch ?? BRANCH,
      options.minXp ?? 0,
      options.minBond ?? 0,
      options.signature ?? "sludge-spit",
      NOW,
    ],
  );
  return res.rows[0]?.r as { outcome: string };
}

describe("evolution (migration 0139, ADR-0176)", () => {
  let db: PGlite;

  beforeEach(async () => {
    db = await createTestDb();
    await createProfile(db, USER);
    await createProfile(db, OTHER);
  });

  afterEach(async () => {
    await db.close();
  });

  it("starts every creature on its base form", async () => {
    const creature = await insertCreature(db, USER);
    expect(creature.stage).toBe(0);
    expect(creature.evolution).toBeNull();
    expect(creature.evolved_from).toBeNull();
  });

  it("evolves once, keeps the prior form stored and appends the signature to a short loadout", async () => {
    const creature = await insertCreature(db, USER, { xp: 5000, bond: 60, loadout: ["tackle"] });
    const res = await evolve(db, USER, creature.id, { minXp: 1000, minBond: 30, signature: "zap" });
    expect(res.outcome).toBe("evolved");
    expect(res.creature?.stage).toBe(1);
    expect(res.creature?.evolution).toBe(BRANCH);
    expect(res.creature?.evolved_from).toMatchObject({ stage: 0, species_id: "bognewt" });
    expect(res.creature?.loadout).toEqual(["tackle", "zap"]);
  });

  it("is idempotent: a second evolve answers already_evolved with the same creature", async () => {
    const creature = await insertCreature(db, USER, { xp: 5000, bond: 60 });
    await evolve(db, USER, creature.id);
    const again = await evolve(db, USER, creature.id);
    expect(again.outcome).toBe("already_evolved");
    expect(again.branch).toBe(BRANCH);
    expect(again.creature?.stage).toBe(1);
    const other = await evolve(db, USER, creature.id, { branch: "phase:night" });
    expect(other.outcome).toBe("already_evolved");
    expect(other.branch).toBe(BRANCH);
  });

  it("refuses a creature that has not reached the level or the bond", async () => {
    const low = await insertCreature(db, USER, { xp: 100, bond: 60 });
    expect((await evolve(db, USER, low.id, { minXp: 5000 })).outcome).toBe("too_early");
    const cold = await insertCreature(db, USER, { xp: 5000, bond: 10 });
    expect((await evolve(db, USER, cold.id, { minBond: 60 })).outcome).toBe("bond_low");
  });

  it("player_recent_den_biomes reads catch, guard and challenge records in the window", async () => {
    const creature = await insertCreature(db, USER);
    // Catch attempt in the reef an hour ago (rows name wilds:<biome>:<bucket>).
    await db.query(
      `insert into public.encounter_attempts (player_id, den_key, slot_start, species_id, rarity, caught, attempted_at)
       values ($1, 'wilds:reef:abcd', '2027-01-01T11:00:00Z', 'bognewt', 'common', true, '2027-01-01T11:10:00Z')`,
      [USER],
    );
    // Guard post at a jungle den two hours ago (biome from the den row).
    await db.query("insert into public.dens (domain, biome) values ('jungle.example', 'jungle')");
    await db.query(
      `insert into public.den_guards (den_domain, creature_id, player_id, posted_at)
       values ('jungle.example', $1, $2, '2027-01-01T10:10:00Z')`,
      [creature.id, USER],
    );
    // Challenge at a caverns den three hours ago.
    await db.query("insert into public.dens (domain, biome) values ('caverns.example', 'caverns')");
    await db.query(
      `insert into public.battles (attacker_id, attacker_tribe, defender_tribe, den_domain, winner, flipped, request_id, seed, input, created_at)
       values ($1, 'emberclaw', 'mossborn', 'caverns.example', 'attacker', true, 'req-evo-0001', 'seed', '{}'::jsonb, '2027-01-01T09:10:00Z')`,
      [USER],
    );
    // Stale catch (25 h ago) and another player's recent catch do not count.
    await db.query(
      `insert into public.encounter_attempts (player_id, den_key, slot_start, species_id, rarity, caught, attempted_at)
       values ($1, 'wilds:swamp:abcd', '2026-12-31T11:00:00Z', 'bognewt', 'common', true, '2026-12-31T11:10:00Z')`,
      [USER],
    );
    await db.query(
      `insert into public.encounter_attempts (player_id, den_key, slot_start, species_id, rarity, caught, attempted_at)
       values ($1, 'wilds:highlands:abcd', '2027-01-01T11:00:00Z', 'bognewt', 'common', true, '2027-01-01T11:10:00Z')`,
      [OTHER],
    );

    const res = await db.query<{ r: string[] }>(
      "select public.player_recent_den_biomes($1, $2::timestamptz) as r",
      [USER, "2026-12-31T12:10:00Z"], // NOW minus the 24 h window
    );
    expect([...(res.rows[0]?.r ?? [])].sort()).toEqual(["caverns", "jungle", "reef"]);

    const empty = await db.query<{ r: string[] }>(
      "select public.player_recent_den_biomes($1, $2::timestamptz) as r",
      [OTHER, "2027-01-02T12:10:00Z"],
    );
    expect(empty.rows[0]?.r).toEqual([]);
  });

  it("refuses another player's creature and a malformed branch", async () => {
    const theirs = await insertCreature(db, OTHER, { xp: 5000, bond: 60 });
    expect((await evolve(db, USER, theirs.id)).outcome).toBe("creature_not_found");
    const mine = await insertCreature(db, USER, { xp: 5000, bond: 60 });
    expect((await evolve(db, USER, mine.id, { branch: "nope" })).outcome).toBe("invalid_branch");
    expect((await evolve(db, USER, mine.id, { branch: "weather:Not Valid" })).outcome).toBe(
      "invalid_branch",
    );
  });
});
