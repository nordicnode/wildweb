import type { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createProfile, createTestDb } from "./helpers";

// Migration 0052 (ADR-0160): weekly biome control. The tribe with the most den
// strength in a biome at the weekly tally controls it for the next week; a tribe
// under 25% of all held den strength is the underdog and gets +1 energy cap.

const USER = "11111111-1111-4111-8111-111111111111";
const USER_B = "22222222-2222-4222-8222-222222222222";
// A Friday (UTC), so the weekly tally is a no-op at this moment.
const FRI = Date.UTC(2027, 0, 1, 12);
const SUN = Date.UTC(2027, 0, 3, 12);
const at = (ms: number) => new Date(ms).toISOString();

async function addDen(
  db: PGlite,
  domain: string,
  biome: string,
  ownerTribe: string,
  guardStat: number,
  postedAt = FRI,
): Promise<void> {
  await db.query(
    "insert into public.dens (domain, biome, owner_tribe, strength, updated_at) values ($1, $2, $3, 0, $4::timestamptz)",
    [domain, biome, ownerTribe, at(postedAt)],
  );
  const creature = await db.query<{ id: string }>(
    "insert into public.creatures (owner_id, species_id, stats, is_starter) values ($1, 'bognewt', $2::jsonb, false) returning id",
    [USER, JSON.stringify({ vigor: 4, bite: 2, guard: guardStat, wits: 2 })],
  );
  await db.query(
    "insert into public.den_guards (den_domain, creature_id, player_id, posted_at) values ($1, $2, $3, $4::timestamptz)",
    [domain, creature.rows[0]?.id, USER, at(postedAt)],
  );
}

async function stateAt(db: PGlite, now: number) {
  const res = await db.query<{ state: Record<string, unknown> }>(
    "select public.biome_control_state($1::timestamptz) as state",
    [at(now)],
  );
  return res.rows[0]?.state as {
    weekStart: string;
    tallied: boolean;
    total: number;
    biomes: Array<{ biome: string; tribe: string; score: number; shareBp: number }>;
    tribes: Array<{ tribe: string; score: number; shareBp: number; underdog: boolean }>;
  };
}

describe("0052 biome control", () => {
  let db: PGlite;

  beforeEach(async () => {
    db = await createTestDb();
    await createProfile(db, USER);
  });

  afterEach(async () => {
    await db.close();
  });

  it("serves live leaders and standings before any tally is stored", async () => {
    await addDen(db, "a.example", "jungle", "mossborn", 10);
    await addDen(db, "b.example", "jungle", "mossborn", 6);
    await addDen(db, "c.example", "jungle", "emberclaw", 8);
    await addDen(db, "d.example", "swamp", "tidewalkers", 12);

    const state = await stateAt(db, FRI);
    expect(state.weekStart).toBe("2026-12-28");
    expect(state.tallied).toBe(false);
    expect(state.total).toBe(36);
    expect(state.biomes).toEqual([
      { biome: "jungle", tribe: "mossborn", score: 16, shareBp: 6667 },
      { biome: "swamp", tribe: "tidewalkers", score: 12, shareBp: 10000 },
    ]);
    const byTribe = new Map(state.tribes.map((row) => [row.tribe, row]));
    expect(byTribe.get("mossborn")).toEqual({
      tribe: "mossborn",
      score: 16,
      shareBp: 4444,
      underdog: false,
    });
    expect(byTribe.get("tidewalkers")).toEqual({
      tribe: "tidewalkers",
      score: 12,
      shareBp: 3333,
      underdog: false,
    });
    // Emberclaw holds 8 of 36 (22%) — the underdog.
    expect(byTribe.get("emberclaw")).toEqual({
      tribe: "emberclaw",
      score: 8,
      shareBp: 2222,
      underdog: true,
    });
  });

  it("tallies only on Sunday and locks next week's control in", async () => {
    await addDen(db, "a.example", "jungle", "mossborn", 10, SUN);
    await addDen(db, "c.example", "jungle", "emberclaw", 4, SUN);

    const fridayTally = await db.query<{ result: { written: number } }>(
      "select public.biome_control_tally($1::timestamptz) as result",
      [at(FRI)],
    );
    expect(fridayTally.rows[0]?.result.written).toBe(0);

    const sundayTally = await db.query<{ result: { weekStart: string; written: number } }>(
      "select public.biome_control_tally($1::timestamptz) as result",
      [at(SUN)],
    );
    expect(sundayTally.rows[0]?.result).toEqual({ weekStart: "2027-01-04", written: 1 });
    // Idempotent: the same week is never rewritten.
    await db.query("update public.dens set owner_tribe = 'emberclaw' where domain = 'a.example'");
    await db.query("update public.dens set owner_tribe = 'tidewalkers' where domain = 'c.example'");
    const again = await db.query<{ result: { written: number } }>(
      "select public.biome_control_tally($1::timestamptz) as result",
      [at(SUN)],
    );
    expect(again.rows[0]?.result.written).toBe(0);

    const nextWeek = await stateAt(db, Date.UTC(2027, 0, 4, 12));
    expect(nextWeek.weekStart).toBe("2027-01-04");
    expect(nextWeek.tallied).toBe(true);
    // Stored control from Sunday's standings (Mossborn), not Monday's changes.
    expect(nextWeek.biomes).toEqual([
      { biome: "jungle", tribe: "mossborn", score: 10, shareBp: 7143 },
    ]);
  });

  it("marks a tribe with no held dens as underdog only when dens exist", async () => {
    const empty = await stateAt(db, FRI);
    expect(empty.total).toBe(0);
    expect(
      (
        await db.query<{ flag: boolean }>(
          "select public.tribe_is_underdog('mossborn', $1::timestamptz) as flag",
          [at(FRI)],
        )
      ).rows[0]?.flag,
    ).toBe(false);

    await addDen(db, "a.example", "jungle", "mossborn", 10);
    const flag = await db.query<{ moss: boolean; ember: boolean }>(
      "select public.tribe_is_underdog('mossborn', $1::timestamptz) as moss, public.tribe_is_underdog('emberclaw', $1::timestamptz) as ember",
      [at(FRI)],
    );
    expect(flag.rows[0]).toEqual({ moss: false, ember: true });
  });

  it("gives the underdog +1 energy cap through apply_energy_cost", async () => {
    await createProfile(db, USER_B);
    await db.query("update public.profiles set tribe_id = 'mossborn' where id = $1", [USER]);
    await db.query("update public.profiles set tribe_id = 'emberclaw' where id = $1", [USER_B]);
    // Mossborn holds 12 of 12; Emberclaw holds nothing (0% share).
    await addDen(db, "a.example", "jungle", "mossborn", 12);

    // Both drained to 0 an hour ago: regen refills up to the cap on the next spend.
    const drained = at(FRI - 3_600_000);
    await db.query(
      "update public.profiles set energy = 0, energy_updated_at = $2::timestamptz where id = $1",
      [USER, drained],
    );
    await db.query(
      "update public.profiles set energy = 0, energy_updated_at = $2::timestamptz where id = $1",
      [USER_B, drained],
    );
    // Long enough to have banked 13 points: the cap is what stops them.
    const longAgo = at(FRI - 10 * 3_600_000);
    await db.query("update public.profiles set energy_updated_at = $2::timestamptz where id = $1", [
      USER,
      longAgo,
    ]);
    await db.query("update public.profiles set energy_updated_at = $2::timestamptz where id = $1", [
      USER_B,
      longAgo,
    ]);

    const controller = await db.query<{ result: { energy: number } }>(
      "select public.apply_energy_cost($1, 0, $2::timestamptz) as result",
      [USER, at(FRI)],
    );
    const underdog = await db.query<{ result: { energy: number } }>(
      "select public.apply_energy_cost($1, 0, $2::timestamptz) as result",
      [USER_B, at(FRI)],
    );
    expect(controller.rows[0]?.result.energy).toBe(12);
    expect(underdog.rows[0]?.result.energy).toBe(13);
  });

  it("keeps biome_control closed to anon and authenticated", async () => {
    await db.exec("set role anon");
    try {
      await expect(db.query("select * from public.biome_control")).rejects.toThrow(
        /permission denied/i,
      );
      await expect(
        db.query("select public.biome_control_state($1::timestamptz)", [at(FRI)]),
      ).rejects.toThrow(/permission denied/i);
    } finally {
      await db.exec("reset role");
    }
  });
});
