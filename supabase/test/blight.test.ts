import type { PGlite } from "@electric-sql/pglite";
import {
  BLIGHT,
  type BlightGrid,
  blightBounds,
  blightCells,
  blightedCount,
  blightHash,
  cellDistanceSq,
  decodeBlightGrid,
  emptyBlightGrid,
  encodeBlightGrid,
  placeHearts,
  seedWord,
  stepBlight,
} from "@wildweb/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createProfile, createTestDb } from "./helpers";

// The Blight in Postgres (0011, ADR-0037). The SQL is a port of
// shared/src/world/blight.ts; these tests run both on the same inputs and
// compare bit for bit, then check the Cleanse rules and heart HP accounting.

const USER_A = "11111111-1111-4111-8111-111111111111";
const USER_B = "22222222-2222-4222-8222-222222222222";
const USER_C = "33333333-3333-4333-8333-333333333333";
const HOUR_MS = 60 * 60 * 1000;
// Mon 2027-01-04 00:00 UTC (Sun 2027-01-03 4:00 PM PST) starts heart week 2974.
const WEEK_START = Date.UTC(2027, 0, 4, 0);
const WEEK_HOURS = 168;
const REWARDS = {
  swamp: "bognewt",
  bazaar: "gilded-magpie",
  caverns: "glowmoth",
  reef: "reef-puffer",
  jungle: "canopy-howler",
  highlands: "highland-ibex",
};

interface PulseBlightRow {
  grid: string;
  cells: number;
  week: number;
  hearts: Array<{ id: number; cell: number; hp: number; maxHp: number }>;
}

interface PulseRow {
  hour: number;
  seed: string;
  state: { blight: PulseBlightRow } & Record<string, unknown>;
}

function iso(ms: number): string {
  return new Date(ms).toISOString();
}

function pgArray(grid: BlightGrid | null): string | null {
  return grid ? `{${Array.from(grid).join(",")}}` : null;
}

async function tick(db: PGlite, nowMs: number): Promise<PulseRow> {
  const res = await db.query<{ pulse: PulseRow }>(
    "select public.world_tick($1::timestamptz) as pulse",
    [iso(nowMs)],
  );
  return res.rows[0]?.pulse as PulseRow;
}

async function cellsWhere(db: PGlite, sql: string): Promise<number[]> {
  const res = await db.query<{ cell: number }>(sql);
  return res.rows.map((row) => row.cell);
}

interface CleanseArgs {
  user: string;
  cell?: number | null;
  heart?: number | null;
  now: number;
  damage?: number;
  cap?: number;
}

async function cleanse(db: PGlite, args: CleanseArgs): Promise<Record<string, unknown>> {
  const res = await db.query<{ r: Record<string, unknown> }>(
    `select public.blight_cleanse($1::uuid, $2::int, $3::bigint, $4::int, $5::timestamptz,
       $6::int, $7::int, $8::int, $9::int, $10::jsonb) as r`,
    [
      args.user,
      args.cell ?? null,
      args.heart ?? null,
      BLIGHT.cleanseCost,
      iso(args.now),
      BLIGHT.cleanseIntervalMs,
      args.cap ?? BLIGHT.dailyCleanseCap,
      BLIGHT.cellClearPoints,
      args.damage ?? BLIGHT.heartDamage,
      JSON.stringify(REWARDS),
    ],
  );
  return res.rows[0]?.r as Record<string, unknown>;
}

async function setEnergy(db: PGlite, user: string, energy: number, nowMs: number): Promise<void> {
  await db.query("update public.profiles set energy = $2, energy_updated_at = $3 where id = $1", [
    user,
    energy,
    iso(nowMs),
  ]);
}

/** A Blighted land cell of the pulse that is not a live heart cell. */
function plainBlightedCell(pulse: PulseRow): number {
  const grid = decodeBlightGrid(pulse.state.blight.grid) as BlightGrid;
  const hearts = new Set(pulse.state.blight.hearts.map((h) => h.cell));
  const cell = blightCells().land.find((c) => grid[c] === 1 && !hearts.has(c));
  if (cell === undefined) {
    throw new Error("no plain Blighted cell");
  }
  return cell;
}

describe("blight (0011)", () => {
  let db: PGlite;

  beforeEach(async () => {
    db = await createTestDb();
    await createProfile(db, USER_A, "A");
    await createProfile(db, USER_B, "B");
    await createProfile(db, USER_C, "C");
  });

  afterEach(async () => {
    await db.close();
  });

  it("embeds the same land mask as the shared world map", async () => {
    const res = await db.query<{ cell: number; land_index: number; biome: number }>(
      "select cell, land_index, biome from public.blight_cells order by cell",
    );
    const cells = blightCells();
    expect(res.rows.length).toBe(cells.land.length);
    expect(res.rows.length).toBe(784);
    for (const row of res.rows) {
      expect(cells.landIndex[row.cell]).toBe(row.land_index);
      expect(cells.biome[row.cell]).toBe(row.biome);
    }
  });

  it("hashes, encodes and decodes exactly like the TypeScript", async () => {
    const cases: Array<[number, number, number]> = [
      [0, 0, 0],
      [4294967295, 2559, 7],
      [123456789, 1000, 3],
      [2654435761, 42, 1],
      [seedWord("deadbeef0123456789abcdef01234567"), 777, 6],
    ];
    for (const [seed, cell, salt] of cases) {
      const res = await db.query<{ h: string }>(
        "select public.blight_hash($1, $2, $3)::text as h",
        [seed, cell, salt],
      );
      expect(Number(res.rows[0]?.h)).toBe(blightHash(seed, cell, salt));
    }
    const word = await db.query<{ w: string }>(
      "select public.blight_seed_word('ffffffff000000000000000000000000')::text as w",
    );
    expect(Number(word.rows[0]?.w)).toBe(0xffffffff);

    const grid = emptyBlightGrid();
    for (const cell of blightCells().land.filter((_, i) => i % 7 === 0 || i % 11 === 3)) {
      grid[cell] = 1;
    }
    const encoded = await db.query<{ t: string }>(
      "select public.blight_encode($1::smallint[]) as t",
      [pgArray(grid)],
    );
    expect(encoded.rows[0]?.t).toBe(encodeBlightGrid(grid));
    const decoded = await db.query<{ g: number[] }>("select public.blight_decode($1) as g", [
      encodeBlightGrid(grid),
    ]);
    expect(decoded.rows[0]?.g).toEqual(Array.from(grid));
    const bad = await db.query<{ g: number[] | null }>("select public.blight_decode('AAAA') as g");
    expect(bad.rows[0]?.g).toBeNull();
  });

  it("steps like stepBlight on crafted grids: seeding, regrowth below 3%, trimming above 25%", async () => {
    const land = blightCells().land;
    const bounds = blightBounds();
    const seed = "0f1e2d3c4b5a69788796a5b4c3d2e1f0";

    const sparse = emptyBlightGrid();
    for (const cell of land.slice(100, 105)) sparse[cell] = 1;
    const dense = emptyBlightGrid();
    for (const cell of land.slice(0, 300)) dense[cell] = 1;
    const cases: Array<{
      prev: BlightGrid | null;
      cleansed: number[];
      hearts: number[];
      broken: number[];
    }> = [
      { prev: null, cleansed: [], hearts: [], broken: [] },
      { prev: sparse, cleansed: [land[101] as number], hearts: [], broken: [] },
      { prev: dense, cleansed: [], hearts: [land[150] as number], broken: [] },
      { prev: dense, cleansed: [land[3] as number], hearts: [], broken: [land[60] as number] },
    ];
    for (const [i, c] of cases.entries()) {
      const res = await db.query<{ g: number[] }>(
        "select public.blight_step($1::smallint[], $2, $3::bigint, $4::int[], $5::int[], $6::int[]) as g",
        [pgArray(c.prev), seed, 499_200 + i, `{${c.cleansed}}`, `{${c.hearts}}`, `{${c.broken}}`],
      );
      const expected = stepBlight({
        prev: c.prev,
        seedHex: seed,
        hour: 499_200 + i,
        cleansed: c.cleansed,
        heartCells: c.hearts,
        brokenHeartCells: c.broken,
      });
      const got = Uint8Array.from(res.rows[0]?.g ?? []);
      expect(Array.from(got), `case ${i}`).toEqual(Array.from(expected));
      const count = blightedCount(got);
      expect(count).toBeGreaterThanOrEqual(bounds.min);
      expect(count).toBeLessThanOrEqual(bounds.max);
    }

    const hearts = await db.query<{ h: number[] }>(
      "select public.blight_place_hearts($1::smallint[], $2) as h",
      [pgArray(dense), seed],
    );
    expect(hearts.rows[0]?.h).toEqual(placeHearts(dense, seed));
  });

  it("steps into the weekly surge (ADR-0281) exactly like the shared spec", async () => {
    const seed = "0f1e2d3c4b5a69788796a5b4c3d2e1f0";
    // Week hours 120..143 are the surge; ask for those hours of this week.
    const weekStartHour = WEEK_START / HOUR_MS - ((WEEK_START / HOUR_MS) % WEEK_HOURS);
    const pct = await db.query<{ p: number }>(
      "select public.blight_surge_pct($1::bigint) as p",
      [weekStartHour + 130],
    );
    expect(pct.rows[0]?.p).toBe(160);
    const quiet = await db.query<{ p: number }>(
      "select public.blight_surge_pct($1::bigint) as p",
      [weekStartHour + 119],
    );
    expect(quiet.rows[0]?.p).toBe(100);

    const land = blightCells().land;
    const sparse = emptyBlightGrid();
    for (const cell of land.slice(100, 105)) sparse[cell] = 1;
    for (const hour of [499_258, 499_259, 499_280]) {
      const res = await db.query<{ g: number[] }>(
        "select public.blight_step($1::smallint[], $2, $3::bigint, $4::int[], $5::int[], $6::int[]) as g",
        [pgArray(sparse), seed, hour, "{}", "{}", "{}"],
      );
      const expected = stepBlight({
        prev: sparse,
        seedHex: seed,
        hour,
        cleansed: [],
        heartCells: [],
        brokenHeartCells: [],
      });
      expect(Array.from(Uint8Array.from(res.rows[0]?.g ?? [])), `hour ${hour}`).toEqual(
        Array.from(expected),
      );
    }
  });

  it("world_tick moves the Blight exactly as the shared spec does, hour after hour", async () => {
    let prev: PulseRow | null = null;
    for (let h = 0; h < 30; h++) {
      const now = WEEK_START + h * HOUR_MS;
      if (prev && h % 5 === 2) {
        // Players fully cleanse a cell between pulses.
        const cell = plainBlightedCell(prev);
        await db.query(
          "insert into public.blight_cell_points (cell, points, updated_at) values ($1, 3, $2)",
          [cell, iso(now - 1000)],
        );
      }
      if (prev && h === 20) {
        // A heart breaks.
        await db.query(
          "update public.blight_hearts set hp = 0, defeated_at = $1 where id = (select min(id) from public.blight_hearts)",
          [iso(now - 1000)],
        );
      }
      const cleansed = await cellsWhere(
        db,
        "select cell from public.blight_cell_points where points >= 3 order by cell",
      );
      const hearts = await cellsWhere(
        db,
        "select cell from public.blight_hearts where week = 2974 and defeated_at is null order by id",
      );
      const broken = await cellsWhere(
        db,
        "select cell from public.blight_hearts where defeated_at is not null and not cleared order by id",
      );
      const pulse = await tick(db, now);
      const expected = stepBlight({
        prev: prev ? decodeBlightGrid(prev.state.blight.grid) : null,
        seedHex: pulse.seed,
        hour: pulse.hour,
        cleansed,
        heartCells: hearts,
        brokenHeartCells: broken,
      });
      expect(pulse.state.blight.grid, `hour ${h}`).toBe(encodeBlightGrid(expected));
      expect(pulse.state.blight.cells).toBe(blightedCount(expected));
      expect(pulse.state.blight.week).toBe(Math.floor(pulse.hour / WEEK_HOURS));
      if (h === 0) {
        expect(pulse.state.blight.hearts.map((x) => x.cell)).toEqual(
          placeHearts(expected, pulse.seed),
        );
      }
      for (const cell of cleansed) {
        expect(expected[cell]).toBe(0);
      }
      for (const heart of pulse.state.blight.hearts.filter((x) => x.hp > 0)) {
        expect(expected[heart.cell]).toBe(1);
      }
      if (h === 20) {
        expect(broken.length).toBe(1);
        expect(expected[broken[0] as number]).toBe(0);
      }
      prev = pulse;
    }
    const points = await db.query<{ n: number }>(
      "select count(*)::int as n from public.blight_cell_points",
    );
    expect(points.rows[0]?.n).toBe(0);
    const size = await db.query<{ n: number }>(
      "select max(octet_length(state::text))::int as n from public.world_pulses",
    );
    expect(size.rows[0]?.n).toBeLessThan(1024);
  });

  it("places 1-3 spaced hearts on Blighted cells each week, with HP scaled by active players", async () => {
    const first = await tick(db, WEEK_START);
    const hearts = first.state.blight.hearts;
    expect(hearts.length).toBeGreaterThanOrEqual(1);
    expect(hearts.length).toBeLessThanOrEqual(3);
    const grid = decodeBlightGrid(first.state.blight.grid) as BlightGrid;
    for (const heart of hearts) {
      expect(grid[heart.cell]).toBe(1);
      // 3 active players x 20 HP is under the floor.
      expect(heart.maxHp).toBe(BLIGHT.heartMinHp);
      expect(heart.hp).toBe(heart.maxHp);
    }
    for (const a of hearts) {
      for (const b of hearts) {
        if (a !== b)
          expect(cellDistanceSq(a.cell, b.cell)).toBeGreaterThanOrEqual(BLIGHT.heartSpacingSq);
      }
    }
    const later = await tick(db, WEEK_START + 5 * HOUR_MS);
    expect(later.state.blight.hearts.map((h) => h.id)).toEqual(hearts.map((h) => h.id));

    const nextWeek = await tick(db, WEEK_START + WEEK_HOURS * HOUR_MS);
    expect(nextWeek.state.blight.week).toBe(first.state.blight.week + 1);
    expect(nextWeek.state.blight.hearts.length).toBeGreaterThanOrEqual(1);
    expect(nextWeek.state.blight.hearts.every((h) => !hearts.some((o) => o.id === h.id))).toBe(
      true,
    );
  });

  it("cleanses cells: rules, energy, points to clear, contributions", async () => {
    const pulse = await tick(db, WEEK_START);
    const cell = plainBlightedCell(pulse);
    const heartCell = pulse.state.blight.hearts[0]?.cell as number;
    const sea = 0;
    const t = WEEK_START + 60_000;

    expect(
      (await cleanse(db, { user: "44444444-4444-4444-8444-444444444444", cell, now: t })).outcome,
    ).toBe("profile_missing");
    expect((await cleanse(db, { user: USER_A, cell: sea, now: t })).outcome).toBe("not_blighted");
    expect((await cleanse(db, { user: USER_A, cell: heartCell, now: t })).outcome).toBe(
      "heart_cell",
    );

    const first = await cleanse(db, { user: USER_A, cell, now: t });
    expect(first).toMatchObject({ outcome: "cleansed", cell, points: 1, energy: 10 });
    // Three seconds between cleanses, per player.
    const fast = await cleanse(db, { user: USER_A, cell, now: t + 1000 });
    expect(fast.outcome).toBe("throttled");
    expect(new Date(fast.retry_at as string).getTime()).toBe(t + BLIGHT.cleanseIntervalMs);

    expect(await cleanse(db, { user: USER_B, cell, now: t + 1000 })).toMatchObject({ points: 2 });
    expect(await cleanse(db, { user: USER_A, cell, now: t + 4000 })).toMatchObject({
      points: 3,
      energy: 8,
    });
    // Fully cleansed: further cleanses are refused and cost nothing until the pulse clears it.
    const extra = await cleanse(db, { user: USER_C, cell, now: t + 5000 });
    expect(extra.outcome).toBe("cell_cleansing");
    const c = await db.query<{ energy: number }>(
      "select energy from public.profiles where id = $1",
      [USER_C],
    );
    expect(c.rows[0]?.energy).toBe(12);

    const rows = await db.query<{
      player_id: string;
      cleanses: number;
      cell_points: number;
      day_count: number;
    }>(
      "select player_id, cleanses, cell_points, day_count from public.blight_contributions order by player_id",
    );
    expect(rows.rows).toEqual([
      { player_id: USER_A, cleanses: 2, cell_points: 2, day_count: 2 },
      { player_id: USER_B, cleanses: 1, cell_points: 1, day_count: 1 },
    ]);

    const next = await tick(db, WEEK_START + HOUR_MS);
    expect((decodeBlightGrid(next.state.blight.grid) as BlightGrid)[cell]).toBe(0);
  });

  it("refuses without energy and stops at the daily cap", async () => {
    const pulse = await tick(db, WEEK_START);
    const heart = pulse.state.blight.hearts[0]?.id as number;
    const t = WEEK_START + 60_000;
    await setEnergy(db, USER_A, 1, t);
    const poor = await cleanse(db, { user: USER_A, heart, now: t });
    expect(poor).toMatchObject({ outcome: "insufficient_energy", energy: 1 });
    // A refusal records nothing, so no throttle either.
    await setEnergy(db, USER_A, 12, t);
    expect((await cleanse(db, { user: USER_A, heart, now: t + 10, cap: 2 })).outcome).toBe(
      "struck",
    );
    expect((await cleanse(db, { user: USER_A, heart, now: t + 5000, cap: 2 })).outcome).toBe(
      "struck",
    );
    expect((await cleanse(db, { user: USER_A, heart, now: t + 10_000, cap: 2 })).outcome).toBe(
      "daily_cap",
    );
    // A new UTC day resets the count.
    expect(
      (await cleanse(db, { user: USER_A, heart, now: t + 24 * HOUR_MS, cap: 2 })).outcome,
    ).toBe("struck");
  });

  it("keeps heart HP exact across players and rewards every contributor when it breaks", async () => {
    const pulse = await tick(db, WEEK_START);
    const heart = pulse.state.blight.hearts[0] as PulseBlightRow["hearts"][number];
    expect(heart.maxHp).toBe(300);
    const t = WEEK_START + 60_000;
    const damage = 120;

    const a1 = await cleanse(db, { user: USER_A, heart: heart.id, now: t, damage });
    expect(a1).toMatchObject({ outcome: "struck", damage: 120, rewarded: 0 });
    expect((a1.heart as { hp: number }).hp).toBe(180);
    const b1 = await cleanse(db, { user: USER_B, heart: heart.id, now: t + 10, damage });
    expect((b1.heart as { hp: number }).hp).toBe(60);
    await setEnergy(db, USER_A, 4, t);
    // The last strike only deals what is left, and breaks the heart.
    const a2 = await cleanse(db, { user: USER_A, heart: heart.id, now: t + 5000, damage });
    expect(a2).toMatchObject({ outcome: "struck", damage: 60, rewarded: 2 });
    expect((a2.heart as { hp: number; defeated_at: string | null }).hp).toBe(0);
    expect((a2.heart as { defeated_at: string | null }).defeated_at).not.toBeNull();
    // Reward: full energy for the breaker too.
    expect(a2.energy).toBe(12);

    const contributions = await db.query<{
      player_id: string;
      damage: number;
      strikes: number;
      rewarded: boolean;
    }>(
      "select player_id, damage, strikes, rewarded from public.blight_heart_contributions where heart_id = $1 order by player_id",
      [heart.id],
    );
    expect(contributions.rows).toEqual([
      { player_id: USER_A, damage: 180, strikes: 2, rewarded: true },
      { player_id: USER_B, damage: 120, strikes: 1, rewarded: true },
    ]);
    const total = contributions.rows.reduce((sum, row) => sum + row.damage, 0);
    expect(total).toBe(heart.maxHp);

    const eggs = await db.query<{ owner_id: string; species_id: string; domain: string }>(
      "select owner_id, species_id, domain from public.eggs order by owner_id",
    );
    const biome = (
      await db.query<{ biome: keyof typeof REWARDS }>(
        "select biome from public.blight_hearts where id = $1",
        [heart.id],
      )
    ).rows[0]?.biome as keyof typeof REWARDS;
    expect(eggs.rows).toEqual([
      { owner_id: USER_A, species_id: REWARDS[biome], domain: `blight:heart:${heart.id}` },
      { owner_id: USER_B, species_id: REWARDS[biome], domain: `blight:heart:${heart.id}` },
    ]);
    const energy = await db.query<{ id: string; energy: number }>(
      "select id, energy from public.profiles order by id",
    );
    expect(energy.rows).toEqual([
      { id: USER_A, energy: 12 },
      { id: USER_B, energy: 12 },
      { id: USER_C, energy: 12 },
    ]);
    const weekly = await db.query<{ player_id: string; heart_damage: number }>(
      "select player_id, heart_damage from public.blight_contributions order by player_id",
    );
    expect(weekly.rows).toEqual([
      { player_id: USER_A, heart_damage: 180 },
      { player_id: USER_B, heart_damage: 120 },
    ]);

    // A broken heart takes no more strikes and nobody is rewarded twice.
    expect((await cleanse(db, { user: USER_C, heart: heart.id, now: t + 9000 })).outcome).toBe(
      "heart_gone",
    );

    const status = await db.query<{
      s: { hearts: Array<Record<string, unknown>>; me: Record<string, number> };
    }>("select public.blight_status($1::uuid, $2::timestamptz) as s", [USER_A, iso(t + 9000)]);
    const mine = status.rows[0]?.s.hearts.find((h) => h.id === heart.id);
    expect(mine).toMatchObject({ hp: 0, my_damage: 180, rewarded: true, contributors: 2 });
    expect(status.rows[0]?.s.me).toMatchObject({ cleanses: 2, heart_damage: 180, cell_points: 0 });

    // The next pulse clears the heart's radius.
    const next = await tick(db, WEEK_START + HOUR_MS);
    const grid = decodeBlightGrid(next.state.blight.grid) as BlightGrid;
    expect(grid[heart.cell]).toBe(0);
    const r2 = BLIGHT.heartClearRadius ** 2;
    const nearby = blightCells().land.filter((c) => cellDistanceSq(c, heart.cell) <= r2);
    // Regrowth avoids cleared cells while anything else is available.
    expect(nearby.every((c) => grid[c] === 0)).toBe(true);
    const cleared = await db.query<{ cleared: boolean }>(
      "select cleared from public.blight_hearts where id = $1",
      [heart.id],
    );
    expect(cleared.rows[0]?.cleared).toBe(true);
    expect(next.state.blight.hearts.find((h) => h.id === heart.id)?.hp).toBe(0);
  });
});
