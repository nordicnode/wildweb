import type { PGlite } from "@electric-sql/pglite";
import {
  blightCells,
  encodeBlightGrid,
  herdHomeBiomes,
  MIGRATORY_SPECIES,
  type PulseMigration,
  stepHerds,
  WORLD_BIOMES,
} from "@wildweb/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createTestDb } from "./helpers";

// Migration 0064 (ADR-0185): herd migrations and the Chronicle.

const HOUR_MS = 60 * 60 * 1000;
// 2027-01-06T12:00Z, a Wednesday inside a quest week.
const BASE = Date.UTC(2027, 0, 6, 12);
const WEEK_SEED = "0123456789abcdef0123456789abcdef";
const iso = (ms: number) => new Date(ms).toISOString();

async function rpc<T>(db: PGlite, sql: string, params: unknown[]): Promise<T> {
  const res = await db.query<{ result: T }>(sql, params);
  return res.rows[0]?.result as T;
}

async function tick(db: PGlite, atMs: number) {
  const res = await db.query<{ pulse: { hour: number; state: Record<string, unknown> } }>(
    "select public.world_tick($1::timestamptz) as pulse",
    [iso(atMs)],
  );
  return res.rows[0]?.pulse;
}

/** Blighted land cells per biome for a grid, the same count the SQL decodes. */
function blightByBiome(grid: Uint8Array): Partial<Record<string, number>> {
  const cells = blightCells();
  const out: Record<string, number> = {};
  for (const cell of cells.land) {
    if (grid[cell]) {
      const biome = WORLD_BIOMES[cells.biome[cell] as number] as string;
      out[biome] = (out[biome] ?? 0) + 1;
    }
  }
  return out;
}

function firstLandCell(biome: string): number {
  const cells = blightCells();
  const index = WORLD_BIOMES.indexOf(biome as (typeof WORLD_BIOMES)[number]);
  return cells.land.find((cell) => cells.biome[cell] === index) as number;
}

describe("0064 herds and Chronicle (ADR-0185)", () => {
  let db: PGlite;

  beforeEach(async () => {
    db = await createTestDb();
  });

  afterEach(async () => {
    await db.close();
  });

  it("herd_tick matches the shared stepHerds reference", async () => {
    const grid = new Uint8Array(2560);
    grid[firstLandCell("swamp")] = 1;
    grid[firstLandCell("swamp")] = 1;
    const blight = { grid: encodeBlightGrid(grid), cells: 1, week: 0, hearts: [] };
    const abundance = { swamp: { bognewt: 250, bognewt2: 900 } };
    const prev: PulseMigration[] = [
      { species: "glowmoth", from: "caverns", to: "reef", until: BASE + 1000 },
    ];

    const sql = await rpc<PulseMigration[]>(
      db,
      "select public.herd_tick($1::jsonb, $2::jsonb, $3::jsonb, $4, $5::timestamptz) as result",
      [
        JSON.stringify(prev),
        JSON.stringify(abundance),
        JSON.stringify(blight),
        WEEK_SEED,
        iso(BASE),
      ],
    );
    const ts = stepHerds({
      prev,
      abundance: { swamp: { bognewt: 250, bognewt2: 900 } },
      blightByBiome: blightByBiome(grid),
      weekSeed: WEEK_SEED,
      now: BASE,
    });
    expect(sql).toEqual(ts);
    // The thinned swamp bognewt crossed to the reef; the plentiful one stayed.
    expect(sql.find((m) => m.species === "bognewt")).toMatchObject({
      from: "swamp",
      to: "reef",
    });
    expect(sql.some((m) => m.species === "bognewt2")).toBe(false);
  });

  it("walks biomes in BIOME_ORDER and species in plain code order, like the shared step", async () => {
    const grid = new Uint8Array(2560);
    grid[firstLandCell("swamp")] = 1;
    grid[firstLandCell("bazaar")] = 1;
    const blight = { grid: encodeBlightGrid(grid), cells: 2, week: 0, hearts: [] };
    const abundance = { bazaar: { bognewt: 250 }, swamp: { bognewt: 250 } };
    const sql = await rpc<PulseMigration[]>(
      db,
      "select public.herd_tick($1::jsonb, $2::jsonb, $3::jsonb, $4, $5::timestamptz) as result",
      ["[]", JSON.stringify(abundance), JSON.stringify(blight), WEEK_SEED, iso(BASE)],
    );
    const ts = stepHerds({
      prev: [],
      abundance,
      blightByBiome: blightByBiome(grid),
      weekSeed: WEEK_SEED,
      now: BASE,
    });
    expect(sql).toEqual(ts);
    // Bognewt is thinned in two biomes; swamp comes first in BIOME_ORDER (not
    // alphabetically), so that is the one that crosses.
    expect(sql.find((m) => m.species === "bognewt")).toMatchObject({
      from: "swamp",
      to: "reef",
    });
  });

  it("only routes a migratory herd out of a biome whose table holds its species", async () => {
    const sql = await rpc<PulseMigration[]>(
      db,
      "select public.herd_tick($1::jsonb, $2::jsonb, $3::jsonb, $4, $5::timestamptz) as result",
      ["[]", "{}", "{}", WEEK_SEED, iso(BASE)],
    );
    const ts = stepHerds({
      prev: [],
      abundance: {},
      blightByBiome: {},
      weekSeed: WEEK_SEED,
      now: BASE,
    });
    expect(sql).toEqual(ts);
    for (const m of sql) {
      expect(m.from).not.toBe(m.to);
    }
  });

  it("keeps herd_tick's home biomes identical to herdHomeBiomes for every weekly species", async () => {
    const seeds = [
      WEEK_SEED,
      "00000000000000000000000000000000",
      "ffffffffffffffffffffffffffffffff",
      "1234567890abcdef1234567890abcdef",
      "a1b2c3d4e5f60718293a4b5c6d7e8f90",
      "0f1e2d3c4b5a69788796a5b4c3d2e1f0",
      "5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a",
      "c0ffee00c0ffee00c0ffee00c0ffee00",
    ];
    for (const seed of seeds) {
      const sql = await rpc<PulseMigration[]>(
        db,
        "select public.herd_tick($1::jsonb, $2::jsonb, $3::jsonb, $4, $5::timestamptz) as result",
        ["[]", "{}", "{}", seed, iso(BASE)],
      );
      for (const species of MIGRATORY_SPECIES) {
        const move = sql.find((m) => m.species === species);
        expect(move).toBeDefined();
        expect(herdHomeBiomes(species)).toContain(move?.from);
        expect(move?.from).not.toBe(move?.to);
      }
      // And the whole hourly step still equals the shared reference.
      expect(sql).toEqual(
        stepHerds({
          prev: [],
          abundance: {},
          blightByBiome: {},
          weekSeed: seed,
          now: BASE,
        }),
      );
    }
  });

  it("world_tick writes the three weekly herds once and chronicles their arrival", async () => {
    const pulse = await tick(db, BASE);
    const migrations = (pulse?.state.migrations ?? []) as PulseMigration[];
    expect(migrations.map((m) => m.species)).toEqual([
      "canopy-howler",
      "glowmoth",
      "highland-ibex",
    ]);
    for (const m of migrations) {
      expect(m.from).not.toBe(m.to);
      expect(m.until).toBeGreaterThan(BASE);
    }
    const herdRows = await db.query<{ kind: string; text: string; biome: string }>(
      "select kind, text, biome from public.chronicle order by id",
    );
    expect(herdRows.rows).toHaveLength(3);
    expect(herdRows.rows.every((row) => row.kind === "herd")).toBe(true);
    expect(herdRows.rows[0]?.text).toMatch(/^A herd of .+ is crossing into the .+\.$/);

    // The next hour keeps the same herds and does not repeat the Chronicle lines.
    const next = await tick(db, BASE + HOUR_MS);
    expect((next?.state.migrations ?? []) as PulseMigration[]).toHaveLength(3);
    const after = await db.query<{ n: number }>("select count(*)::int as n from public.chronicle");
    expect(after.rows[0]?.n).toBe(3);
  });

  it("chronicle_add validates its input and chronicle_page paginates newest first", async () => {
    const id = await rpc<number>(
      db,
      "select public.chronicle_add('herd', 'A herd of Glowmoths is crossing into the Reef.', 'reef', null, $1::timestamptz) as result",
      [iso(BASE)],
    );
    expect(Number(id)).toBeGreaterThan(0);
    await expect(
      rpc(db, "select public.chronicle_add('bogus', 'x', null, null, $1::timestamptz) as result", [
        iso(BASE),
      ]),
    ).rejects.toThrow(/unknown chronicle kind/i);
    await expect(
      rpc(db, "select public.chronicle_add('herd', '', null, null, $1::timestamptz) as result", [
        iso(BASE),
      ]),
    ).rejects.toThrow(/chronicle text/i);
    await expect(
      rpc(
        db,
        "select public.chronicle_add('herd', 'Look at https://example.com and grab it.', null, null, $1::timestamptz) as result",
        [iso(BASE)],
      ),
    ).rejects.toThrow(/link or a domain/i);
    await expect(
      rpc(
        db,
        "select public.chronicle_add('herd', 'A den at quiet-heron.birding-forum.org fell.', null, null, $1::timestamptz) as result",
        [iso(BASE)],
      ),
    ).rejects.toThrow(/link or a domain/i);

    for (let i = 0; i < 24; i++) {
      await rpc(
        db,
        "select public.chronicle_add('den_flip', $1, 'swamp', 'mossborn', $2::timestamptz) as result",
        [`Mossborn took a Swamp den #${i}.`, iso(BASE + (i + 1) * 1000)],
      );
    }
    const first = await rpc<Array<{ id: number; kind: string; text: string }>>(
      db,
      "select public.chronicle_page(0, 20) as result",
      [],
    );
    expect(first).toHaveLength(20);
    expect(first[0]?.id).toBeGreaterThan(first[19]?.id as number);
    const oldest = first[first.length - 1]?.id as number;
    const rest = await rpc<Array<{ id: number }>>(
      db,
      "select public.chronicle_page($1, 20) as result",
      [oldest],
    );
    expect(rest).toHaveLength(5);
    expect(rest.every((row) => row.id < oldest)).toBe(true);
  });

  it("stores no den key or domain in any Chronicle line", async () => {
    await tick(db, BASE);
    await rpc(
      db,
      "select public.chronicle_add('heart_broken', 'A Blight Heart in the Swamp broke.', 'swamp', null, $1::timestamptz) as result",
      [iso(BASE)],
    );
    const rows = await db.query<{ text: string }>("select text from public.chronicle");
    for (const row of rows.rows) {
      expect(row.text).not.toContain("http");
      expect(row.text).not.toContain("wilds:");
      expect(row.text).not.toContain(".com");
    }
  });
});
