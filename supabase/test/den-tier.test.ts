import type { PGlite } from "@electric-sql/pglite";
import { DEN_DECAY_MS, denStrengthAt, denTierAt } from "@wildweb/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createProfile, createTestDb } from "./helpers";

// Migration 0020 (ADR-0104): den_snapshot carries a strength tier 0-3 computed
// from the effective strength at p_now. The SQL thresholds must agree with the
// shared denTierAt/denStrengthAt maths.

const USER = "11111111-1111-4111-8111-111111111111";
const T0 = Date.UTC(2027, 0, 1, 12);
const HOUR_MS = 3_600_000;
const at = (ms: number) => new Date(ms).toISOString();

async function addCreature(db: PGlite, guardStat: number): Promise<string> {
  const stats = JSON.stringify({ vigor: 4, bite: 2, guard: guardStat, wits: 2 });
  const res = await db.query<{ id: string }>(
    "insert into public.creatures (owner_id, species_id, stats, is_starter) values ($1, 'bognewt', $2::jsonb, false) returning id",
    [USER, stats],
  );
  return res.rows[0]?.id as string;
}

async function addDen(db: PGlite, domain: string, ownerTribe: string): Promise<void> {
  await db.query(
    "insert into public.dens (domain, biome, owner_tribe, strength, updated_at) values ($1, 'jungle', $2, 0, $3::timestamptz)",
    [domain, ownerTribe, at(T0)],
  );
}

async function addGuard(
  db: PGlite,
  domain: string,
  creatureId: string,
  postedAt: number,
): Promise<void> {
  await db.query(
    "insert into public.den_guards (den_domain, creature_id, player_id, posted_at) values ($1, $2, $3, $4::timestamptz)",
    [domain, creatureId, USER, at(postedAt)],
  );
}

describe("0020 den snapshot tier", () => {
  let db: PGlite;

  beforeEach(async () => {
    db = await createTestDb();
  });

  afterEach(async () => {
    await db.close();
  });

  it("agrees with shared denStrengthAt/denTierAt on sample dens at several ages", async () => {
    await createProfile(db, USER);
    await db.query("update public.profiles set tribe_id = 'mossborn' where id = $1", [USER]);

    // A guard roster per den: [guard stat, hours before T0].
    const dens: Array<{ domain: string; guards: Array<[number, number]> }> = [
      { domain: "github.com", guards: [[4, 0]] },
      { domain: "youtube.com", guards: [[6, 0]] },
      { domain: "bbc.com", guards: [[8, 0]] },
      { domain: "bbc.co.uk", guards: [[10, 0]] },
      { domain: "wikipedia.org", guards: [[15, 0]] },
      {
        domain: "reddit.com",
        guards: [
          [6, 0],
          [6, 0],
        ],
      },
      {
        domain: "amazon.com",
        guards: [
          [6, 0],
          [6, 0],
          [6, 0],
        ],
      },
      { domain: "netflix.com", guards: [[6, 36]] },
      {
        domain: "twitch.tv",
        guards: [
          [8, 36],
          [8, 36],
        ],
      },
      { domain: "spotify.com", guards: [[6, 71]] },
    ];
    const guardRows: Array<{
      den: string;
      guardStat: number;
      postedAt: number;
      creatureId: string;
    }> = [];
    for (const den of dens) {
      await addDen(db, den.domain, "mossborn");
      for (const [guardStat, hoursAgo] of den.guards) {
        const creatureId = await addCreature(db, guardStat);
        const postedAt = T0 - hoursAgo * HOUR_MS;
        await addGuard(db, den.domain, creatureId, postedAt);
        guardRows.push({ den: den.domain, guardStat, postedAt, creatureId });
      }
    }

    // Offsets avoid non-terminating fractions that land exactly on a tier
    // boundary (e.g. 6 * (1 - 12/72) * 3 = 15), where SQL numeric and JS
    // float can differ by an ulp; exact thresholds are covered below.
    for (const offsetHours of [0, 10, 36, 60, 71]) {
      const nowMs = T0 + offsetHours * HOUR_MS;
      const res = await db.query<{ domain: string; owner_tribe: string; tier: number }>(
        "select * from public.den_snapshot($1::timestamptz) order by domain",
        [at(nowMs)],
      );
      // Dens whose guards are all past 72 h drop out of the snapshot.
      const live = dens
        .filter((den) =>
          den.guards.some(([, hoursAgo]) => nowMs - (T0 - hoursAgo * HOUR_MS) < DEN_DECAY_MS),
        )
        .map((den) => den.domain)
        .sort();
      expect(res.rows.map((row) => row.domain)).toEqual(live);
      for (const row of res.rows) {
        const posts = guardRows
          .filter((g) => g.den === row.domain)
          .map((g) => ({ guardStat: g.guardStat, postedAt: g.postedAt }));
        expect(row.tier, `${row.domain} at +${offsetHours}h`).toBe(
          denTierAt(denStrengthAt(posts, nowMs)),
        );
        expect(row.owner_tribe).toBe("mossborn");
      }
    }
  });

  it("hits the 4, 9 and 15 thresholds exactly and drops a den with no live guard", async () => {
    await createProfile(db, USER);
    await db.query("update public.profiles set tribe_id = 'mossborn' where id = $1", [USER]);
    for (const [domain, guardStat] of [
      ["github.com", 3],
      ["youtube.com", 4],
      ["bbc.com", 8],
      ["bbc.co.uk", 9],
      ["wikipedia.org", 14],
      ["reddit.com", 15],
    ] as const) {
      await addDen(db, domain, "mossborn");
      const creatureId = await addCreature(db, guardStat);
      await addGuard(db, domain, creatureId, T0);
    }
    // A guard exactly 72 h old is expired and does not list the den.
    await addDen(db, "amazon.com", "mossborn");
    const old = await addCreature(db, 10);
    await addGuard(db, "amazon.com", old, T0 - DEN_DECAY_MS);

    const res = await db.query<{ domain: string; tier: number }>(
      "select domain, tier from public.den_snapshot($1::timestamptz) order by domain",
      [at(T0)],
    );
    expect(res.rows).toEqual([
      { domain: "bbc.co.uk", tier: 2 },
      { domain: "bbc.com", tier: 1 },
      { domain: "github.com", tier: 0 },
      { domain: "reddit.com", tier: 3 },
      { domain: "wikipedia.org", tier: 2 },
      { domain: "youtube.com", tier: 1 },
    ]);
  });

  it("leaves unowned dens out and grants den_snapshot only to service_role", async () => {
    await createProfile(db, USER);
    await addDen(db, "github.com", "mossborn");
    await db.query("update public.dens set owner_tribe = null where domain = 'github.com'");
    const creatureId = await addCreature(db, 6);
    await addGuard(db, "github.com", creatureId, T0);
    const res = await db.query("select * from public.den_snapshot($1::timestamptz)", [at(T0)]);
    expect(res.rows).toEqual([]);

    for (const role of ["anon", "authenticated"]) {
      const allowed = await db.query<{ ok: boolean }>(
        "select has_function_privilege($1, 'public.den_snapshot(timestamptz)', 'execute') as ok",
        [role],
      );
      expect(allowed.rows[0]?.ok).toBe(false);
    }
    const service = await db.query<{ ok: boolean }>(
      "select has_function_privilege('service_role', 'public.den_snapshot(timestamptz)', 'execute') as ok",
    );
    expect(service.rows[0]?.ok).toBe(true);
  });
});
