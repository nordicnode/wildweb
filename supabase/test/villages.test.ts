import { createHash } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { blightCells, emptyBlightGrid, encodeBlightGrid, WORLD_BIOMES } from "@wildweb/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createProfile, createTestDb } from "./helpers";

// Migration 0127-0128 (ADR-0530, ADR-0531): village prosperity in the hourly
// world tick. The formula, the 33 h decay, the growth stages with hysteresis,
// the Blight and siege terms, pruning and the pulse's changed-stage list.

const HOUR_MS = 60 * 60 * 1000;
// 2027-01-01T12:00Z, hour index 499_092.
const BASE = Date.UTC(2027, 0, 1, 12);
const BASE_HOUR = BASE / HOUR_MS;
const USER_A = "11111111-1111-4111-8111-111111111111";
const USER_B = "22222222-2222-4222-8222-222222222222";
const USER_C = "33333333-3333-4333-8333-333333333333";
const KEY = "example.com";
const OTHER = "other.example";
const WILD = "wilds:swamp:aaaa";
const iso = (ms: number) => new Date(ms).toISOString();

/** The site-free village token published in the pulse (ADR-0522 villageId). */
function token(key: string): string {
  return createHash("sha256").update(`wildweb:village:v1:${key}`).digest("hex").slice(0, 16);
}

interface Pulse {
  hour: number;
  state: { villages?: Array<[string, number, number]> } & Record<string, unknown>;
}

async function worldTick(db: PGlite, atMs: number): Promise<Pulse> {
  const res = await db.query<{ pulse: Pulse }>(
    "select public.world_tick($1::timestamptz) as pulse",
    [iso(atMs)],
  );
  return res.rows[0]?.pulse as Pulse;
}

async function villageTick(db: PGlite, atMs: number, gridB64: string | null) {
  const res = await db.query<{ changed: Array<[string, number, number]> }>(
    "select public.village_tick($1::timestamptz, $2::jsonb) as changed",
    [iso(atMs), gridB64 === null ? null : JSON.stringify({ grid: gridB64 })],
  );
  return res.rows[0]?.changed as Array<[string, number, number]>;
}

async function next(db: PGlite, p: number, players = 0, d = 0, blight = 0, besieged = false) {
  const res = await db.query<{ n: number }>(
    "select public.village_prosperity_next($1::int, $2::int, $3::int, $4::int, $5::boolean) as n",
    [p, players, d, blight, besieged],
  );
  return res.rows[0]?.n as number;
}

async function stageNext(db: PGlite, p: number, stage: number) {
  const res = await db.query<{ s: number }>(
    "select public.village_stage_next($1::int, $2::int)::int as s",
    [p, stage],
  );
  return res.rows[0]?.s as number;
}

async function seedVillage(
  db: PGlite,
  key: string,
  prosperity: number,
  extra: { stage?: number; fort?: number; pendingD?: number; hour?: number } = {},
) {
  await db.query(
    `insert into public.villages
       (key, prosperity, fort, stage, pending_d, updated_hour, changed_hour)
     values ($1, $2, $3, $4, $5, $6, 0)`,
    [
      key,
      prosperity,
      extra.fort ?? 0,
      extra.stage ?? 0,
      extra.pendingD ?? 0,
      extra.hour ?? BASE_HOUR - 1,
    ],
  );
}

async function prosperityOf(db: PGlite, key: string): Promise<number | null> {
  const res = await db.query<{ prosperity: number }>(
    "select prosperity from public.villages where key = $1",
    [key],
  );
  return res.rows[0]?.prosperity ?? null;
}

/** One forage at a key (the game logs one per player per site per UTC day). */
async function forageAt(db: PGlite, user: string, key: string, atMs: number, day = "2027-01-01") {
  await db.query(
    `insert into public.material_forages (owner_id, den_key, day, material, foraged_at)
     values ($1, $2, $3::date, 'reed', $4::timestamptz)`,
    [user, key, day, iso(atMs)],
  );
}

/** One scout egg found at a key. */
async function scoutAt(db: PGlite, user: string, key: string, atMs: number) {
  await db.query(
    `insert into public.eggs (owner_id, species_id, domain, found_at)
     values ($1, 'bognewt', $2, $3::timestamptz)`,
    [user, key, iso(atMs)],
  );
}

/** One challenge made at a key. */
async function battleAt(db: PGlite, user: string, key: string, atMs: number, requestId: string) {
  await db.query(
    `insert into public.battles
       (attacker_id, attacker_tribe, defender_tribe, den_domain, winner, request_id, seed,
        input, created_at)
     values ($1, 'mossborn', 'emberclaw', $2, 'attacker', $3, 'seed', '{}'::jsonb, $4::timestamptz)`,
    [user, key, requestId, iso(atMs)],
  );
}

/** Land cells of one biome, in cell order. */
function cellsOfBiome(biome: string): number[] {
  const cells = blightCells();
  const index = WORLD_BIOMES.indexOf(biome as (typeof WORLD_BIOMES)[number]);
  return cells.land.filter((cell) => cells.biome[cell] === index);
}

/** A Blight grid with exactly `cells` Blighted. */
function gridWith(cells: number[]): string {
  const grid = emptyBlightGrid();
  for (const cell of cells) {
    grid[cell] = 1;
  }
  return encodeBlightGrid(grid);
}

describe("village prosperity (0127-0128, ADR-0530/0531)", () => {
  let db: PGlite;

  beforeEach(async () => {
    db = await createTestDb();
  });

  afterEach(async () => {
    await db.close();
  });

  it("applies the hour's formula: players, decay, donations, cap and floor", async () => {
    expect(await next(db, 0, 0)).toBe(0);
    // One player: round(40 * ln 2) = 28; nine players: round(40 * ln 10) = 92.
    expect(await next(db, 0, 1)).toBe(28);
    expect(await next(db, 0, 9)).toBe(92);
    // Decay is ceil(P / 48): 100 -> 97, 1000 -> 979 with no play.
    expect(await next(db, 100, 0)).toBe(97);
    expect(await next(db, 1000, 0)).toBe(979);
    // Donations add before the decay and the clamp.
    expect(await next(db, 100, 0, 10)).toBe(107);
    // The cap holds a golden village at 1000; the floor holds a Blighted one at 0.
    expect(await next(db, 990, 10)).toBe(1000);
    expect(await next(db, 5, 0, 0, 4)).toBe(0);
  });

  it("decays with a 33 h half-life: 1000 reaches 500 after 32 idle hours", async () => {
    let p = 1000;
    let hours = 0;
    while (p > 500 && hours < 100) {
      p = await next(db, p);
      hours++;
    }
    // 48 * ln 2 = 33.3 h; the formula's integer ceil rounds a little faster.
    expect(hours).toBe(32);
    expect(p).toBeLessThanOrEqual(500);
    // ...and keeps falling to 0 (about 14 idle days from 1000).
    let gone = false;
    for (let h = 0; h < 600 && !gone; h++) {
      p = await next(db, p);
      gone = p === 0;
    }
    expect(gone).toBe(true);
  });

  it("raises stages at 250 / 500 / 800 and drops them only below 80%", async () => {
    expect(await stageNext(db, 249, 0)).toBe(0);
    expect(await stageNext(db, 250, 0)).toBe(1);
    expect(await stageNext(db, 499, 1)).toBe(1);
    expect(await stageNext(db, 500, 1)).toBe(2);
    expect(await stageNext(db, 799, 2)).toBe(2);
    expect(await stageNext(db, 800, 2)).toBe(3);
    // Hysteresis: a village only drops below 80% of its stage's threshold.
    expect(await stageNext(db, 200, 1)).toBe(1);
    expect(await stageNext(db, 199, 1)).toBe(0);
    expect(await stageNext(db, 400, 2)).toBe(2);
    expect(await stageNext(db, 399, 2)).toBe(1);
    expect(await stageNext(db, 640, 3)).toBe(3);
    expect(await stageNext(db, 639, 3)).toBe(2);
    // A demoted village does not jump back over its threshold in one hour.
    expect(await stageNext(db, 249, 1)).toBe(1);
  });

  it("counts distinct players who acted at a chartered key in the hour", async () => {
    await createProfile(db, USER_A);
    await createProfile(db, USER_B);
    await createProfile(db, USER_C);
    const hourAgo = BASE - HOUR_MS;
    // Two players at KEY inside the hour: one foraged and scouted, one foraged.
    await forageAt(db, USER_A, KEY, BASE - 10 * 60_000);
    await scoutAt(db, USER_A, KEY, BASE - 9 * 60_000);
    await forageAt(db, USER_B, KEY, BASE - 20 * 60_000);
    // A forage before the window and a wild-key forage never count.
    await forageAt(db, USER_C, KEY, hourAgo - 60_000, "2026-12-31");
    await forageAt(db, USER_C, WILD, BASE - 15 * 60_000);
    // A guard posted at OTHER and a challenge at OTHER put two players there.
    await db.query("insert into public.dens (domain, biome) values ($1, 'reef')", [OTHER]);
    const creature = await db.query<{ id: string }>(
      `insert into public.creatures (owner_id, species_id, stats, is_starter)
       values ($1, 'bognewt', $2::jsonb, false) returning id`,
      [USER_C, JSON.stringify({ vigor: 3, bite: 2, guard: 2, wits: 1 })],
    );
    await db.query(
      `insert into public.den_guards (den_domain, creature_id, player_id, posted_at)
       values ($1, $2, $3, $4::timestamptz)`,
      [OTHER, creature.rows[0]?.id, USER_C, iso(BASE - 2 * 60_000)],
    );
    await battleAt(db, USER_B, OTHER, BASE - 3 * 60_000, "req-0001");
    // A scout egg at a third key counts its owner there.
    await scoutAt(db, USER_C, "third.example", BASE - 4 * 60_000);

    const res = await db.query<{ key: string; players: number }>(
      "select key, players from public.village_actor_counts($1::timestamptz, $2::timestamptz) order by key",
      [iso(hourAgo), iso(BASE)],
    );
    expect(res.rows).toEqual([
      { key: KEY, players: 2 },
      { key: OTHER, players: 2 },
      { key: "third.example", players: 1 },
    ]);
  });

  it("inserts a village from the hour's play and publishes a stage change once", async () => {
    await createProfile(db, USER_A);
    await createProfile(db, USER_B);
    await createProfile(db, USER_C);
    await seedVillage(db, KEY, 240);
    // Three players foraged here: 240 + round(40 * ln 4) - ceil(240 / 48) = 290.
    for (const [i, user] of [USER_A, USER_B, USER_C].entries()) {
      await forageAt(db, user, KEY, BASE - 60_000 - i * 1000);
    }
    const first = await worldTick(db, BASE);
    expect(first.state.villages).toEqual([[token(KEY), 1, 0]]);
    // The public pulse never carries the site key or a domain (ADR-0043).
    expect(JSON.stringify(first.state)).not.toContain(KEY);
    expect(await prosperityOf(db, KEY)).toBe(290);

    // Next hour, no play: 290 - ceil(290 / 48) = 283 and the stage holds still,
    // so the pulse carries no village entry.
    const second = await worldTick(db, BASE + HOUR_MS);
    expect(second.state.villages).toBeUndefined();
    expect(await prosperityOf(db, KEY)).toBe(283);

    // A tick within the hour is idempotent and writes once.
    const again = await worldTick(db, BASE + 5 * 60_000);
    expect(again).toEqual(first);
  });

  it("creates rows only when the tick runs, and never for a wild key", async () => {
    await createProfile(db, USER_A);
    await forageAt(db, USER_A, KEY, BASE - 60_000);
    await forageAt(db, USER_A, WILD, BASE - 60_000);
    // Nothing has written a village before the tick (no per-action writes).
    const before = await db.query<{ n: number }>("select count(*)::int as n from public.villages");
    expect(before.rows[0]?.n).toBe(0);

    await worldTick(db, BASE);
    // One player: +28, stage stays 0, so no stage change is published.
    expect(await prosperityOf(db, KEY)).toBe(28);
    const wild = await db.query<{ n: number }>(
      "select count(*)::int as n from public.villages where key like 'wilds:%'",
    );
    expect(wild.rows[0]?.n).toBe(0);
    const pulse = await worldTick(db, BASE);
    expect(pulse.state.villages).toBeUndefined();
  });

  it("consumes pending donations and keeps fort on the row", async () => {
    await seedVillage(db, KEY, 100, { pendingD: 10, fort: 2 });
    await worldTick(db, BASE);
    expect(await prosperityOf(db, KEY)).toBe(107); // 100 + 10 - ceil(100 / 48)
    const res = await db.query<{ pending_d: number; fort: number }>(
      "select pending_d, fort from public.villages where key = $1",
      [KEY],
    );
    expect(res.rows[0]).toEqual({ pending_d: 0, fort: 2 });
  });

  it("keeps a reached stage with hysteresis and publishes fort with it", async () => {
    await seedVillage(db, KEY, 248, { stage: 0, fort: 3 });
    await createProfile(db, USER_A);
    await forageAt(db, USER_A, KEY, BASE - 60_000);
    // 248 + 28 - ceil(248 / 48) = 271: stage 1, fort 3 published together.
    const pulse = await worldTick(db, BASE);
    expect(pulse.state.villages).toEqual([[token(KEY), 1, 3]]);
    expect(JSON.stringify(pulse.state)).not.toContain(KEY);
  });

  it("charges the Blight: four Blighted cells in the biome cost 30, a besieged cell 60 more", async () => {
    const swamp = cellsOfBiome("swamp");
    const home = swamp[0] as number;
    const others = swamp.slice(1, 4);
    await db.query("insert into public.dens (domain, biome, cell) values ($1, 'swamp', $2)", [
      KEY,
      home,
    ]);

    // Four Blighted cells in the village's biome and its own cell Blighted.
    await seedVillage(db, KEY, 400);
    await villageTick(db, BASE, gridWith([home, ...others]));
    expect(await prosperityOf(db, KEY)).toBe(400 - 9 - 30 - 60);

    // Four Blighted cells in the biome, the village's cell clean.
    await db.query("update public.villages set prosperity = 400 where key = $1", [KEY]);
    await villageTick(db, BASE, gridWith(others.slice(0, 3).concat(swamp[4] as number)));
    expect(await prosperityOf(db, KEY)).toBe(400 - 9 - 30);

    // Three Blighted cells and its own cell Blighted: only the siege term.
    await db.query("update public.villages set prosperity = 400 where key = $1", [KEY]);
    await villageTick(db, BASE, gridWith([home, ...others.slice(0, 2)]));
    expect(await prosperityOf(db, KEY)).toBe(400 - 9 - 60);

    // Clean biome: decay only.
    await db.query("update public.villages set prosperity = 400 where key = $1", [KEY]);
    await villageTick(db, BASE, gridWith([]));
    expect(await prosperityOf(db, KEY)).toBe(391);

    // A village with no den row has no map cell: no Blight terms at all.
    await seedVillage(db, OTHER, 400);
    await villageTick(db, BASE, gridWith([home, ...others]));
    expect(await prosperityOf(db, OTHER)).toBe(391);
  });

  it("prunes a village that faded to nothing while keeping one played this hour", async () => {
    await seedVillage(db, KEY, 1);
    await seedVillage(db, OTHER, 1);
    await createProfile(db, USER_A);
    await forageAt(db, USER_A, OTHER, BASE - 60_000);

    await worldTick(db, BASE);
    // KEY: 1 - ceil(1 / 48) = 0 and nobody was there, so the row is gone.
    expect(await prosperityOf(db, KEY)).toBeNull();
    // OTHER: played this hour, so it stays (1 + 28 - 1 = 28).
    expect(await prosperityOf(db, OTHER)).toBe(28);
  });

  it("keeps the table to chartered keys with a stage and prosperity in range", async () => {
    await expect(seedVillage(db, WILD, 10)).rejects.toThrow();
    await expect(seedVillage(db, KEY, 1001)).rejects.toThrow();
    await expect(seedVillage(db, KEY, 10, { stage: 4 })).rejects.toThrow();
    await expect(seedVillage(db, KEY, 10, { fort: 6 })).rejects.toThrow();

    const res = await db.query<{ n: number }>(
      "select count(*)::int as n from public.villages where key = $1",
      [KEY],
    );
    expect(res.rows[0]?.n).toBe(0);
  });

  it("never lets the pulse list exceed 64 changed villages", async () => {
    await seedVillage(db, KEY, 240);
    const before = await worldTick(db, BASE - 2 * HOUR_MS);
    expect(before.state.villages).toBeUndefined();
    // Sixty-five villages all cross into stage 1 in the same hour.
    await db.query("delete from public.villages");
    await createProfile(db, USER_A);
    for (let i = 0; i < 65; i++) {
      const key = `site${i}.example`;
      await seedVillage(db, key, 248);
      await forageAt(db, USER_A, key, BASE - 60_000 - i * 1000);
    }
    const pulse = await worldTick(db, BASE);
    expect(pulse.state.villages?.length).toBe(64);
    const rows = await db.query<{ n: number }>(
      "select count(*)::int as n from public.villages where stage = 1",
    );
    expect(rows.rows[0]?.n).toBe(65);
  });
});
