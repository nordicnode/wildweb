import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createProfile, createTestDb, STATS } from "./helpers";

// The no-perma-death audit (Backlog B-24, ADR-0415): no code path deletes or
// loses a creature, and tending a KO'd creature matches ADR-0036 exactly.
//
// Part 1 reads the SQL and the Worker source and proves no statement removes a
// creature row. Part 2 walks a creature through every state the game can put
// it in (posted, KO'd, tended, recovered, sent home) and checks the row is
// still there and owned by the same player.

const USER_A = "11111111-1111-4111-8111-111111111111";
const HOUR = 60 * 60 * 1000;
const BASE = Date.UTC(2027, 0, 1, 12);
const at = (ms: number) => new Date(BASE + ms).toISOString();

const MIGRATIONS = join(__dirname, "..", "migrations");
const SERVER_SRC = join(__dirname, "..", "..", "server", "src");

function sourceFiles(dir: string, ext: string): Array<{ name: string; text: string }> {
  return readdirSync(dir)
    .filter((name) => name.endsWith(ext))
    .sort()
    .map((name) => ({ name, text: readFileSync(join(dir, name), "utf8") }));
}

/** Strips SQL line comments so prose about "never deleted" does not match. */
function stripSqlComments(text: string): string {
  return text
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("--"))
    .join("\n");
}

describe("no path deletes or loses a creature (ADR-0415)", () => {
  it("the only migration that removes a creature row is the explicit release (ADR-0167)", () => {
    const offenders = sourceFiles(MIGRATIONS, ".sql")
      .filter(({ text }) => {
        const sql = stripSqlComments(text);
        return (
          /\bdelete\s+from\s+(public\.)?creatures\b/i.test(sql) ||
          /\btruncate\b[^;]*\bcreatures\b/i.test(sql)
        );
      })
      .map(({ name }) => name);
    // 0054 is ADR-0167: the player chooses "release to the wild" for a
    // duplicate, with ownership, starter, posted and daily-cap guards.
    expect(offenders).toEqual(["0054_release_to_wild.sql"]);
  });

  it("no migration removes a whole profile either (the only cascade into creatures)", () => {
    // creatures.owner_id cascades from profiles, so deleting a profile would
    // take its creatures with it. Nothing in the schema does that.
    const offenders = sourceFiles(MIGRATIONS, ".sql")
      .filter(({ text }) => /\bdelete\s+from\s+(public\.)?profiles\b/i.test(stripSqlComments(text)))
      .map(({ name }) => name);
    expect(offenders).toEqual([]);
  });

  it("the Worker only removes a creature through the guarded release call", () => {
    const offenders = sourceFiles(SERVER_SRC, ".ts")
      .filter(({ text }) => {
        return (
          /from\(\s*["']creatures["']\s*\)[\s\S]{0,120}?\.delete\(/i.test(text) ||
          /\bdelete\s+from\s+(public\.)?creatures\b/i.test(text) ||
          /rpc\(\s*["'][a-z_]*delete[a-z_]*creature[a-z_]*["']/i.test(text)
        );
      })
      .map(({ name }) => name);
    expect(offenders).toEqual([]);
    // The one SQL call that can drop a row is release_creature, called from
    // the release route only.
    const releaseCalls = sourceFiles(SERVER_SRC, ".ts")
      .filter(({ text }) => /rpc[^(]*\(\s*["']release_creature["']/i.test(text))
      .map(({ name }) => name);
    expect(releaseCalls).toEqual(["supabase-repository.ts"]);
  });

  it("no route in the Worker responds to a creature removal (no DELETE /creatures route)", () => {
    const offenders = sourceFiles(SERVER_SRC, ".ts")
      .filter(({ text }) => /\.delete\(\s*["'][^"']*creatures/i.test(text))
      .map(({ name }) => name);
    expect(offenders).toEqual([]);
  });
});

describe("a creature survives every state the game puts it in (ADR-0415)", () => {
  let db: PGlite;

  beforeEach(async () => {
    db = await createTestDb();
  });

  afterEach(async () => {
    await db.close();
  });

  async function seed(): Promise<{ userId: string; creatureId: string }> {
    await createProfile(db, USER_A);
    await db.query(
      "update public.profiles set tribe_id = 'mossborn', energy_updated_at = $2 where id = $1",
      [USER_A, at(0)],
    );
    const res = await db.query<{ id: string }>(
      "insert into public.creatures (owner_id, species_id, stats) values ($1, 'bognewt', $2) returning id",
      [USER_A, STATS],
    );
    return { userId: USER_A, creatureId: res.rows[0]?.id as string };
  }

  async function count(): Promise<number> {
    const res = await db.query<{ n: number }>("select count(*)::int as n from public.creatures");
    return res.rows[0]?.n as number;
  }

  async function tend(creatureId: string, atMs: number) {
    const res = await db.query<{ result: { outcome: string; tends_left?: number } }>(
      "select public.tend_creature($1, $2, $3::timestamptz) as result",
      [USER_A, creatureId, at(atMs)],
    );
    return res.rows[0]?.result as { outcome: string; tends_left?: number };
  }

  it("keeps the row through posted, KO, four tends, recovery and back home", async () => {
    const { creatureId } = await seed();
    expect(await count()).toBe(1);

    // Posted as a guard on a den.
    await db.query(
      "insert into public.dens (domain, biome) values ('example.com', 'swamp') on conflict do nothing",
    );
    await db.query(
      "insert into public.den_guards (den_domain, creature_id, player_id) values ('example.com', $1, $2)",
      [creatureId, USER_A],
    );
    await db.query("update public.creatures set status = 'posted' where id = $1", [creatureId]);
    expect(await count()).toBe(1);

    // Knocked out.
    await db.query(
      "update public.creatures set status = 'ko', ko_until = $2, ko_tends = 0, last_tended_at = null where id = $1",
      [creatureId, at(8 * HOUR)],
    );
    expect(await count()).toBe(1);

    // Four tends, an hour apart, each accepted and each cutting 30 minutes.
    for (let i = 0; i < 4; i++) {
      const res = await tend(creatureId, i * HOUR);
      expect(res.outcome).toBe("tended");
    }
    const afterTend = await db.query<{ status: string; ko_until: Date | string; ko_tends: number }>(
      "select status, ko_until, ko_tends from public.creatures where id = $1",
      [creatureId],
    );
    expect(afterTend.rows[0]?.ko_tends).toBe(4);
    // 8h KO - 4 x 30m = 6h after the first KO; the last tend at 3h leaves 3h.
    expect(new Date(afterTend.rows[0]?.ko_until as string).getTime()).toBe(BASE + 6 * HOUR);
    expect(await count()).toBe(1);

    // A fifth tend is refused without touching the row.
    const fifth = await tend(creatureId, 4 * HOUR);
    expect(fifth.outcome).not.toBe("tended");
    expect(await count()).toBe(1);

    // The KO ends: the creature is home and still the same row, same owner.
    await db.query(
      "update public.creatures set status = 'home' where id = $1 and ko_until <= $2::timestamptz",
      [creatureId, at(6 * HOUR)],
    );
    const home = await db.query<{ status: string; owner_id: string }>(
      "select status, owner_id from public.creatures where id = $1",
      [creatureId],
    );
    expect(home.rows[0]).toEqual({ status: "home", owner_id: USER_A });
    expect(await count()).toBe(1);
  });

  it("a KO'd last creature still leaves the row there to recover on its own", async () => {
    const { creatureId } = await seed();
    await db.query("update public.creatures set status = 'ko', ko_until = $2 where id = $1", [
      creatureId,
      at(8 * HOUR),
    ]);
    // No tend at all: the row is untouched and still recovering.
    const row = await db.query<{ status: string; ko_until: Date | string }>(
      "select status, ko_until from public.creatures where id = $1",
      [creatureId],
    );
    expect(row.rows[0]?.status).toBe("ko");
    expect(new Date(row.rows[0]?.ko_until as string).getTime()).toBe(BASE + 8 * HOUR);
    expect(await count()).toBe(1);
  });
});
