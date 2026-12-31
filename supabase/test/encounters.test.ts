import type { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createProfile, createTestDb, STATS } from "./helpers";

const USER_A = "11111111-1111-4111-8111-111111111111";
const USER_B = "22222222-2222-4222-8222-222222222222";
const T0 = "2027-01-01T12:10:00Z";
const SLOT = "2027-01-01T12:00:00Z";
const NEXT_SLOT = "2027-01-01T13:00:00Z";
// Attempt rows name a biome and a 16-bit bucket only (0016, ADR-0043).
const WILD = "wilds:caverns:c0de";
const OTHER = "wilds:jungle:0bbc";

interface CatchResult {
  outcome: string;
  creature?: { id: string; species_id: string; stats: Record<string, number>; is_starter: boolean };
  energy?: number;
}

async function attempt(
  db: PGlite,
  options: {
    user?: string;
    denKey?: string;
    slot?: string;
    species?: string;
    rarity?: string;
    caught?: boolean;
    cost?: number;
    now?: string;
    dailyCap?: number;
    rosterCap?: number;
  } = {},
): Promise<CatchResult> {
  const res = await db.query<{ result: CatchResult }>(
    `select public.attempt_catch($1, $2, $3::timestamptz, $4, $5, $6, $7::jsonb, $8, $9::timestamptz, $10, $11) as result`,
    [
      options.user ?? USER_A,
      options.denKey ?? "wilds:caverns:1234",
      options.slot ?? SLOT,
      options.species ?? "glowmoth",
      options.rarity ?? "common",
      options.caught ?? true,
      STATS,
      options.cost ?? 1,
      options.now ?? T0,
      options.dailyCap ?? 30,
      options.rosterCap ?? 200,
    ],
  );
  return res.rows[0]?.result as CatchResult;
}

async function energyOf(db: PGlite, user = USER_A): Promise<number> {
  const res = await db.query<{ energy: number }>(
    "select energy from public.profiles where id = $1",
    [user],
  );
  return res.rows[0]?.energy as number;
}

async function creatureCount(db: PGlite, user = USER_A): Promise<number> {
  const res = await db.query<{ n: number }>(
    "select count(*)::int as n from public.creatures where owner_id = $1",
    [user],
  );
  return res.rows[0]?.n as number;
}

describe("encounters (0006)", () => {
  let db: PGlite;

  beforeEach(async () => {
    db = await createTestDb();
    await createProfile(db, USER_A);
    await db.query("update public.profiles set energy_updated_at = $2 where id = $1", [USER_A, T0]);
  });

  afterEach(async () => {
    await db.close();
  });

  it("adds a non-starter creature on a catch, spends energy and records seen + caught", async () => {
    const result = await attempt(db, { denKey: WILD });
    expect(result.outcome).toBe("caught");
    expect(result.energy).toBe(11);
    expect(result.creature).toMatchObject({ species_id: "glowmoth", is_starter: false });
    expect(await creatureCount(db)).toBe(1);

    const dex = await db.query("select * from public.player_dex_list($1)", [USER_A]);
    expect(dex.rows).toEqual([
      expect.objectContaining({ species_id: "glowmoth", times_seen: 1, times_caught: 1, owned: 1 }),
    ]);
    // A caught creature never claims the starter slot.
    const profile = await db.query<{ hatched_at: string | null }>(
      "select hatched_at from public.profiles where id = $1",
      [USER_A],
    );
    expect(profile.rows[0]?.hatched_at).toBeNull();
  });

  it("records an escape as seen only and still spends energy", async () => {
    const result = await attempt(db, { caught: false, species: "bognewt", rarity: "rare" });
    expect(result).toMatchObject({ outcome: "escaped", creature: null, energy: 11 });
    expect(await creatureCount(db)).toBe(0);
    const dex = await db.query("select * from public.player_dex_list($1)", [USER_A]);
    expect(dex.rows).toEqual([
      expect.objectContaining({
        species_id: "bognewt",
        times_seen: 1,
        times_caught: 0,
        first_caught_at: null,
      }),
    ]);
  });

  it("allows one attempt per spawn per player, and a new slot or den is a new spawn", async () => {
    expect((await attempt(db, { caught: false })).outcome).toBe("escaped");
    expect((await attempt(db)).outcome).toBe("already_attempted");
    expect(await energyOf(db)).toBe(11);
    expect(await creatureCount(db)).toBe(0);

    expect((await attempt(db, { slot: NEXT_SLOT })).outcome).toBe("caught");
    expect((await attempt(db, { denKey: WILD })).outcome).toBe("caught");

    // Another player has their own spawn on the same den and slot.
    await createProfile(db, USER_B);
    expect((await attempt(db, { user: USER_B })).outcome).toBe("caught");
  });

  it("refuses without recording the attempt when energy is short, so it can be retried", async () => {
    await db.query("update public.profiles set energy = 0, energy_updated_at = $2 where id = $1", [
      USER_A,
      T0,
    ]);
    const result = await attempt(db);
    expect(result).toMatchObject({ outcome: "insufficient_energy", energy: 0 });
    const rows = await db.query("select * from public.encounter_attempts");
    expect(rows.rows).toHaveLength(0);

    // 20 minutes later one energy has regenerated.
    expect((await attempt(db, { now: "2027-01-01T12:30:00Z" })).outcome).toBe("caught");
  });

  it("enforces the daily attempt cap per UTC day", async () => {
    await db.query("update public.profiles set energy = 12 where id = $1", [USER_A]);
    for (let i = 0; i < 3; i++) {
      expect(
        (await attempt(db, { denKey: `wilds:reef:000${i}`, dailyCap: 3, cost: 0 })).outcome,
      ).toBe("caught");
    }
    expect((await attempt(db, { denKey: "wilds:reef:0009", dailyCap: 3, cost: 0 })).outcome).toBe(
      "daily_cap",
    );
    expect(
      (
        await attempt(db, {
          denKey: "wilds:reef:0009",
          dailyCap: 3,
          cost: 0,
          slot: "2027-01-02T00:00:00Z",
          now: "2027-01-02T00:05:00Z",
        })
      ).outcome,
    ).toBe("caught");
  });

  it("refuses a catch when the roster is full and never deletes a creature", async () => {
    await db.query(
      "insert into public.creatures (owner_id, species_id, stats, is_starter) values ($1, 'bognewt', $2, true)",
      [USER_A, STATS],
    );
    expect((await attempt(db, { rosterCap: 1 })).outcome).toBe("roster_full");
    expect(await energyOf(db)).toBe(12);
    expect(await creatureCount(db)).toBe(1);
  });

  it("counts owned species (the starter) as seen and caught in the dex", async () => {
    await db.query(
      "insert into public.creatures (owner_id, species_id, stats, is_starter) values ($1, 'reef-puffer', $2, true)",
      [USER_A, STATS],
    );
    await attempt(db, { caught: false, species: "glowmoth" });
    const dex = await db.query<{ species_id: string; owned: number; first_caught_at: unknown }>(
      "select * from public.player_dex_list($1)",
      [USER_A],
    );
    expect(dex.rows.map((r) => [r.species_id, r.owned])).toEqual([
      ["glowmoth", 0],
      ["reef-puffer", 1],
    ]);
    expect(dex.rows[1]?.first_caught_at).not.toBeNull();
  });

  it("rejects site names, full den keys, malformed buckets and rarities at the table", async () => {
    for (const bad of [
      "github.com",
      "Example.com",
      `wilds:caverns:${"c".repeat(64)}`,
      "wilds:desert:c0de",
      "wilds:caverns:C0DE",
      "wilds:caverns:c0d",
      "example",
    ]) {
      await expect(attempt(db, { denKey: bad })).rejects.toThrow(/check constraint/i);
    }
    await expect(attempt(db, { rarity: "legendary" })).rejects.toThrow(/check constraint/i);
  });

  it("cleans up old attempts but keeps the dex", async () => {
    await attempt(db);
    await attempt(db, { denKey: OTHER, slot: NEXT_SLOT, now: "2027-01-01T13:01:00Z" });
    const deleted = await db.query<{ n: number }>(
      "select public.encounter_attempts_cleanup($1::timestamptz) as n",
      ["2027-01-01T13:00:00Z"],
    );
    expect(deleted.rows[0]?.n).toBe(1);
    const left = await db.query<{ den_key: string }>(
      "select den_key from public.encounter_attempts",
    );
    expect(left.rows).toEqual([{ den_key: OTHER }]);
    const dex = await db.query<{ times_seen: number }>("select * from public.player_dex_list($1)", [
      USER_A,
    ]);
    expect(dex.rows[0]?.times_seen).toBe(2);
  });

  it("denies anon/authenticated direct access to encounter tables and RPCs", async () => {
    for (const role of ["anon", "authenticated"]) {
      await db.exec(`set role ${role}`);
      try {
        await expect(db.query("select * from public.encounter_attempts")).rejects.toThrow(
          /permission denied/i,
        );
        await expect(db.query("select * from public.player_dex")).rejects.toThrow(
          /permission denied/i,
        );
        await expect(attempt(db)).rejects.toThrow(/permission denied/i);
        await expect(
          db.query("select * from public.player_dex_list($1)", [USER_A]),
        ).rejects.toThrow(/permission denied/i);
        await expect(db.query("select public.encounter_attempts_cleanup(now())")).rejects.toThrow(
          /permission denied/i,
        );
      } finally {
        await db.exec("reset role");
      }
    }
  });
});
