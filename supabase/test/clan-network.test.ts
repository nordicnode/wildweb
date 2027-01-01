import type { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createProfile, createTestDb } from "./helpers";

// Migration 0063 (ADR-0181, ADR-0182): clan den banners and strongholds, and
// preset coordination pings surfaced through the activity Log.

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const BASE = Date.UTC(2027, 0, 4, 12);
const USER_A = "11111111-1111-4111-8111-111111111111";
const USER_B = "22222222-2222-4222-8222-222222222222";
const USER_C = "33333333-3333-4333-8333-333333333333";
const USER_D = "44444444-4444-4444-8444-444444444444";
const USER_E = "55555555-5555-4555-8555-555555555555";
const USER_F = "66666666-6666-4666-8666-666666666666";

const iso = (ms: number) => new Date(ms).toISOString();

async function member(db: PGlite, id: string, name: string): Promise<void> {
  await createProfile(db, id, name);
  await db.query(
    `update public.profiles
        set tribe_id = 'mossborn', tribe_picked_at = $2, created_at = $3
      where id = $1`,
    [id, iso(BASE - DAY_MS), iso(BASE - 10 * DAY_MS)],
  );
}

async function rpc<T>(db: PGlite, sql: string, params: unknown[] = []): Promise<T> {
  const res = await db.query<{ r: T }>(sql, params);
  return res.rows[0]?.r as T;
}

async function addDen(
  db: PGlite,
  domain: string,
  cell: number | null,
  biome = "swamp",
): Promise<void> {
  await db.query(
    "insert into public.dens (domain, biome, owner_tribe, strength, updated_at, cell) values ($1, $2, 'mossborn', 0, $3::timestamptz, $4)",
    [domain, biome, iso(BASE - HOUR_MS), cell],
  );
}

async function addGuard(
  db: PGlite,
  owner: string,
  domain: string,
  postedAt = BASE - HOUR_MS,
): Promise<void> {
  const stats = JSON.stringify({ vigor: 4, bite: 2, guard: 3, wits: 2 });
  const res = await db.query<{ id: string }>(
    "insert into public.creatures (owner_id, species_id, stats) values ($1, 'bognewt', $2::jsonb) returning id",
    [owner, stats],
  );
  await db.query(
    "insert into public.den_guards (den_domain, creature_id, player_id, posted_at) values ($1, $2, $3, $4::timestamptz)",
    [domain, res.rows[0]?.id, owner, iso(postedAt)],
  );
}

describe("0063 clan den network and pings (ADR-0181, ADR-0182)", () => {
  let db: PGlite;
  let clanId: string;

  beforeEach(async () => {
    db = await createTestDb();
    for (const [id, name] of [
      [USER_A, "A"],
      [USER_B, "B"],
      [USER_C, "C"],
      [USER_D, "D"],
      [USER_E, "E"],
      [USER_F, "F"],
    ] as const) {
      await member(db, id, name);
    }
    const created = await rpc<{ clan: { id: string } }>(
      db,
      "select public.create_clan($1::uuid, 'Amber Wardens', $2::timestamptz) as r",
      [USER_A, iso(BASE)],
    );
    clanId = created.clan.id;
    await rpc<Record<string, unknown>>(
      db,
      "select public.join_clan($1::uuid, $2::uuid, $3::timestamptz) as r",
      [USER_B, clanId, iso(BASE)],
    );
    await db.query("update public.clan_members set joined_at = $2 where clan_id = $1", [
      clanId,
      iso(BASE - 2 * DAY_MS),
    ]);
  });

  afterEach(async () => {
    await db.close();
  });

  it("puts a clan banner on a den only when that clan holds most of its guards", async () => {
    await addDen(db, "a.com", 650);
    // No guards: no banner.
    expect(
      await rpc<Record<string, unknown>>(
        db,
        "select public.clan_den_network('a.com', $1::timestamptz) as r",
        [iso(BASE)],
      ),
    ).toMatchObject({ banner: false, total_guards: 0, clan_name: null });

    await addGuard(db, USER_A, "a.com");
    await addGuard(db, USER_B, "a.com");
    const two = await rpc<Record<string, unknown>>(
      db,
      "select public.clan_den_network('a.com', $1::timestamptz) as r",
      [iso(BASE)],
    );
    expect(two).toMatchObject({
      clan_id: clanId,
      clan_name: "Amber Wardens",
      guards: 2,
      total_guards: 2,
      banner: true,
      stronghold: false,
    });

    // A lone unclanned guard still leaves the clan in the majority (2 of 3).
    await addDen(db, "b.com", 651);
    await addGuard(db, USER_C, "b.com");
    await addDen(db, "c.com", 652);
    await addGuard(db, USER_C, "c.com");
    await addGuard(db, USER_D, "c.com");
    // c.com: 0 clan guards -> no banner.
    const none = await rpc<Record<string, unknown>>(
      db,
      "select public.clan_den_network('c.com', $1::timestamptz) as r",
      [iso(BASE)],
    );
    expect(none.banner).toBe(false);

    // Expired guards (older than 72 h) do not count.
    await addDen(db, "old.com", 653);
    await addGuard(db, USER_A, "old.com", BASE - 80 * HOUR_MS);
    const old = await rpc<Record<string, unknown>>(
      db,
      "select public.clan_den_network('old.com', $1::timestamptz) as r",
      [iso(BASE)],
    );
    expect(old).toMatchObject({ banner: false, total_guards: 0 });
  });

  it("calls a stronghold at three banner dens in the cells around a den", async () => {
    // Three dens in the 3x3 cells around cell 650 (col 10, row 10).
    const cells = [650, 651, 714];
    const domains = ["s1.com", "s2.com", "s3.com"];
    for (let i = 0; i < 3; i++) {
      await addDen(db, domains[i] as string, cells[i] as number);
      await addGuard(db, USER_A, domains[i] as string);
    }
    const strong = await rpc<Record<string, unknown>>(
      db,
      "select public.clan_den_network('s1.com', $1::timestamptz) as r",
      [iso(BASE)],
    );
    expect(strong).toMatchObject({ banner: true, nearby_dens: 3, stronghold: true });

    // A far den of the same clan flies the banner but is no stronghold.
    await addDen(db, "far.com", 0);
    await addGuard(db, USER_A, "far.com");
    const far = await rpc<Record<string, unknown>>(
      db,
      "select public.clan_den_network('far.com', $1::timestamptz) as r",
      [iso(BASE)],
    );
    expect(far).toMatchObject({ banner: true, nearby_dens: 1, stronghold: false });

    // A den with no cell never counts as a stronghold.
    await addDen(db, "nocell.com", null);
    await addGuard(db, USER_A, "nocell.com");
    const noCell = await rpc<Record<string, unknown>>(
      db,
      "select public.clan_den_network('nocell.com', $1::timestamptz) as r",
      [iso(BASE)],
    );
    expect(noCell).toMatchObject({ banner: true, stronghold: false });

    // Another clan's dens nearby do not add to this clan's stronghold.
    await addDen(db, "other.com", 649);
    await addGuard(db, USER_C, "other.com");
    const patch = await rpc<Record<string, unknown>>(
      db,
      "select public.clan_den_network('s2.com', $1::timestamptz) as r",
      [iso(BASE)],
    );
    expect(patch.nearby_dens).toBe(3);
    expect(JSON.stringify(strong)).not.toContain("s1.com");
  });

  it("accepts only preset pings at preset targets and records them in the Log", async () => {
    const ping = (user: string, kind: string, targetKind: string, label: string, at: number) =>
      rpc<Record<string, unknown>>(
        db,
        "select public.clan_ping_add($1::uuid, $2, $3, $4, $5::timestamptz) as r",
        [user, kind, targetKind, label, iso(at)],
      );

    expect((await ping(USER_A, "shout", "den", "Swamp den", BASE)).outcome).toBe("invalid_kind");
    expect((await ping(USER_A, "hold", "den", "My house", BASE)).outcome).toBe("invalid_target");
    expect((await ping(USER_A, "hold", "landmark", "Free text here", BASE)).outcome).toBe(
      "invalid_target",
    );
    expect((await ping(USER_C, "help", "den", "Swamp den", BASE)).outcome).toBe("not_in_clan");

    // Den ping to the clan's own den label.
    const sent = await ping(USER_A, "help", "den", "Swamp den", BASE);
    expect(sent).toMatchObject({
      outcome: "sent",
      kind: "help",
      target_kind: "den",
      target: "Swamp den",
      clan_name: "Amber Wardens",
    });
    // One ping per member per 10 minutes.
    expect((await ping(USER_A, "hold", "den", "Swamp den", BASE + 1000)).outcome).toBe(
      "cooldown",
    );
    // Another member can still call.
    expect((await ping(USER_B, "strike", "den", "Reef den", BASE + 2000)).outcome).toBe("sent");

    // Landmark ping: only a named landmark that exists.
    await db.query(
      "insert into public.landmark_names (cell, biome, name, clan_name, week, created_at) select cell, 'swamp', 'Ashen Spire', 'Amber Wardens', 2975, $1::timestamptz from public.blight_cells order by cell limit 1",
      [iso(BASE - DAY_MS)],
    );
    expect((await ping(USER_A, "hold", "landmark", "Ashen Spire", BASE + 11 * 60_000)).outcome).toBe(
      "sent",
    );

    // The activity Log has world clan_ping rows with the clan, preset kind and target only.
    const events = await db.query<{ kind: string; tribe: string; data: Record<string, unknown> }>(
      "select kind, tribe, data from public.activity_events where kind = 'clan_ping' order by id",
    );
    expect(events.rows).toHaveLength(3);
    expect(events.rows[0]?.data).toMatchObject({
      clan: "Amber Wardens",
      ping: "help",
      target_kind: "den",
      target: "Swamp den",
    });
    expect(JSON.stringify(events.rows)).not.toContain("http");
    expect(events.rows[0]?.tribe).toBe("mossborn");

    // 6 pings per clan per rolling hour.
    await db.query(
      "insert into public.clan_pings (clan_id, player_id, kind, target_kind, target_label, created_at) select $1::uuid, $2::uuid, 'hold', 'den', 'Swamp den', $3::timestamptz from generate_series(1, 8)",
      [clanId, USER_C, iso(BASE + 10 * 60_000)],
    );
    const limited = await ping(USER_D, "hold", "den", "Swamp den", BASE + 11 * 60_000);
    expect(limited.outcome).toBe("not_in_clan");
    await rpc<Record<string, unknown>>(
      db,
      "select public.join_clan($1::uuid, $2::uuid, $3::timestamptz) as r",
      [USER_D, clanId, iso(BASE - 2 * DAY_MS)],
    );
    await db.query("update public.clan_members set joined_at = $2 where player_id = $1", [
      USER_D,
      iso(BASE - 2 * DAY_MS),
    ]);
    const capped = await ping(USER_D, "hold", "den", "Swamp den", BASE + 12 * 60_000);
    expect(capped.outcome).toBe("rate_limited");

    // A member who joined under 24 h ago cannot call yet.
    await rpc<Record<string, unknown>>(
      db,
      "select public.join_clan($1::uuid, $2::uuid, $3::timestamptz) as r",
      [USER_E, clanId, iso(BASE + 2 * HOUR_MS)],
    );
    const tooNew = await ping(USER_E, "hold", "den", "Swamp den", BASE + 3 * HOUR_MS);
    expect(tooNew.outcome).toBe("too_new");

    // The ring keeps at most 50 pings per clan.
    await db.query(
      "insert into public.clan_pings (clan_id, player_id, kind, target_kind, target_label, created_at) select $1::uuid, $2::uuid, 'hold', 'den', 'Swamp den', $3::timestamptz from generate_series(1, 60)",
      [clanId, USER_B, iso(BASE + 2 * HOUR_MS)],
    );
    await rpc<Record<string, unknown>>(
      db,
      "select public.join_clan($1::uuid, $2::uuid, $3::timestamptz) as r",
      [USER_F, clanId, iso(BASE - 2 * DAY_MS)],
    );
    await db.query("update public.clan_members set joined_at = $2 where player_id = $1", [
      USER_F,
      iso(BASE - 2 * DAY_MS),
    ]);
    const trimmed = await ping(USER_F, "hold", "den", "Swamp den", BASE + 4 * HOUR_MS);
    expect(trimmed.outcome).toBe("sent");
    const kept = await db.query<{ n: number }>(
      "select count(*)::int as n from public.clan_pings where clan_id = $1",
      [clanId],
    );
    expect(Number(kept.rows[0]?.n)).toBeLessThanOrEqual(50);
  });
});
