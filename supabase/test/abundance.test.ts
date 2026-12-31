import type { PGlite } from "@electric-sql/pglite";
import { ABUNDANCE, type PulseAbundance, stepAbundance } from "@wildweb/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createProfile, createTestDb } from "./helpers";

// Species abundance in Postgres (0022, ADR-0109). The SQL is a port of
// shared/src/world/abundance.ts; these tests run both on the same inputs.

const HOUR_MS = 60 * 60 * 1000;
const BASE = Date.UTC(2027, 0, 1, 12);
const USERS = Array.from(
  { length: 12 },
  (_, i) => `aaaaaaaa-0000-4000-8000-${String(i + 1).padStart(12, "0")}`,
);

function iso(ms: number): string {
  return new Date(ms).toISOString();
}

interface Pulse {
  state: { abundance?: PulseAbundance } & Record<string, unknown>;
}

async function tick(db: PGlite, nowMs: number): Promise<Pulse> {
  const res = await db.query<{ pulse: Pulse }>(
    "select public.world_tick($1::timestamptz) as pulse",
    [iso(nowMs)],
  );
  return res.rows[0]?.pulse as Pulse;
}

/** A catch row attempted inside the hour before `hourStartMs`. */
async function attempt(
  db: PGlite,
  n: number,
  hourStartMs: number,
  biome: string,
  species: string,
  caught: boolean,
  slot = n,
): Promise<void> {
  await db.query(
    `insert into public.encounter_attempts
       (player_id, den_key, slot_start, species_id, rarity, caught, attempted_at)
     values ($1, $2, $3, $4, 'common', $5, $6)`,
    [
      USERS[n],
      `wilds:${biome}:00${slot.toString(16).padStart(2, "0")}`,
      iso(hourStartMs - HOUR_MS + slot * 1000),
      species,
      caught,
      iso(hourStartMs - 30 * 60 * 1000 + slot * 1000),
    ],
  );
}

describe("species abundance (0022)", () => {
  let db: PGlite;

  beforeEach(async () => {
    db = await createTestDb();
    for (const id of USERS) {
      await createProfile(db, id);
    }
  });

  afterEach(async () => {
    await db.close();
  });

  it("leaves the pulse without an abundance member while nothing is hunted", async () => {
    const pulse = await tick(db, BASE);
    expect(pulse.state.abundance).toBeUndefined();
  });

  it("thins a hunted species and matches the TypeScript step", async () => {
    await tick(db, BASE);
    const next = BASE + HOUR_MS;
    // 8 players in the swamp, 6 bognewt caught and 2 escapes.
    for (let n = 0; n < 8; n++) {
      await attempt(db, n, next, "swamp", n < 6 ? "bognewt" : "glowmoth", n < 6);
    }
    // One reef catch from a single player.
    await attempt(db, 9, next, "reef", "reef-puffer", true);
    const pulse = await tick(db, next);
    const expected = stepAbundance(undefined, {
      catches: { swamp: { bognewt: 6 }, reef: { "reef-puffer": 1 } },
      players: { swamp: 8, reef: 1 },
    });
    expect(pulse.state.abundance).toEqual(expected);
    expect(pulse.state.abundance?.swamp?.bognewt).toBeLessThan(ABUNDANCE.base);
    expect(pulse.state.abundance?.swamp?.glowmoth).toBeUndefined();
  });

  it("recovers toward the base over the following hours, in step with TypeScript", async () => {
    await tick(db, BASE);
    let hour = BASE + HOUR_MS;
    for (let n = 0; n < 10; n++) {
      await attempt(db, n, hour, "caverns", "glowmoth", true);
    }
    let ref: PulseAbundance | undefined;
    ref = stepAbundance(ref, { catches: { caverns: { glowmoth: 10 } }, players: { caverns: 10 } });
    let pulse = await tick(db, hour);
    expect(pulse.state.abundance).toEqual(ref);
    const first = pulse.state.abundance?.caverns?.glowmoth as number;
    for (let i = 0; i < 30; i++) {
      hour += HOUR_MS;
      ref = stepAbundance(ref, { catches: {}, players: {} });
      pulse = await tick(db, hour);
      expect(pulse.state.abundance ?? {}).toEqual(ref);
    }
    const later = pulse.state.abundance?.caverns?.glowmoth ?? ABUNDANCE.base;
    expect(later).toBeGreaterThan(first);
    expect(later).toBeLessThanOrEqual(ABUNDANCE.base);
  });

  it("never goes below 0.1 however hard a biome is hunted", async () => {
    await tick(db, BASE);
    let hour = BASE;
    for (let i = 0; i < 6; i++) {
      hour += HOUR_MS;
      for (let n = 0; n < 12; n++) {
        await attempt(db, n, hour, "reef", "reef-puffer", true);
      }
      const pulse = await tick(db, hour);
      expect(pulse.state.abundance?.reef?.["reef-puffer"]).toBeGreaterThanOrEqual(ABUNDANCE.min);
    }
  });
});
