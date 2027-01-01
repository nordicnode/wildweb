import type { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createTestDb } from "./helpers";

const HOUR_MS = 60 * 60 * 1000;
// 2027-01-01T12:00Z, the start of an hour and a 3-hour weather block.
const BASE = Date.UTC(2027, 0, 1, 12);
const BASE_HOUR = BASE / HOUR_MS;

interface EventInput {
  id: string;
  kind: "real";
  category: string;
  source: string;
  startsAt: number;
  endsAt: number;
  biome: string | null;
  intensity: number;
  effect: Record<string, unknown>;
  copyKey: string;
}

function iso(ms: number): string {
  return new Date(ms).toISOString();
}

function event(overrides: Partial<EventInput> = {}): EventInput {
  return {
    id: "starfall-perseids-2027",
    kind: "real",
    category: "starfall",
    source: "imo",
    startsAt: BASE - HOUR_MS,
    endsAt: BASE + 2 * HOUR_MS,
    biome: "highlands",
    intensity: 2,
    effect: { tag: "starfall", ambient: "falling-stars" },
    copyKey: "starfall",
    ...overrides,
  };
}

async function replaceSource(
  db: PGlite,
  source: string,
  events: unknown,
  nowMs = BASE,
): Promise<number> {
  const res = await db.query<{ n: number }>(
    "select public.world_events_replace_source($1::text, $2::jsonb, $3::timestamptz) as n",
    [source, JSON.stringify(events), iso(nowMs)],
  );
  return res.rows[0]?.n ?? -1;
}

async function tick(db: PGlite, nowMs: number) {
  const res = await db.query<{ pulse: { hour: number; state: { events?: EventInput[] } } }>(
    "select public.world_tick($1::timestamptz) as pulse",
    [iso(nowMs)],
  );
  return res.rows[0]?.pulse;
}

describe("world events (0043, E1)", () => {
  let db: PGlite;

  beforeEach(async () => {
    db = await createTestDb();
  });

  afterEach(async () => {
    await db.close();
  });

  it("replaces one source atomically and leaves other sources alone", async () => {
    expect(await replaceSource(db, "imo", [event()])).toBe(1);
    expect(
      await replaceSource(db, "festival", [
        event({
          id: "festival-holi-2027",
          category: "festival",
          source: "festival",
          biome: "bazaar",
          copyKey: "festival-holi",
        }),
      ]),
    ).toBe(1);
    expect(await replaceSource(db, "imo", [event({ id: "starfall-lyrids-2027" })])).toBe(1);
    const rows = await db.query<{ id: string; source: string }>(
      "select id, source from public.world_events order by id",
    );
    expect(rows.rows).toEqual([
      { id: "festival-holi-2027", source: "festival" },
      { id: "starfall-lyrids-2027", source: "imo" },
    ]);
    expect(await replaceSource(db, "imo", [])).toBe(0);
    const after = await db.query<{ count: number }>(
      "select count(*)::int as count from public.world_events",
    );
    expect(after.rows[0]?.count).toBe(1);
  });

  it("rejects unknown sources, non-arrays and malformed rows", async () => {
    await expect(replaceSource(db, "news", [])).rejects.toThrow(/unknown event source/i);
    await expect(replaceSource(db, "imo", { id: "x" })).rejects.toThrow(/must be an array/i);
    await expect(replaceSource(db, "imo", [event({ biome: "moon" })])).rejects.toThrow(
      /check constraint/i,
    );
    await expect(
      replaceSource(db, "imo", [event({ copyKey: "Free text from a feed!" })]),
    ).rejects.toThrow(/check constraint/i);
    await expect(
      replaceSource(db, "imo", [event({ startsAt: BASE, endsAt: BASE })]),
    ).rejects.toThrow(/check constraint/i);
  });

  it("keeps world_events closed to anon and authenticated, open to service_role", async () => {
    await replaceSource(db, "imo", [event()]);
    for (const role of ["anon", "authenticated"]) {
      await db.exec(`set role ${role}`);
      try {
        await expect(db.query("select * from public.world_events")).rejects.toThrow(
          /permission denied/i,
        );
        await expect(
          db.query(
            "insert into public.world_events (id, category, source, starts_at, ends_at, copy_key) values ('x-1', 'sky', 'sky', now(), now() + interval '1 hour', 'starfall')",
          ),
        ).rejects.toThrow(/permission denied/i);
        await expect(db.query("delete from public.world_events")).rejects.toThrow(
          /permission denied/i,
        );
        await expect(
          db.query("select public.world_events_replace_source('sky', '[]'::jsonb, now())"),
        ).rejects.toThrow(/permission denied/i);
      } finally {
        await db.exec("reset role");
      }
    }
    const rls = await db.query<{ relrowsecurity: boolean }>(
      "select relrowsecurity from pg_class where oid = 'public.world_events'::regclass",
    );
    expect(rls.rows[0]?.relrowsecurity).toBe(true);
    await db.exec("set role service_role");
    try {
      const rows = await db.query<{ count: number }>(
        "select count(*)::int as count from public.world_events",
      );
      expect(rows.rows[0]?.count).toBe(1);
    } finally {
      await db.exec("reset role");
    }
  });

  it("world_tick copies only active events into pulse.state.events", async () => {
    await replaceSource(db, "imo", [
      event({
        id: "active-event",
        startsAt: BASE,
        endsAt: BASE + 3 * HOUR_MS,
        effect: {
          tag: "starfall",
          material: "starshard",
          ambient: "falling-stars",
          announceHours: 24,
        },
      }),
      event({
        id: "ended-event",
        startsAt: BASE - 3 * HOUR_MS,
        endsAt: BASE,
      }),
      event({
        id: "future-event",
        startsAt: BASE + HOUR_MS,
        endsAt: BASE + 2 * HOUR_MS,
      }),
    ]);
    const pulse = await tick(db, BASE + 5 * 60 * 1000);
    expect(pulse?.hour).toBe(BASE_HOUR);
    expect(pulse?.state.events).toEqual([
      {
        id: "active-event",
        kind: "real",
        category: "starfall",
        source: "imo",
        startsAt: BASE,
        endsAt: BASE + 3 * HOUR_MS,
        biome: "highlands",
        intensity: 2,
        effect: {
          tag: "starfall",
          material: "starshard",
          ambient: "falling-stars",
          announceHours: 24,
        },
        copyKey: "starfall",
      },
    ]);
  });

  it("omits state.events when no event is active, and includes the fields shared parsePulse reads", async () => {
    const quiet = await tick(db, BASE);
    expect(quiet?.state).not.toHaveProperty("events");

    await db.query("delete from public.world_pulses");
    await replaceSource(db, "noaa-swpc", [
      event({
        id: "noaa-kp-499092",
        category: "aurora",
        source: "noaa-swpc",
        startsAt: BASE,
        endsAt: BASE + 3 * HOUR_MS,
        biome: "highlands",
        intensity: 3,
        effect: {
          weather: { highlands: "aurora", caverns: "glowfall" },
          ambient: "aurora",
          tag: "aurora",
        },
        copyKey: "aurora-glowfall",
      }),
    ]);
    const pulse = await tick(db, BASE + 10 * 60 * 1000);
    expect(pulse?.state.events?.[0]).toMatchObject({
      id: "noaa-kp-499092",
      category: "aurora",
      source: "noaa-swpc",
      startsAt: BASE,
      endsAt: BASE + 3 * HOUR_MS,
      biome: "highlands",
      intensity: 3,
      effect: { weather: { highlands: "aurora", caverns: "glowfall" } },
      copyKey: "aurora-glowfall",
    });
  });

  it("prunes events that ended more than 7 days before the new pulse", async () => {
    await replaceSource(db, "imo", [
      event({ startsAt: BASE - 9 * 24 * HOUR_MS, endsAt: BASE - 8 * 24 * HOUR_MS }),
    ]);
    await tick(db, BASE);
    const rows = await db.query<{ count: number }>(
      "select count(*)::int as count from public.world_events",
    );
    expect(rows.rows[0]?.count).toBe(0);
  });
});
