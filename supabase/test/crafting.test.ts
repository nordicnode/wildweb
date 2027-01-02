import type { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createProfile, createTestDb, STATS } from "./helpers";

// Migration 0047 (ADR-0146): crafting v0. craft_recipe consumes a recipe's
// inputs from the inventory under the profile lock and applies one effect:
// a site lure, a den fixture (+guard strength that fades and is ignored once
// the den changes hands), a purifier (more Blight care days toward a cleanse) or an incubator
// (earlier egg hatch).

const USER = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const NOW = Date.UTC(2027, 0, 1, 12);
const at = (ms: number) => new Date(ms).toISOString();

type CraftAnswer = {
  outcome: string;
  kind?: string;
  den_key?: string;
  tiers?: Record<string, number>;
  expires_at?: string;
  strength?: number;
  level?: number;
  creature_id?: string;
  blight_care_days?: number;
  egg_id?: string;
  hatch_at?: string;
  missing?: Array<{ material: string; short: number }>;
};

const LURE_INPUTS = [
  { material: "reed", count: 2 },
  { material: "amber", count: 1 },
];
const FIXTURE_INPUTS = [
  { material: "slate", count: 3 },
  { material: "brass", count: 1 },
];
const PURIFIER_INPUTS = [
  { material: "blightshard", count: 1 },
  { material: "crystal", count: 2 },
  { material: "vine", count: 1 },
];
const INCUBATOR_INPUTS = [
  { material: "wool", count: 2 },
  { material: "silk", count: 1 },
  { material: "coral", count: 1 },
];

describe("crafting v0 (migration 0047)", () => {
  let db: PGlite;

  beforeEach(async () => {
    db = await createTestDb();
    await createProfile(db, USER);
    // 10 of every material for the player under test, in the shared wallet
    // (profiles.materials, ADR-0145/ADR-0155).
    await db.query("update public.profiles set materials = $2::jsonb where id = $1", [
      USER,
      JSON.stringify({
        reed: 10,
        amber: 10,
        slate: 10,
        brass: 10,
        blightshard: 10,
        crystal: 10,
        vine: 10,
        wool: 10,
        silk: 10,
        coral: 10,
      }),
    ]);
  });

  afterEach(async () => {
    await db.close();
  });

  const craft = async (
    kind: string,
    inputs: unknown,
    target: Record<string, unknown>,
    recipe = "recipe",
    now = NOW,
    userId = USER,
  ): Promise<CraftAnswer> => {
    const result = await db.query<{ r: CraftAnswer }>(
      "select public.craft_recipe($1::uuid, $2, $3, $4::jsonb, $5::jsonb, $6::timestamptz, $7::int) as r",
      [userId, recipe, kind, JSON.stringify(inputs), JSON.stringify(target), at(now), 7],
    );
    return result.rows[0]?.r as CraftAnswer;
  };

  const held = async (material: string, userId = USER): Promise<number> => {
    const result = await db.query<{ materials: Record<string, number> }>(
      "select materials from public.profiles where id = $1",
      [userId],
    );
    return Number(result.rows[0]?.materials?.[material] ?? 0);
  };

  it("consumes the inputs and places a lure for its minutes", async () => {
    const answer = await craft("lure", LURE_INPUTS, {
      den_key: "wilds:abc",
      biome: "swamp",
      minutes: 30,
      tiers: { uncommon: 2, rare: 2 },
    });
    expect(answer.outcome).toBe("crafted");
    expect(answer.kind).toBe("lure");
    expect(answer.den_key).toBe("wilds:abc");
    expect(Date.parse(answer.expires_at ?? "")).toBe(NOW + 30 * 60_000);
    expect(await held("reed")).toBe(8);
    expect(await held("amber")).toBe(9);

    const lure = await db.query<{ den_key: string; biome: string; tiers: unknown }>(
      "select den_key, biome, tiers from public.site_lures",
    );
    expect(lure.rows).toEqual([
      { den_key: "wilds:abc", biome: "swamp", tiers: { uncommon: 2, rare: 2 } },
    ]);
  });

  it("extends a lure that is already running on the same site", async () => {
    await craft("lure", LURE_INPUTS, {
      den_key: "wilds:abc",
      biome: "swamp",
      minutes: 30,
      tiers: { rare: 2 },
    });
    const second = await craft("lure", LURE_INPUTS, {
      den_key: "wilds:abc",
      biome: "swamp",
      minutes: 30,
      tiers: { rare: 4 },
    });
    expect(Date.parse(second.expires_at ?? "")).toBe(NOW + 60 * 60_000);
    const rows = await db.query<{ n: number }>("select count(*)::int as n from public.site_lures");
    expect(rows.rows[0]?.n).toBe(1);
  });

  it("keeps a stronger lure running when a weaker one is crafted on the same site", async () => {
    await craft("lure", LURE_INPUTS, {
      den_key: "wilds:abc",
      biome: "swamp",
      minutes: 30,
      tiers: { common: 2, uncommon: 2, rare: 2 },
    });
    const weaker = await craft("lure", LURE_INPUTS, {
      den_key: "wilds:abc",
      biome: "swamp",
      minutes: 30,
      tiers: { uncommon: 2 },
    });
    expect(weaker.outcome).toBe("lure_active");
    expect(await held("reed")).toBe(8);
    const rows = await db.query<{ tiers: unknown; expires_at: string }>(
      "select tiers, expires_at from public.site_lures where den_key = 'wilds:abc'",
    );
    expect(rows.rows[0]?.tiers).toEqual({ common: 2, uncommon: 2, rare: 2 });
    expect(Date.parse(rows.rows[0]?.expires_at ?? "")).toBe(NOW + 30 * 60_000);
  });

  it("refuses when the materials are short and consumes nothing", async () => {
    await db.query(
      "update public.profiles set materials = jsonb_set(materials, '{reed}', to_jsonb(1)) where id = $1",
      [USER],
    );
    const answer = await craft("lure", LURE_INPUTS, {
      den_key: "wilds:abc",
      biome: "swamp",
      minutes: 30,
      tiers: { rare: 2 },
    });
    expect(answer.outcome).toBe("insufficient_materials");
    expect(answer.missing).toEqual([{ material: "reed", short: 1 }]);
    expect(await held("reed")).toBe(1);
    expect(await held("amber")).toBe(10);
    const rows = await db.query<{ n: number }>("select count(*)::int as n from public.site_lures");
    expect(rows.rows[0]?.n).toBe(0);
  });

  it("places a den fixture that adds strength which fades over three days", async () => {
    await db.query(
      "insert into public.dens (domain, biome, owner_tribe, strength) values ('github.com', 'caverns', 'mossborn', 0)",
    );
    await db.query("update public.profiles set tribe_id = 'mossborn' where id = $1", [USER]);
    const answer = await craft(
      "fixture",
      FIXTURE_INPUTS,
      { den_key: "github.com", tribe: "mossborn", strength: 4, hours: 72 },
      "ward-stone",
    );
    expect(answer.outcome).toBe("crafted");
    expect(answer.kind).toBe("fixture");
    expect(answer.strength).toBe(4);
    expect(Date.parse(answer.expires_at ?? "")).toBe(NOW + 72 * 3_600_000);
    expect(await held("slate")).toBe(7);
    expect(await held("brass")).toBe(9);

    const strength = async (when: number, dest: string) => {
      const result = await db.query<{ s: string }>(
        "select public.current_den_strength($1, $2::timestamptz)::text as s",
        [dest, at(when)],
      );
      return Number(result.rows[0]?.s ?? 0);
    };
    expect(await strength(NOW, "github.com")).toBe(4);
    expect(await strength(NOW + 36 * 3_600_000, "github.com")).toBeCloseTo(2);
    expect(await strength(NOW + 72 * 3_600_000, "github.com")).toBe(0);
    // The den row shows the fixture strength now.
    const den = await db.query<{ strength: string }>(
      "select strength::text as strength from public.dens where domain = 'github.com'",
    );
    expect(Number(den.rows[0]?.strength)).toBe(4);
  });

  it("upgrades fixture levels, refuses downgrades and forged strength (0140)", async () => {
    await db.query(
      "insert into public.dens (domain, biome, owner_tribe, strength) values ('github.com', 'caverns', 'mossborn', 0)",
    );
    await db.query("update public.profiles set tribe_id = 'mossborn' where id = $1", [USER]);
    await db.query(
      "update public.profiles set materials = jsonb_build_object('slate', 50, 'brass', 20, 'crystal', 20, 'amber', 20) where id = $1",
      [USER],
    );
    const grand = await craft(
      "fixture",
      [
        { material: "slate", count: 8 },
        { material: "brass", count: 3 },
        { material: "crystal", count: 2 },
        { material: "amber", count: 1 },
      ],
      { den_key: "github.com", tribe: "mossborn", level: 3, strength: 10, hours: 72 },
      "grand-ward",
    );
    expect(grand.outcome).toBe("crafted");
    expect(grand.level).toBe(3);
    expect(grand.strength).toBe(10);
    const row = await db.query<{ level: number; strength: number }>(
      "select level, strength from public.den_fixtures where den_domain = 'github.com'",
    );
    expect(row.rows).toEqual([{ level: 3, strength: 10 }]);

    const weaker = await craft(
      "fixture",
      FIXTURE_INPUTS,
      { den_key: "github.com", tribe: "mossborn", level: 1, strength: 4, hours: 72 },
      "ward-stone",
    );
    expect(weaker.outcome).toBe("fixture_stronger");
    expect(await held("slate")).toBe(42);

    // Strength must match the level: level 1 cannot claim +10.
    const forged = await craft(
      "fixture",
      FIXTURE_INPUTS,
      { den_key: "github.com", tribe: "mossborn", level: 1, strength: 10, hours: 72 },
      "ward-stone",
    );
    expect(forged.outcome).toBe("invalid");
    expect(await held("slate")).toBe(42);
  });

  it("stops counting a fixture once the den changes hands", async () => {
    await db.query(
      "insert into public.dens (domain, biome, owner_tribe, strength) values ('github.com', 'caverns', 'mossborn', 0)",
    );
    await db.query("update public.profiles set tribe_id = 'mossborn' where id = $1", [USER]);
    await craft(
      "fixture",
      FIXTURE_INPUTS,
      { den_key: "github.com", tribe: "mossborn", strength: 4, hours: 72 },
      "ward-stone",
    );
    await db.query("update public.dens set owner_tribe = 'emberclaw' where domain = 'github.com'");
    const result = await db.query<{ s: string }>(
      "select public.current_den_strength('github.com', $1::timestamptz)::text as s",
      [at(NOW)],
    );
    expect(Number(result.rows[0]?.s ?? 0)).toBe(0);
    // An unowned den counts no fixture either.
    await db.query("update public.dens set owner_tribe = null where domain = 'github.com'");
    const unowned = await db.query<{ s: string }>(
      "select public.current_den_strength('github.com', $1::timestamptz)::text as s",
      [at(NOW)],
    );
    expect(Number(unowned.rows[0]?.s ?? 0)).toBe(0);
  });

  it("refuses a fixture on a den the player's tribe does not hold, consuming nothing", async () => {
    await db.query(
      "insert into public.dens (domain, biome, owner_tribe, strength) values ('github.com', 'caverns', 'emberclaw', 0)",
    );
    await db.query("update public.profiles set tribe_id = 'mossborn' where id = $1", [USER]);
    const answer = await craft(
      "fixture",
      FIXTURE_INPUTS,
      { den_key: "github.com", tribe: "mossborn", strength: 4, hours: 72 },
      "ward-stone",
    );
    expect(answer.outcome).toBe("den_not_owned");
    expect(await held("slate")).toBe(10);
    // A claim to another tribe than the player's is invalid outright.
    const forged = await craft(
      "fixture",
      FIXTURE_INPUTS,
      { den_key: "github.com", tribe: "emberclaw", strength: 4, hours: 72 },
      "ward-stone",
    );
    expect(forged.outcome).toBe("invalid");
  });

  it("adds two care days toward a cleanse on a Blighted creature only", async () => {
    const creature = await db.query<{ id: string }>(
      `insert into public.creatures (owner_id, species_id, stats, blighted_at, blight_care_days)
       values ($1, 'bognewt', $2::jsonb, $3::timestamptz, 1) returning id`,
      [USER, STATS, at(NOW)],
    );
    const creatureId = creature.rows[0]?.id as string;
    const answer = await craft("purifier", PURIFIER_INPUTS, {
      creature_id: creatureId,
      care_days: 2,
    });
    expect(answer.outcome).toBe("crafted");
    expect(answer.kind).toBe("purifier");
    expect(answer.blight_care_days).toBe(3);
    expect(await held("blightshard")).toBe(9);

    // Two more purifiers reach the 7-care-day cap and cleanse the creature.
    await craft("purifier", PURIFIER_INPUTS, { creature_id: creatureId, care_days: 2 });
    const curing = await craft("purifier", PURIFIER_INPUTS, {
      creature_id: creatureId,
      care_days: 2,
    });
    expect(curing.blight_care_days).toBe(7);
    const row = await db.query<{ cleansed_at: string | null }>(
      "select cleansed_at from public.creatures where id = $1",
      [creatureId],
    );
    expect(row.rows[0]?.cleansed_at).not.toBeNull();
    // Cleansed is no longer Blighted: a further purifier is refused.
    const after = await craft("purifier", PURIFIER_INPUTS, {
      creature_id: creatureId,
      care_days: 2,
    });
    expect(after.outcome).toBe("not_blighted");

    // A creature that is not Blighted is refused and nothing is consumed.
    const clean = await db.query<{ id: string }>(
      "insert into public.creatures (owner_id, species_id, stats) values ($1, 'bognewt', $2::jsonb) returning id",
      [USER, STATS],
    );
    const refused = await craft("purifier", PURIFIER_INPUTS, {
      creature_id: clean.rows[0]?.id,
      care_days: 2,
    });
    expect(refused.outcome).toBe("not_blighted");
    expect(await held("blightshard")).toBe(7);
  });

  it("warms one egg six hours earlier and never before now", async () => {
    const egg = await db.query<{ id: string }>(
      `insert into public.eggs (owner_id, species_id, domain, found_at, hatch_at)
       values ($1, 'bognewt', 'quest:d1', $2::timestamptz, $3::timestamptz) returning id`,
      [USER, at(NOW - 3_600_000), at(NOW + 24 * 3_600_000)],
    );
    const eggId = egg.rows[0]?.id as string;
    const answer = await craft("incubator", INCUBATOR_INPUTS, { egg_id: eggId, hours: 6 });
    expect(answer.outcome).toBe("crafted");
    expect(answer.kind).toBe("incubator");
    expect(Date.parse(answer.hatch_at ?? "")).toBe(NOW + 18 * 3_600_000);
    expect(await held("wool")).toBe(8);

    // One Warm Nest per egg: a second nest on the same egg is refused.
    const again = await craft("incubator", INCUBATOR_INPUTS, { egg_id: eggId, hours: 6 });
    expect(again.outcome).toBe("egg_already_warmed");
    expect(await held("wool")).toBe(8);

    // Another player's egg is not found; a hatched one is not either.
    const other = await craft(
      "incubator",
      INCUBATOR_INPUTS,
      { egg_id: eggId, hours: 6 },
      "warm-nest",
      NOW,
      OTHER,
    );
    expect(other.outcome).toBe("profile_missing");
    await db.query("update public.eggs set hatched_at = $1::timestamptz where id = $2", [
      at(NOW),
      eggId,
    ]);
    const hatched = await craft("incubator", INCUBATOR_INPUTS, { egg_id: eggId, hours: 6 });
    expect(hatched.outcome).toBe("egg_not_found");
    expect(await held("wool")).toBe(8);
  });

  it("clamps an incubator so an egg ready soon hatches right away, not in the past", async () => {
    const egg = await db.query<{ id: string }>(
      `insert into public.eggs (owner_id, species_id, domain, found_at, hatch_at)
       values ($1, 'bognewt', 'quest:d1', $2::timestamptz, $3::timestamptz) returning id`,
      [USER, at(NOW - 23 * 3_600_000), at(NOW + 2 * 3_600_000)],
    );
    const answer = await craft("incubator", INCUBATOR_INPUTS, {
      egg_id: egg.rows[0]?.id,
      hours: 6,
    });
    expect(Date.parse(answer.hatch_at ?? "")).toBe(NOW);
  });

  it("rejects unknown kinds, empty inputs and out-of-range numbers", async () => {
    expect((await craft("potions", LURE_INPUTS, {})).outcome).toBe("invalid");
    expect(
      (await craft("lure", [], { den_key: "x", minutes: 30, tiers: { rare: 2 } })).outcome,
    ).toBe("invalid");
    expect(
      (await craft("lure", LURE_INPUTS, { den_key: "x", minutes: 999, tiers: { rare: 2 } }))
        .outcome,
    ).toBe("invalid");
    expect(
      (
        await craft("fixture", FIXTURE_INPUTS, {
          den_key: "x",
          tribe: "mossborn",
          strength: 99,
          hours: 72,
        })
      ).outcome,
    ).toBe("invalid");
    expect(await held("reed")).toBe(10);
  });

  it("lets only the service role call craft_recipe and reads the new tables only through it", async () => {
    const rows = await db.query<{ anon: boolean }>(
      `select has_function_privilege('anon', 'public.craft_recipe(uuid, text, text, jsonb, jsonb, timestamptz, int)', 'EXECUTE') as anon`,
    );
    expect(rows.rows[0]?.anon).toBe(false);
    const tables = await db.query<{ relname: string; relrowsecurity: boolean }>(
      `select relname, relrowsecurity from pg_class
        where relkind = 'r' and relname in ('site_lures', 'den_fixtures') order by relname`,
    );
    expect(tables.rows).toEqual([
      { relname: "den_fixtures", relrowsecurity: true },
      { relname: "site_lures", relrowsecurity: true },
    ]);
  });
});
