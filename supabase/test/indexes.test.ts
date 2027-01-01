import type { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createTestDb } from "./helpers";

// Query index audit (Backlog B-32, ADR-0455). Every table read in a hot path
// (the Worker's routes, the RPCs run per action and the hourly/daily crons) has
// an index whose leading columns match the filter order of that read. The test
// reads the catalog rather than timing queries, so it is deterministic on an
// empty database.

interface HotPath {
  /** The read this backs (route, RPC or cron). */
  query: string;
  table: string;
  /** The index must lead with these columns, in this order. */
  columns: readonly string[];
}

export const HOT_PATHS: readonly HotPath[] = [
  { query: "/me profile lookup (every route)", table: "profiles", columns: ["id"] },
  { query: "/me roster and camp XP", table: "creatures", columns: ["owner_id"] },
  { query: "KO recovery sweep and KO guard checks", table: "creatures", columns: ["ko_until"] },
  { query: "den decay and the den snapshot by tribe", table: "dens", columns: ["owner_tribe"] },
  {
    query: "den guards by den (snapshot, challenge, yield, tribe strength)",
    table: "den_guards",
    columns: ["den_domain"],
  },
  { query: "den guard post cap per player", table: "den_guards", columns: ["player_id"] },
  { query: "expired guards (72 h)", table: "den_guards", columns: ["posted_at"] },
  { query: "/me clutch and the egg list", table: "eggs", columns: ["owner_id"] },
  {
    query: "/dens/battle newest battle for a den",
    table: "battles",
    columns: ["den_domain", "created_at"],
  },
  {
    query: "challenge throttle by attacker",
    table: "battles",
    columns: ["attacker_id", "created_at"],
  },
  { query: "battle cleanup by age", table: "battles", columns: ["created_at"] },
  {
    query: "encounter attempt key (one per spawn)",
    table: "encounter_attempts",
    columns: ["player_id", "den_key", "slot_start"],
  },
  { query: "/me/dex list", table: "player_dex", columns: ["player_id", "species_id"] },
  {
    query: "dex tiers list (ADR-0165)",
    table: "player_dex_tiers",
    columns: ["player_id", "species_id"],
  },
  { query: "owned items", table: "player_items", columns: ["user_id", "item_id"] },
  {
    query: "trade replay lookup (request id)",
    table: "trades",
    columns: ["user_id", "request_id"],
  },
  { query: "activity Log own rows", table: "activity_events", columns: ["player_id", "id"] },
  { query: "activity Log world rows", table: "activity_events", columns: ["id"] },
  { query: "activity prune by age", table: "activity_events", columns: ["created_at"] },
  { query: "den yield once a day", table: "den_yield_runs", columns: ["day"] },
  { query: "biome control for a week", table: "biome_control", columns: ["week_start"] },
  {
    query: "forage once per site per day",
    table: "material_forages",
    columns: ["owner_id", "den_key", "day"],
  },
  {
    query: "forages today (daily cap)",
    table: "material_forages",
    columns: ["owner_id", "day"],
  },
  { query: "hourly event sync delete by source", table: "world_events", columns: ["source"] },
  { query: "event cleanup and the active window", table: "world_events", columns: ["ends_at"] },
  {
    query: "quest claim by slot",
    table: "quest_claims",
    columns: ["player_id", "period_kind", "period", "slot"],
  },
  { query: "quest cleanup by day", table: "quest_activity", columns: ["day"] },
  { query: "quest reroll cleanup by day", table: "quest_rerolls", columns: ["day"] },
  { query: "wild action day counter and cleanup", table: "wild_action_days", columns: ["day"] },
  { query: "rate limit hit", table: "rate_limit_windows", columns: ["key", "window_start"] },
  { query: "rate limit cleanup by window", table: "rate_limit_windows", columns: ["window_start"] },
  { query: "world pulse by hour", table: "world_pulses", columns: ["hour"] },
  { query: "clan list by tribe", table: "clans", columns: ["tribe_id"] },
  { query: "clan roster by clan", table: "clan_members", columns: ["clan_id"] },
  { query: "blight hearts of a week", table: "blight_hearts", columns: ["week"] },
];

/** The leading columns of one index definition (`CREATE INDEX ... (a, b) ...`). */
function leadingColumns(definition: string): string[] {
  const match = /USING \w+ \(([^)]*)\)/.exec(definition);
  if (!match?.[1]) {
    return [];
  }
  return match[1]
    .split(",")
    .map((part) => part.trim().replace(/\s+(ASC|DESC|nulls\b.*)$/i, "").replace(/"/g, ""));
}

describe("hot-path indexes (Backlog B-32, ADR-0455)", () => {
  let db: PGlite;
  let indexes: Map<string, string[]>;

  beforeEach(async () => {
    db = await createTestDb();
    const rows = await db.query<{ tablename: string; indexdef: string }>(
      "select tablename, indexdef from pg_indexes where schemaname = 'public'",
    );
    indexes = new Map();
    for (const row of rows.rows) {
      const list = indexes.get(row.tablename) ?? [];
      list.push(row.indexdef);
      indexes.set(row.tablename, list);
    }
  });

  afterEach(async () => {
    await db.close();
  });

  it("has an index whose leading columns match every hot-path filter", () => {
    const missing: string[] = [];
    for (const path of HOT_PATHS) {
      const defs = indexes.get(path.table) ?? [];
      const covered = defs.some((def) => {
        const cols = leadingColumns(def);
        return path.columns.every((col, i) => cols[i] === col);
      });
      if (!covered) {
        missing.push(`${path.table} (${path.columns.join(", ")}) — ${path.query}`);
      }
    }
    expect(missing).toEqual([]);
  });

  it("keeps the four added indexes from the audit", async () => {
    const added = [
      ["world_events", "world_events_source_idx"],
      ["world_events", "world_events_ends_idx"],
      ["quest_rerolls", "quest_rerolls_day_idx"],
      ["activity_events", "activity_events_world_idx"],
    ] as const;
    for (const [table, name] of added) {
      expect(indexes.get(table)?.some((def) => def.includes(` ${name} `)), `${table}.${name}`).toBe(
        true,
      );
    }
  });
});
