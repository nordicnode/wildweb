import type { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { applyMigrationFile, createProfile, createTestDb, STATS } from "./helpers";

// Migration 0024 (ADR-0113): battles.version and creature loadouts.

const USER = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";

async function insertCreature(db: PGlite, owner: string): Promise<string> {
  const res = await db.query<{ id: string }>(
    "insert into public.creatures (owner_id, species_id, stats) values ($1, 'bognewt', $2::jsonb) returning id",
    [owner, STATS],
  );
  return res.rows[0]?.id as string;
}

async function insertBattle(db: PGlite, attacker: string): Promise<string> {
  const res = await db.query<{ id: string }>(
    `insert into public.battles (
       attacker_id, attacker_tribe, defender_tribe, den_domain, winner,
       request_id, seed, input
     ) values ($1, 'mossborn', 'emberclaw', 'github.com', 'defender',
       'request-0001', 'seed-0001', '{"v":1,"denBiome":"swamp","attackers":[],"defenders":[]}'::jsonb)
     returning id`,
    [attacker],
  );
  return res.rows[0]?.id as string;
}

async function setLoadout(
  db: PGlite,
  user: string,
  id: string,
  loadout: string[] | null,
): Promise<{ outcome: string; creature?: { id: string; loadout: string[] } }> {
  const res = await db.query<{
    r: { outcome: string; creature?: { id: string; loadout: string[] } };
  }>("select public.set_creature_loadout($1, $2, $3::text[]) as r", [user, id, loadout]);
  return res.rows[0]?.r as { outcome: string; creature?: { id: string; loadout: string[] } };
}

describe("migration 0024 (ADR-0113)", () => {
  let db: PGlite;

  beforeEach(async () => {
    db = await createTestDb();
  });

  afterEach(async () => {
    await db.close();
  });

  it("adds battles.version defaulting to 1 and creature loadouts defaulting to empty", async () => {
    await createProfile(db, USER);
    const creatureId = await insertCreature(db, USER);
    const battleId = await insertBattle(db, USER);
    const battle = await db.query<{ version: number }>(
      "select version from public.battles where id = $1",
      [battleId],
    );
    expect(battle.rows[0]?.version).toBe(1);
    const creature = await db.query<{ loadout: string[] }>(
      "select loadout from public.creatures where id = $1",
      [creatureId],
    );
    expect(creature.rows[0]?.loadout).toEqual([]);
  });

  it("rejects unknown battle versions and malformed loadouts at the table", async () => {
    await createProfile(db, USER);
    const creatureId = await insertCreature(db, USER);
    const battleId = await insertBattle(db, USER);
    await expect(
      db.query("update public.battles set version = 3 where id = $1", [battleId]),
    ).rejects.toThrow(/battles_version_known/);
    await expect(
      db.query("update public.battles set version = 2 where id = $1", [battleId]),
    ).resolves.toBeDefined();

    await expect(
      db.query("update public.creatures set loadout = $2::text[] where id = $1", [
        creatureId,
        ["zap", "zap"],
      ]),
    ).rejects.toThrow(/creatures_loadout_shape/);
    await expect(
      db.query("update public.creatures set loadout = $2::text[] where id = $1", [
        creatureId,
        ["zap", "ping", "mudslap", "sludge-spit", "bog-surge"],
      ]),
    ).rejects.toThrow(/creatures_loadout_shape/);
    await expect(
      db.query("update public.creatures set loadout = $2::text[] where id = $1", [
        creatureId,
        ["Zap"],
      ]),
    ).rejects.toThrow(/creatures_loadout_shape/);
    await expect(
      db.query("update public.creatures set loadout = $2::text[] where id = $1", [
        creatureId,
        ["zap", "ping", "mudslap", "sludge-spit"],
      ]),
    ).resolves.toBeDefined();
  });

  it("backfills existing battles as version 1 and creatures with an empty loadout", async () => {
    await db.close();
    db = await createTestDb({ before: "0024" });
    await createProfile(db, USER);
    const creatureId = await insertCreature(db, USER);
    const battleId = await insertBattle(db, USER);
    await applyMigrationFile(db, "0024_battle_v2_loadout.sql");
    const battle = await db.query<{ version: number }>(
      "select version from public.battles where id = $1",
      [battleId],
    );
    expect(battle.rows[0]?.version).toBe(1);
    const creature = await db.query<{ loadout: string[] }>(
      "select loadout from public.creatures where id = $1",
      [creatureId],
    );
    expect(creature.rows[0]?.loadout).toEqual([]);
  });

  it("sets a loadout for the owner's creature and refuses bad input or other owners", async () => {
    await createProfile(db, USER);
    await createProfile(db, OTHER);
    const mine = await insertCreature(db, USER);
    const theirs = await insertCreature(db, OTHER);

    const ok = await setLoadout(db, USER, mine, ["sludge-spit", "mudslap", "bog-surge", "miasma"]);
    expect(ok.outcome).toBe("updated");
    expect(ok.creature?.loadout).toEqual(["sludge-spit", "mudslap", "bog-surge", "miasma"]);
    const stored = await db.query<{ loadout: string[] }>(
      "select loadout from public.creatures where id = $1",
      [mine],
    );
    expect(stored.rows[0]?.loadout).toEqual(["sludge-spit", "mudslap", "bog-surge", "miasma"]);

    // Another player's creature is not found and stays unchanged.
    const foreign = await setLoadout(db, USER, theirs, ["zap"]);
    expect(foreign.outcome).toBe("creature_not_found");
    const theirsRow = await db.query<{ loadout: string[] }>(
      "select loadout from public.creatures where id = $1",
      [theirs],
    );
    expect(theirsRow.rows[0]?.loadout).toEqual([]);

    for (const bad of [
      [],
      null,
      ["zap", "zap"],
      ["Zap"],
      ["not a move"],
      ["a".repeat(40)],
      ["zap", "ping", "mudslap", "sludge-spit", "bog-surge"],
    ]) {
      const refused = await setLoadout(db, USER, mine, bad as string[] | null);
      expect(refused.outcome, JSON.stringify(bad)).toBe("invalid_loadout");
    }
    const still = await db.query<{ loadout: string[] }>(
      "select loadout from public.creatures where id = $1",
      [mine],
    );
    expect(still.rows[0]?.loadout).toEqual(["sludge-spit", "mudslap", "bog-surge", "miasma"]);

    const missing = await setLoadout(db, USER, "33333333-3333-4333-8333-333333333333", ["zap"]);
    expect(missing.outcome).toBe("creature_not_found");
  });

  it("keeps the RPC service_role only", async () => {
    const priv = await db.query<{ svc: boolean; anon: boolean; auth: boolean }>(
      `select has_function_privilege('service_role', 'public.set_creature_loadout(uuid, uuid, text[])', 'execute') as svc,
              has_function_privilege('anon', 'public.set_creature_loadout(uuid, uuid, text[])', 'execute') as anon,
              has_function_privilege('authenticated', 'public.set_creature_loadout(uuid, uuid, text[])', 'execute') as auth`,
    );
    expect(priv.rows[0]).toEqual({ svc: true, anon: false, auth: false });
    const helper = await db.query<{ svc: boolean; anon: boolean }>(
      `select has_function_privilege('service_role', 'public.creature_loadout_ok(text[])', 'execute') as svc,
              has_function_privilege('anon', 'public.creature_loadout_ok(text[])', 'execute') as anon`,
    );
    expect(helper.rows[0]).toEqual({ svc: true, anon: false });
  });
});
