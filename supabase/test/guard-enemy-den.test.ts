import type { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createProfile, createTestDb, STATS } from "./helpers";

// Migration 0010 (ADR-0036): guard_den refuses a den held by another tribe.
const MOSS_A = "11111111-1111-4111-8111-111111111111";
const MOSS_B = "22222222-2222-4222-8222-222222222222";
const EMBER = "33333333-3333-4333-8333-333333333333";
const T0 = new Date(Date.UTC(2027, 0, 1)).toISOString();
const T_PLUS_1H = new Date(Date.UTC(2027, 0, 1, 1)).toISOString();
const T_PLUS_73H = new Date(Date.UTC(2027, 0, 4, 1)).toISOString();

type GuardResult = {
  outcome: string;
  owner_tribe?: string;
  den?: { domain: string; owner_tribe: string | null; strength: number };
};

async function seedPlayer(db: PGlite, userId: string, tribe: string): Promise<string> {
  await createProfile(db, userId);
  await db.query("update public.profiles set tribe_id = $2, energy_updated_at = $3 where id = $1", [
    userId,
    tribe,
    T0,
  ]);
  const res = await db.query<{ id: string }>(
    "insert into public.creatures (owner_id, species_id, stats) values ($1, 'bognewt', $2) returning id",
    [userId, STATS],
  );
  return res.rows[0]?.id as string;
}

async function guard(
  db: PGlite,
  userId: string,
  creatureId: string,
  at = T0,
  domain = "youtube.com",
): Promise<GuardResult> {
  const res = await db.query<{ result: GuardResult }>(
    "select public.guard_den($1, $2, $3, 'jungle', 2, $4::timestamptz) as result",
    [userId, creatureId, domain, at],
  );
  return res.rows[0]?.result as GuardResult;
}

async function energyOf(db: PGlite, userId: string): Promise<number> {
  const res = await db.query<{ energy: number }>(
    "select energy from public.profiles where id = $1",
    [userId],
  );
  return res.rows[0]?.energy as number;
}

describe("guard_den enemy dens (0010)", () => {
  let db: PGlite;

  beforeEach(async () => {
    db = await createTestDb();
  });

  afterEach(async () => {
    await db.close();
  });

  it("refuses another tribe's den with enemy_den, spending nothing and posting nothing", async () => {
    const moss = await seedPlayer(db, MOSS_A, "mossborn");
    const ember = await seedPlayer(db, EMBER, "emberclaw");
    expect((await guard(db, MOSS_A, moss)).outcome).toBe("guarded");

    const before = await energyOf(db, EMBER);
    const refused = await guard(db, EMBER, ember, T_PLUS_1H);
    expect(refused).toEqual({ outcome: "enemy_den", owner_tribe: "mossborn" });
    expect(await energyOf(db, EMBER)).toBe(before);

    const creature = await db.query<{ status: string }>(
      "select status from public.creatures where id = $1",
      [ember],
    );
    expect(creature.rows[0]?.status).toBe("home");
    const den = await db.query<{ owner_tribe: string; guards: number }>(
      `select d.owner_tribe, (select count(*)::int from public.den_guards g where g.den_domain = d.domain) as guards
         from public.dens d where d.domain = 'youtube.com'`,
    );
    expect(den.rows[0]).toEqual({ owner_tribe: "mossborn", guards: 1 });
  });

  it("lets a tribe-mate reinforce an own-tribe den and still claims unowned dens", async () => {
    const a = await seedPlayer(db, MOSS_A, "mossborn");
    const b = await seedPlayer(db, MOSS_B, "mossborn");
    const claimed = await guard(db, MOSS_A, a);
    expect(claimed.outcome).toBe("guarded");
    expect(claimed.den?.owner_tribe).toBe("mossborn");

    const reinforced = await guard(db, MOSS_B, b, T_PLUS_1H);
    expect(reinforced.outcome).toBe("guarded");
    expect(reinforced.den?.owner_tribe).toBe("mossborn");
  });

  it("opens the den to anyone once decay has cleared its owner", async () => {
    const moss = await seedPlayer(db, MOSS_A, "mossborn");
    const ember = await seedPlayer(db, EMBER, "emberclaw");
    await guard(db, MOSS_A, moss);
    await db.query("select public.decay_dens($1::timestamptz)", [T_PLUS_73H]);

    const claimed = await guard(db, EMBER, ember, T_PLUS_73H);
    expect(claimed.outcome).toBe("guarded");
    expect(claimed.den?.owner_tribe).toBe("emberclaw");
  });

  it("refuses a refresh once the den belongs to another tribe", async () => {
    const moss = await seedPlayer(db, MOSS_A, "mossborn");
    await guard(db, MOSS_A, moss);
    // A flip (ADR-0031) moves ownership; a stale post must not be refreshed there.
    await db.query("update public.dens set owner_tribe = 'emberclaw' where domain = 'youtube.com'");
    const refused = await guard(db, MOSS_A, moss, T_PLUS_1H);
    expect(refused.outcome).toBe("enemy_den");
  });

  it("checks tribe and creature ownership before the den", async () => {
    await seedPlayer(db, MOSS_A, "mossborn");
    const ember = await seedPlayer(db, EMBER, "emberclaw");
    const moss = await db.query<{ id: string }>(
      "select id from public.creatures where owner_id = $1",
      [MOSS_A],
    );
    await guard(db, MOSS_A, moss.rows[0]?.id as string);
    // Someone else's creature is still creature_not_found, not a den leak.
    expect((await guard(db, EMBER, moss.rows[0]?.id as string)).outcome).toBe("creature_not_found");
    expect((await guard(db, EMBER, ember, T_PLUS_1H)).outcome).toBe("enemy_den");
  });
});
