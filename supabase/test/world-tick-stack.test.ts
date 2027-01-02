import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { PGlite } from "@electric-sql/pglite";
import { chainedBlockSeed, type WorldPulse } from "@wildweb/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createTestDb } from "./helpers";

// The world_tick recreation stack: 0074 (chained weather forecast seeds,
// ADR-0220) -> 0128 (C7 village prosperity) -> 0135 (C10 festivals).
// Every later migration that recreates world_tick must carry every earlier
// delta, or applying it silently reverts the earlier step. 0128 as first
// written recreated the tick from 0064 and dropped the 0074 seed chain;
// these tests pin the stack so that cannot happen again.

const HOUR_MS = 60 * 60 * 1000;
// 2027-01-01T12:00Z: the first hour of a weather block and a UTC day.
const BASE = Date.UTC(2027, 0, 1, 12);
const iso = (ms: number) => new Date(ms).toISOString();

const migrationsDir = fileURLToPath(new URL("../migrations/", import.meta.url));

async function tick(db: PGlite, atMs: number): Promise<WorldPulse> {
  const res = await db.query<{ pulse: WorldPulse | null }>(
    "select public.world_tick($1::timestamptz) as pulse",
    [iso(atMs)],
  );
  const pulse = res.rows[0]?.pulse;
  if (!pulse) throw new Error("expected a pulse");
  return pulse;
}

describe("world_tick stack (0074 -> 0128 -> 0135 -> 0156)", () => {
  let db: PGlite;

  beforeEach(async () => {
    db = await createTestDb();
  });

  afterEach(async () => {
    await db.close();
  });

  it("keeps the 0074 forecast seed chain after 0128 is applied", async () => {
    const first = await tick(db, BASE);
    const nextBlock = await tick(db, BASE + 3 * HOUR_MS);
    expect(nextBlock.state.weather.block).toBe(first.state.weather.block + 1);
    expect(nextBlock.state.weather.seed).toBe(chainedBlockSeed(first.state.weather.seed));
    expect(nextBlock.state.weather.prev).toBe(first.state.weather.seed);
  });

  it("runs the village prosperity step in the same tick", async () => {
    const res = await db.query<{ def: string }>(
      "select pg_get_functiondef('public.world_tick(timestamptz)'::regprocedure) as def",
    );
    const def = res.rows[0]?.def ?? "";
    expect(def).toContain("wildweb:wxblock:v1:");
    expect(def).toContain("village_tick");
  });

  it("the last migration recreating world_tick carries every earlier delta", async () => {
    const files = (await readdir(migrationsDir)).filter((f) => f.endsWith(".sql")).sort();
    const recreations: Array<{ file: string; sql: string }> = [];
    for (const file of files) {
      const sql = await readFile(join(migrationsDir, file), "utf8");
      if (/create or replace function (public\.)?world_tick/i.test(sql)) {
        recreations.push({ file, sql });
      }
    }
    expect(recreations.length).toBeGreaterThan(0);
    const last = recreations[recreations.length - 1];
    if (!last) throw new Error("expected a world_tick recreation");
    // 0074's chained forecast seeds survive every later recreation.
    expect(last.sql, `${last.file} must keep the 0074 wxblock seed chain`).toContain(
      "wildweb:wxblock:v1:",
    );
    // Once 0128 is in the tree, the last recreation must keep village_tick.
    if (files.some((f) => f.startsWith("0128_"))) {
      expect(last.sql, `${last.file} must keep the 0128 village_tick step`).toContain(
        "village_tick",
      );
    }
    // Once 0135 is in the tree, the last recreation (0135 itself, or a later
    // one such as 0156 season points) must carry all three: 0074 seed chain
    // + 0128 village_tick + the 0135 festivals publish.
    if (files.some((f) => f.startsWith("0135_"))) {
      expect(last.sql, `${last.file} must publish state.festivals`).toContain("festivals");
    }
  });
});
