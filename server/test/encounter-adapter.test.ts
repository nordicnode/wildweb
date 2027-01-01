import { founderGenome } from "@wildweb/shared";
import { describe, expect, it } from "vitest";
import { createSupabaseRepository } from "../src/supabase-repository";

const env = {
  SUPABASE_URL: "https://example.supabase.co/",
  SUPABASE_SERVICE_ROLE_KEY: "service-role-key",
};

function fakeSupabase(payloads: unknown[]) {
  const requests: Array<{ url: string; body: Record<string, unknown> }> = [];
  const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
    requests.push({ url: String(url), body: JSON.parse(String(init?.body ?? "{}")) });
    return new Response(JSON.stringify(payloads.shift()), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }) as typeof fetch;
  return { requests, repo: createSupabaseRepository(env, fetchImpl) };
}

const INPUT = {
  userId: "user-1",
  denKey: "github.com",
  slotStart: Date.UTC(2027, 0, 1, 12),
  speciesId: "glowmoth" as const,
  rarity: "uncommon" as const,
  genome: null,
  caught: true,
  stats: { vigor: 4, bite: 4, guard: 5, wits: 5 },
  cost: 1,
  now: Date.UTC(2027, 0, 1, 12, 10),
  dailyCap: 30,
  rosterCap: 200,
};

describe("Supabase repository: encounters", () => {
  it("calls attempt_catch with the full spawn and maps a caught creature", async () => {
    const { requests, repo } = fakeSupabase([
      {
        outcome: "caught",
        creature: {
          id: "c-1",
          owner_id: "user-1",
          species_id: "glowmoth",
          stats: INPUT.stats,
          care: 0,
          care_day: null,
          status: "home",
          ko_until: null,
          created_at: "2027-01-01T12:10:00.000Z",
        },
        energy: 11,
        energy_updated_at: "2027-01-01T12:10:00.000Z",
      },
    ]);
    const result = await repo.attemptCatch(INPUT);
    expect(requests[0]?.url).toBe("https://example.supabase.co/rest/v1/rpc/attempt_catch");
    expect(requests[0]?.body).toEqual({
      p_user_id: "user-1",
      p_den_key: "github.com",
      p_slot_start: "2027-01-01T12:00:00.000Z",
      p_species_id: "glowmoth",
      p_rarity: "uncommon",
      p_caught: true,
      p_stats: INPUT.stats,
      p_cost: 1,
      p_now: "2027-01-01T12:10:00.000Z",
      p_daily_cap: 30,
      p_roster_cap: 200,
      p_genome: null,
      p_training: null,
      p_blighted: false,
    });
    expect(result).toMatchObject({
      outcome: "caught",
      energy: 11,
      creature: { id: "c-1", ownerId: "user-1", speciesId: "glowmoth", status: "home" },
    });
  });

  it("passes p_blighted and maps the Blight trait fields on the caught creature (ADR-0108)", async () => {
    const { requests, repo } = fakeSupabase([
      {
        outcome: "caught",
        creature: {
          id: "c-blight",
          owner_id: "user-1",
          species_id: "glowmoth",
          stats: INPUT.stats,
          care: 0,
          care_day: null,
          status: "home",
          ko_until: null,
          created_at: "2027-01-01T12:10:00.000Z",
          blighted_at: "2027-01-01T12:10:00.000Z",
          cleansed_at: null,
          blight_care_days: 0,
        },
        energy: 11,
        energy_updated_at: "2027-01-01T12:10:00.000Z",
      },
    ]);
    const result = await repo.attemptCatch({ ...INPUT, blighted: true });
    expect(requests[0]?.body.p_blighted).toBe(true);
    expect(result).toMatchObject({
      outcome: "caught",
      creature: { id: "c-blight", blighted: true, cleansed: false, blightCareDays: 0 },
    });
  });

  it("passes the Worker's genome to attempt_catch and serves only valid stored genomes", async () => {
    const genome = founderGenome("echo-bat");
    const row = (g: unknown) => ({
      outcome: "caught",
      creature: {
        id: "c-2",
        owner_id: "user-1",
        species_id: "echo-bat",
        stats: INPUT.stats,
        care: 0,
        care_day: null,
        status: "home",
        ko_until: null,
        created_at: "t",
        genome: g,
      },
      energy: 11,
      energy_updated_at: "t",
    });
    const { requests, repo } = fakeSupabase([row(genome), row({ v: 1, body: "echo-bat" })]);
    const input = { ...INPUT, speciesId: "echo-bat", genome };
    const ok = await repo.attemptCatch(input);
    expect(requests[0]?.body.p_genome).toEqual(genome);
    expect(ok).toMatchObject({ creature: { speciesId: "echo-bat", genome } });
    // A malformed stored genome never reaches a client: the creature reads as a founder.
    const bad = await repo.attemptCatch(input);
    expect(bad).toMatchObject({ creature: { speciesId: "echo-bat", genome: null } });
  });

  it("maps escape and refusal outcomes", async () => {
    const { repo } = fakeSupabase([
      { outcome: "escaped", creature: null, energy: 10, energy_updated_at: "x" },
      { outcome: "already_attempted" },
      { outcome: "daily_cap" },
      { outcome: "roster_full" },
      { outcome: "insufficient_energy", energy: 0, energy_updated_at: "y" },
      { outcome: "profile_missing" },
    ]);
    expect(await repo.attemptCatch(INPUT)).toEqual({
      outcome: "escaped",
      creature: null,
      energy: 10,
      energyUpdatedAt: "x",
    });
    expect(await repo.attemptCatch(INPUT)).toEqual({ outcome: "already_attempted" });
    expect(await repo.attemptCatch(INPUT)).toEqual({ outcome: "daily_cap" });
    expect(await repo.attemptCatch(INPUT)).toEqual({ outcome: "roster_full" });
    expect(await repo.attemptCatch(INPUT)).toEqual({
      outcome: "insufficient_energy",
      energy: 0,
      energyUpdatedAt: "y",
    });
    expect(await repo.attemptCatch(INPUT)).toEqual({ outcome: "profile_missing" });
  });

  it("reads the dex through player_dex_list", async () => {
    const { requests, repo } = fakeSupabase([
      [
        {
          species_id: "bognewt",
          times_seen: 2,
          times_caught: "1",
          first_seen_at: "a",
          first_caught_at: "b",
          owned: 1,
        },
      ],
    ]);
    expect(await repo.listDex("user-1")).toEqual([
      {
        speciesId: "bognewt",
        timesSeen: 2,
        timesCaught: 1,
        firstSeenAt: "a",
        firstCaughtAt: "b",
        owned: 1,
        variant: false,
        night: false,
        weathers: [],
        bred: false,
      },
    ]);
    expect(requests[0]?.url).toBe("https://example.supabase.co/rest/v1/rpc/player_dex_list");
    expect(requests[0]?.body).toEqual({ p_user_id: "user-1" });
  });
});

describe("Supabase repository: world pulse", () => {
  const PULSE = {
    hour: 499_092,
    seed: "0123456789abcdef0123456789abcdef",
    state: {
      v: 1,
      weather: { block: 166_364, seed: "0123456789abcdef0123456789abcdef", prev: "f".repeat(32) },
      day: { index: 20_795, seed: "0123456789abcdef0123456789abcdef" },
      activity: { attempts: 3, catches: 1 },
    },
  };

  it("ticks through world_tick and reads through world_pulse_at, validating the pulse", async () => {
    const { requests, repo } = fakeSupabase([PULSE, PULSE, null, { hour: 1, seed: "bad" }]);
    expect(await repo.worldTick(Date.UTC(2027, 0, 1, 12, 5))).toEqual(PULSE);
    expect(await repo.getPulse(499_092)).toEqual(PULSE);
    expect(await repo.getPulse(499_091)).toBeNull();
    expect(await repo.worldTick(Date.UTC(2027, 0, 1, 12, 5))).toBeNull();
    expect(requests[0]).toEqual({
      url: "https://example.supabase.co/rest/v1/rpc/world_tick",
      body: { p_now: new Date(Date.UTC(2027, 0, 1, 12, 5)).toISOString() },
    });
    expect(requests[1]).toEqual({
      url: "https://example.supabase.co/rest/v1/rpc/world_pulse_at",
      body: { p_hour: new Date(499_092 * 3_600_000).toISOString() },
    });
  });
});
