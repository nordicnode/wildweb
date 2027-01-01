import type { Orders } from "@wildweb/shared";
import { describe, expect, it } from "vitest";
import { createSupabaseRepository } from "../src/supabase-repository";
import { createSupabaseRpc } from "../src/supabase-rpc";
import { createTurnstileVerifier } from "../src/turnstile";

describe("Turnstile verifier", () => {
  it("posts the token and secret to siteverify and reports success", async () => {
    let seenUrl = "";
    let seenInit: RequestInit | undefined;
    const fakeFetch = (async (url: string | URL | Request, init?: RequestInit) => {
      seenUrl = String(url);
      seenInit = init;
      return new Response(JSON.stringify({ success: true }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }) as typeof fetch;

    const verify = createTurnstileVerifier("turnstile-secret", fakeFetch);
    expect(await verify("captcha-token")).toBe(true);
    expect(seenUrl).toBe("https://challenges.cloudflare.com/turnstile/v0/siteverify");
    expect(seenInit?.method).toBe("POST");
    const body = String(seenInit?.body);
    expect(body).toContain("secret=turnstile-secret");
    expect(body).toContain("response=captcha-token");

    const failing = createTurnstileVerifier(
      "turnstile-secret",
      (async () =>
        new Response(JSON.stringify({ success: false }), { status: 200 })) as typeof fetch,
    );
    expect(await failing("bad")).toBe(false);
  });
});

describe("Supabase repository", () => {
  const env = {
    SUPABASE_URL: "https://example.supabase.co/",
    SUPABASE_SERVICE_ROLE_KEY: "service-role-key",
  };

  const profileRow = {
    id: "user-1",
    display_name: "Ada",
    tribe_id: null,
    tribe_picked_at: null,
    energy: 12,
    energy_updated_at: "2026-01-01T00:00:00.000Z",
    hatched_at: null,
    created_at: "2026-01-01T00:00:00.000Z",
    smallest_tribe_bonus: false,
  };

  it("reads profiles and maps rows to domain records", async () => {
    const calls: string[] = [];
    const fakeFetch = (async (url: string | URL | Request) => {
      calls.push(String(url));
      return new Response(JSON.stringify([profileRow]), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }) as typeof fetch;
    const repo = createSupabaseRepository(env, fakeFetch);
    const profile = await repo.getProfile("user-1");
    expect(profile).toEqual({
      id: "user-1",
      displayName: "Ada",
      tribeId: null,
      tribePickedAt: null,
      energy: 12,
      energyUpdatedAt: "2026-01-01T00:00:00.000Z",
      hatchedAt: null,
      createdAt: "2026-01-01T00:00:00.000Z",
      smallestTribeBonus: false,
    });
    expect(calls[0]).toBe("https://example.supabase.co/rest/v1/profiles?id=eq.user-1&limit=1");
  });

  it("calls the player RPCs and maps their outcomes", async () => {
    const requests: Array<{ url: string; body: unknown }> = [];
    const fakeFetch = (async (url: string | URL | Request, init?: RequestInit) => {
      requests.push({ url: String(url), body: init?.body ? JSON.parse(String(init.body)) : null });
      if (String(url).endsWith("/rpc/tribe_member_counts")) {
        return new Response(
          JSON.stringify([
            { tribe_id: "mossborn", member_count: 2 },
            { tribe_id: "emberclaw", member_count: 0 },
            { tribe_id: "tidewalkers", member_count: 1 },
          ]),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (String(url).endsWith("/rpc/pick_tribe")) {
        return new Response(
          JSON.stringify({
            outcome: "picked",
            profile: { ...profileRow, tribe_id: "mossborn" },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(JSON.stringify({ profile: profileRow }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }) as typeof fetch;

    const repo = createSupabaseRepository(env, fakeFetch);
    const counts = await repo.getTribeCounts();
    expect(counts).toEqual({ mossborn: 2, emberclaw: 0, tidewalkers: 1 });

    const picked = await repo.pickTribe("user-1", "mossborn");
    expect(picked.outcome).toBe("picked");
    if (picked.outcome === "picked") {
      expect(picked.profile.tribeId).toBe("mossborn");
    }
    expect(requests.some((r) => r.url.endsWith("/rpc/pick_tribe"))).toBe(true);
  });

  it("calls the den RPCs and maps dens, guards, snapshot and decay results", async () => {
    const requests: Array<{ url: string; body: Record<string, unknown> }> = [];
    const denRow = {
      domain: "youtube.com",
      biome: "jungle",
      owner_tribe: "mossborn",
      strength: "4.5",
      updated_at: "2027-01-01T00:00:00.000Z",
    };
    const guardRow = {
      creature_id: "11111111-1111-4111-8111-111111111111",
      player_id: "user-1",
      den_domain: "youtube.com",
      species_id: "bognewt",
      guard_stat: "4",
      posted_at: "2027-01-01T00:00:00.000Z",
    };
    const fakeFetch = (async (url: string | URL | Request, init?: RequestInit) => {
      const body = (init?.body ? JSON.parse(String(init.body)) : {}) as Record<string, unknown>;
      requests.push({ url: String(url), body });
      let payload: unknown = {};
      if (String(url).endsWith("/rpc/scout_den")) {
        payload = {
          outcome: "scouted",
          den: denRow,
          guards: [guardRow],
          egg: { species_id: "canopy-howler" },
          energy: 11,
          energy_updated_at: "2027-01-01T00:00:00.000Z",
        };
      } else if (String(url).endsWith("/rpc/guard_den")) {
        payload = {
          outcome: "guarded",
          den: denRow,
          guard: guardRow,
          energy: 10,
          energy_updated_at: "2027-01-01T00:00:00.000Z",
        };
      } else if (String(url).endsWith("/rpc/den_snapshot_capped")) {
        payload = {
          total: 1,
          limit: 1000,
          capped: false,
          dens: [{ domain: "youtube.com", owner_tribe: "mossborn", tier: 2, biome: "jungle" }],
        };
      } else if (String(url).endsWith("/rpc/decay_dens")) {
        payload = { expired_guards: 1, dens_updated: 3, dens_cleared: 1, dens_pruned: 2 };
      }
      return new Response(JSON.stringify(payload), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }) as typeof fetch;

    const repo = createSupabaseRepository(env, fakeFetch);
    const now = Date.UTC(2027, 0, 1);

    const scouted = await repo.scoutDen({
      userId: "user-1",
      domain: "youtube.com",
      biome: "jungle",
      cost: 1,
      now,
      eggSpeciesId: "canopy-howler",
    });
    expect(scouted.outcome).toBe("scouted");
    if (scouted.outcome === "scouted") {
      expect(scouted.den).toEqual({
        domain: "youtube.com",
        biome: "jungle",
        ownerTribe: "mossborn",
        strength: 4.5,
        updatedAt: "2027-01-01T00:00:00.000Z",
      });
      expect(scouted.guards[0]).toMatchObject({
        creatureId: guardRow.creature_id,
        speciesId: "bognewt",
        guardStat: 4,
      });
      expect(scouted.egg).toEqual({ speciesId: "canopy-howler" });
    }

    const guarded = await repo.guardDen({
      userId: "user-1",
      creatureId: guardRow.creature_id,
      domain: "youtube.com",
      biome: "jungle",
      cost: 2,
      now,
    });
    expect(guarded.outcome).toBe("guarded");

    expect(await repo.listDenSnapshot(now)).toEqual({
      dens: [{ domain: "youtube.com", ownerTribe: "mossborn", tier: 2, biome: "jungle" }],
      total: 1,
      limit: 1000,
      capped: false,
    });
    expect(await repo.decayDens(now)).toEqual({
      expiredGuards: 1,
      densUpdated: 3,
      densCleared: 1,
      densPruned: 2,
    });
    expect(requests.map((r) => r.url.split("/rpc/")[1])).toEqual([
      "scout_den",
      "guard_den",
      "den_snapshot_capped",
      "decay_dens",
    ]);
    expect(requests[0]?.body).toMatchObject({ p_egg_species_id: "canopy-howler", p_cost: 1 });
  });

  it("reads a den's stored biome through den_biome (ADR-0135)", async () => {
    const key = `wilds:${"ab".repeat(32)}`;
    const requests: Array<{ url: string; body: Record<string, unknown> }> = [];
    const fakeFetch = (async (url: string | URL | Request, init?: RequestInit) => {
      const body = (init?.body ? JSON.parse(String(init.body)) : {}) as Record<string, unknown>;
      requests.push({ url: String(url), body });
      const payload =
        String(url).endsWith("/rpc/den_biome") && body.p_domain === key ? "reef" : null;
      return new Response(JSON.stringify(payload), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }) as typeof fetch;
    const repo = createSupabaseRepository(env, fakeFetch);
    expect(await repo.denBiome(key)).toBe("reef");
    expect(await repo.denBiome("missing.example")).toBeNull();
    expect(requests.map((r) => r.url.split("/rpc/")[1])).toEqual(["den_biome", "den_biome"]);
    expect(requests[0]?.body).toEqual({ p_domain: key });
  });

  it("maps a guard_den enemy_den refusal with the holding tribe (ADR-0036)", async () => {
    const fakeFetch = (async () =>
      new Response(JSON.stringify({ outcome: "enemy_den", owner_tribe: "emberclaw" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      })) as typeof fetch;
    const repo = createSupabaseRepository(env, fakeFetch);
    const result = await repo.guardDen({
      userId: "user-1",
      creatureId: "11111111-1111-4111-8111-111111111111",
      domain: "youtube.com",
      biome: "jungle",
      cost: 2,
      now: Date.UTC(2027, 0, 1),
    });
    expect(result).toEqual({ outcome: "enemy_den", ownerTribe: "emberclaw" });
  });

  it("calls tend_creature with the TEND numbers and maps its outcomes (ADR-0036)", async () => {
    const bodies: Array<Record<string, unknown>> = [];
    const replies: unknown[] = [
      {
        outcome: "tended",
        tends_left: 3,
        creature: {
          id: "c1",
          owner_id: "user-1",
          species_id: "bognewt",
          stats: { vigor: 1, bite: 1, guard: 1, wits: 1 },
          care: 0,
          care_day: null,
          status: "ko",
          ko_until: "2027-01-01T07:30:00.000Z",
          created_at: "2027-01-01T00:00:00.000Z",
          ko_tends: 1,
          last_tended_at: "2027-01-01T00:00:00.000Z",
          blighted_at: "2026-12-31T00:00:00.000Z",
          cleansed_at: null,
          blight_care_days: 2,
        },
      },
      { outcome: "tend_cooldown", retry_at: "2027-01-01T01:00:00.000Z" },
      { outcome: "tend_cap" },
    ];
    const fakeFetch = (async (url: string | URL | Request, init?: RequestInit) => {
      expect(String(url)).toMatch(/\/rpc\/tend_creature$/);
      bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return new Response(JSON.stringify(replies.shift()), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }) as typeof fetch;
    const repo = createSupabaseRepository(env, fakeFetch);
    const input = {
      userId: "user-1",
      creatureId: "c1",
      now: Date.UTC(2027, 0, 1),
      cutMs: 30 * 60_000,
      maxTends: 4,
      intervalMs: 60 * 60_000,
      careDays: 7,
    };
    const tended = await repo.tendCreature(input);
    expect(tended).toMatchObject({
      outcome: "tended",
      tendsLeft: 3,
      creature: {
        koTends: 1,
        lastTendedAt: "2027-01-01T00:00:00.000Z",
        status: "ko",
        blighted: true,
        cleansed: false,
        blightCareDays: 2,
      },
    });
    expect(await repo.tendCreature(input)).toEqual({
      outcome: "tend_cooldown",
      retryAt: "2027-01-01T01:00:00.000Z",
    });
    expect(await repo.tendCreature(input)).toEqual({ outcome: "tend_cap" });
    expect(bodies[0]).toMatchObject({
      p_cut_s: 1800,
      p_max_tends: 4,
      p_interval_s: 3600,
      p_care_days: 7,
    });
  });

  it("calls the challenge RPCs with rule params and maps prepare, apply and refusals", async () => {
    const requests: Array<{ url: string; body: Record<string, unknown> }> = [];
    const battleRow = {
      id: "b1",
      attacker_id: "user-1",
      attacker_tribe: "mossborn",
      defender_tribe: "emberclaw",
      den_domain: "youtube.com",
      winner: "attacker",
      flipped: true,
      request_id: "req-00000001",
      seed: "abc",
      input: { v: 1, denBiome: "jungle", attackers: [], defenders: [] },
      knocked_out: ["g1"],
      created_at: "2027-01-01T00:00:00+00:00",
    };
    const denRow = {
      domain: "youtube.com",
      biome: "jungle",
      owner_tribe: "emberclaw",
      strength: "4",
      updated_at: "2027-01-01T00:00:00+00:00",
      flipped_at: null,
    };
    const queue: unknown[] = [
      {
        outcome: "ok",
        den: denRow,
        attacker_tribe: "mossborn",
        attackers: [
          {
            creature_id: "a1",
            species_id: "bognewt",
            stats: { vigor: 1, bite: 1, guard: 1, wits: 1 },
          },
        ],
        guards: [
          {
            creature_id: "g1",
            player_id: "user-2",
            species_id: "glowmoth",
            stats: { vigor: 2, bite: 2, guard: 2, wits: 2 },
            posted_at: "2027-01-01T00:00:00+00:00",
          },
        ],
      },
      {
        outcome: "resolved",
        battle: battleRow,
        den: { ...denRow, owner_tribe: "mossborn" },
        energy: 9,
        energy_updated_at: "2027-01-01T00:00:00+00:00",
      },
      { outcome: "den_cooldown", retry_at: "2027-01-01T00:10:00+00:00" },
      { outcome: "creature_ko", creature_id: "a1", ko_until: "2027-01-01T08:00:00+00:00" },
      { outcome: "stale" },
      { outcome: "duplicate", battle: battleRow },
    ];
    const selects: string[] = [];
    const fakeFetch = (async (url: string | URL | Request, init?: RequestInit) => {
      if (!init?.body) {
        // ADR-0040: prepare reads every combatant's D2 fields in one select.
        selects.push(String(url));
        return new Response(
          JSON.stringify([
            {
              id: "a1",
              genes: "f0f0f0f",
              temperament: "bold",
              xp: 666,
              tp: { bite: 4 },
              tp_unspent: 2,
              size: 3,
            },
            { id: "g1", genes: "8888888", temperament: "steady", xp: 0, tp: {}, tp_unspent: 0 },
          ]),
          { status: 200 },
        );
      }
      requests.push({ url: String(url), body: JSON.parse(String(init.body)) });
      return new Response(JSON.stringify(queue.shift()), { status: 200 });
    }) as typeof fetch;
    const repo = createSupabaseRepository(env, fakeFetch);
    const now = Date.UTC(2027, 0, 1);
    const rules = { maxAttackers: 3, cooldownMs: 600_000, minIntervalMs: 5_000 };
    const base = {
      userId: "user-1",
      domain: "youtube.com",
      creatureIds: ["a1"],
      requestId: "req-00000001",
      now,
      rules,
    };

    const prepared = await repo.prepareChallenge(base);
    expect(prepared).toMatchObject({
      outcome: "ready",
      attackerTribe: "mossborn",
      den: { ownerTribe: "emberclaw", flippedAt: null },
      attackers: [{ creatureId: "a1", speciesId: "bognewt" }],
      defenders: [{ creatureId: "g1", playerId: "user-2", speciesId: "glowmoth" }],
    });
    expect(selects[0]).toBe(
      "https://example.supabase.co/rest/v1/creatures?id=in.(a1,g1)&select=id,genes,temperament,xp,tp,tp_unspent,size:genome->size,genome,known_techniques,loadout,held_item,orders,bond",
    );
    expect(prepared).toMatchObject({
      attackers: [
        { progress: { genes: "f0f0f0f", temperament: "bold", xp: 666, tpUnspent: 2, size: 3 } },
      ],
      defenders: [{ progress: { genes: "8888888", xp: 0, size: null } }],
    });
    expect(requests[0]?.body).toEqual({
      p_user_id: "user-1",
      p_den_domain: "youtube.com",
      p_creature_ids: ["a1"],
      p_request_id: "req-00000001",
      p_now: new Date(now).toISOString(),
      p_max_attackers: 3,
      p_cooldown_s: 600,
      p_min_interval_s: 5,
    });

    const applyInput = {
      ...base,
      expectedOwner: "emberclaw" as const,
      expectedGuards: [{ creatureId: "g1", postedAt: "2027-01-01T00:00:00+00:00" }],
      winner: "attacker" as const,
      knockedOut: ["g1"],
      seed: "abc",
      input: { v: 1, denBiome: "jungle" as const, attackers: [], defenders: [] },
      cost: 3,
      koUntil: now + 8 * 3_600_000,
    };
    const applied = await repo.applyChallenge(applyInput);
    expect(applied).toMatchObject({
      outcome: "resolved",
      battle: { id: "b1", winner: "attacker", flipped: true, knockedOut: ["g1"] },
      den: { ownerTribe: "mossborn" },
      energy: 9,
    });
    expect(requests[1]?.url).toMatch(/\/rpc\/challenge_apply$/);
    expect(requests[1]?.body).toMatchObject({
      p_expected_owner: "emberclaw",
      p_expected_guards: [{ creature_id: "g1", posted_at: "2027-01-01T00:00:00+00:00" }],
      p_winner: "attacker",
      p_knocked_out: ["g1"],
      p_cost: 3,
      p_ko_until: new Date(now + 8 * 3_600_000).toISOString(),
    });

    expect(await repo.prepareChallenge(base)).toEqual({
      outcome: "den_cooldown",
      retryAt: "2027-01-01T00:10:00+00:00",
    });
    expect(await repo.prepareChallenge(base)).toEqual({
      outcome: "creature_ko",
      creatureId: "a1",
      koUntil: "2027-01-01T08:00:00+00:00",
    });
    expect(await repo.applyChallenge(applyInput)).toEqual({ outcome: "stale" });
    expect(await repo.applyChallenge(applyInput)).toMatchObject({
      outcome: "duplicate",
      battle: { id: "b1" },
    });
  });
});

describe("Supabase repository: v2 challenge mapping (ADR-0118)", () => {
  it("maps profile/owner age, loadout, held item, orders and data_version", async () => {
    const env = {
      SUPABASE_URL: "https://example.supabase.co",
      SUPABASE_SERVICE_ROLE_KEY: "service-role-key",
    };
    const now = Date.UTC(2027, 0, 1);
    const rules = { maxAttackers: 3, cooldownMs: 600_000, minIntervalMs: 5_000 };
    const v2Input = {
      v: 2,
      dataVersion: "battle-v2:techniques-80",
      field: { biome: "jungle", weather: "clear", phase: "day", homeground: "jungle" },
      sides: [
        { creatures: [], active: [], defending: false },
        { creatures: [], active: [], defending: true },
      ],
    };
    const battleRow = {
      id: "b2",
      attacker_id: "user-1",
      attacker_tribe: "mossborn",
      defender_tribe: "emberclaw",
      den_domain: "youtube.com",
      winner: "attacker",
      flipped: true,
      request_id: "req-00000002",
      seed: "seed-v2",
      input: v2Input,
      knocked_out: [],
      created_at: "2027-01-01T00:00:00+00:00",
      version: 2,
      data_version: "battle-v2:techniques-80",
    };
    const queue: unknown[] = [
      {
        outcome: "ok",
        den: {
          domain: "youtube.com",
          biome: "jungle",
          owner_tribe: "emberclaw",
          strength: "4",
          updated_at: "2027-01-01T00:00:00+00:00",
          flipped_at: null,
        },
        attacker_tribe: "mossborn",
        profile_created_at: "2026-12-30T00:00:00+00:00",
        attackers: [
          {
            creature_id: "a1",
            species_id: "bognewt",
            stats: { vigor: 1, bite: 1, guard: 1, wits: 1 },
          },
        ],
        guards: [
          {
            creature_id: "g1",
            player_id: "user-2",
            species_id: "glowmoth",
            stats: { vigor: 2, bite: 2, guard: 2, wits: 2 },
            posted_at: "2027-01-01T00:00:00+00:00",
            owner_created_at: "2026-11-01T00:00:00+00:00",
          },
        ],
      },
      {
        outcome: "resolved",
        battle: battleRow,
        den: {
          domain: "youtube.com",
          biome: "jungle",
          owner_tribe: "mossborn",
          strength: 3,
          updated_at: "2027-01-01T00:00:00+00:00",
        },
        energy: 9,
        energy_updated_at: "2027-01-01T00:00:00+00:00",
      },
    ];
    const fakeFetch = (async (_url: string | URL | Request, init?: RequestInit) => {
      if (!init?.body) {
        return new Response(
          JSON.stringify([
            {
              id: "a1",
              genes: "f0f0f0f",
              temperament: "bold",
              xp: 666,
              tp: { bite: 4 },
              tp_unspent: 2,
              size: 3,
              loadout: ["mudslap", "bog-surge"],
              held_item: "storm-totem",
              orders: { rules: [{ do: "bog-surge" }] },
            },
            {
              id: "g1",
              genes: "8888888",
              temperament: "steady",
              xp: 0,
              tp: {},
              tp_unspent: 0,
              loadout: [],
              held_item: null,
              orders: { rules: [] },
            },
          ]),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(JSON.stringify(queue.shift()), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }) as typeof fetch;
    const repo = createSupabaseRepository(env, fakeFetch);
    const base = {
      userId: "user-1",
      domain: "youtube.com",
      creatureIds: ["a1"],
      requestId: "req-00000002",
      now,
      rules,
    };
    const prepared = await repo.prepareChallenge(base);
    expect(prepared).toMatchObject({
      outcome: "ready",
      accountCreatedAt: "2026-12-30T00:00:00+00:00",
      attackers: [
        {
          creatureId: "a1",
          loadout: ["mudslap", "bog-surge"],
          heldItem: "storm-totem",
          orders: { rules: [{ do: "bog-surge" }] },
        },
      ],
      defenders: [
        {
          creatureId: "g1",
          ownerCreatedAt: "2026-11-01T00:00:00+00:00",
          heldItem: null,
          orders: { rules: [] },
        },
      ],
    });
    const applied = await repo.applyChallenge({
      ...base,
      expectedOwner: "emberclaw",
      expectedGuards: [{ creatureId: "g1", postedAt: "2027-01-01T00:00:00+00:00" }],
      winner: "attacker",
      knockedOut: [],
      seed: "seed-v2",
      input: v2Input as never,
      cost: 3,
      koUntil: now + 8 * 3_600_000,
    });
    expect(applied).toMatchObject({
      outcome: "resolved",
      battle: { id: "b2", version: 2, dataVersion: "battle-v2:techniques-80" },
    });
  });
});

describe("Supabase service headers (ADR-0026)", () => {
  async function headersSent(serviceKey: string): Promise<Headers> {
    let sent: Headers | null = null;
    const fakeFetch = (async (_url: string | URL | Request, init?: RequestInit) => {
      sent = new Headers(init?.headers);
      return new Response("[]", { status: 200, headers: { "Content-Type": "application/json" } });
    }) as typeof fetch;
    const repo = createSupabaseRepository(
      { SUPABASE_URL: "https://example.supabase.co", SUPABASE_SERVICE_ROLE_KEY: serviceKey },
      fakeFetch,
    );
    await repo.getProfile("user-1");
    if (!sent) {
      throw new Error("no request made");
    }
    return sent;
  }

  it("sends a legacy service_role JWT as both apikey and bearer token", async () => {
    const headers = await headersSent("eyJhbGciOiJIUzI1NiJ9.eyJyb2xlIjoic2VydmljZV9yb2xlIn0.sig");
    expect(headers.get("apikey")).toMatch(/^eyJ/);
    expect(headers.get("authorization")).toMatch(/^Bearer eyJ/);
  });

  it("sends a new sb_secret_ key on the apikey header only", async () => {
    const headers = await headersSent("sb_secret_abc123");
    expect(headers.get("apikey")).toBe("sb_secret_abc123");
    expect(headers.get("authorization")).toBeNull();
  });
});

describe("Supabase RPC headers (ADR-0026)", () => {
  it("uses the same apikey-only rule for sb_secret_ keys on RPC calls", async () => {
    const seen: Headers[] = [];
    const fakeFetch = (async (_url: string | URL | Request, init?: RequestInit) => {
      seen.push(new Headers(init?.headers));
      return new Response("true", { status: 200, headers: { "Content-Type": "application/json" } });
    }) as typeof fetch;
    for (const key of ["sb_secret_abc123", "eyJhbGciOiJIUzI1NiJ9.e30.sig"]) {
      const rpc = createSupabaseRpc(
        { SUPABASE_URL: "https://example.supabase.co", SUPABASE_SERVICE_ROLE_KEY: key },
        fakeFetch,
      );
      await rpc("keep_alive", { p_source: "test" });
    }
    expect(seen[0]?.get("apikey")).toBe("sb_secret_abc123");
    expect(seen[0]?.get("authorization")).toBeNull();
    expect(seen[1]?.get("authorization")).toBe("Bearer eyJhbGciOiJIUzI1NiJ9.e30.sig");
  });
});

describe("Supabase repository: den battle history (ADR-0105)", () => {
  const env = {
    SUPABASE_URL: "https://example.supabase.co/",
    SUPABASE_SERVICE_ROLE_KEY: "service-role-key",
  };
  const battleRow = {
    id: "b1",
    attacker_id: "user-1",
    attacker_tribe: "mossborn",
    defender_tribe: "emberclaw",
    den_domain: "youtube.com",
    winner: "attacker",
    flipped: true,
    request_id: "req-00000001",
    seed: "abc",
    input: { v: 1, denBiome: "jungle", attackers: [], defenders: [] },
    knocked_out: ["g1"],
    created_at: "2027-01-01T00:00:00+00:00",
    version: 1,
  };

  it("reads the latest battle for a den key, newest first, and maps it", async () => {
    const urls: string[] = [];
    const fakeFetch = (async (url: string | URL | Request) => {
      urls.push(String(url));
      const rows = urls.length === 1 ? [battleRow] : [];
      return new Response(JSON.stringify(rows), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }) as typeof fetch;
    const repo = createSupabaseRepository(env, fakeFetch);

    expect(await repo.latestDenBattle("youtube.com")).toEqual({
      id: "b1",
      attackerId: "user-1",
      attackerTribe: "mossborn",
      defenderTribe: "emberclaw",
      denDomain: "youtube.com",
      winner: "attacker",
      flipped: true,
      requestId: "req-00000001",
      seed: "abc",
      input: battleRow.input,
      knockedOut: ["g1"],
      createdAt: "2027-01-01T00:00:00+00:00",
      version: 1,
      dataVersion: null,
    });
    expect(urls[0]).toBe(
      "https://example.supabase.co/rest/v1/battles?den_domain=eq.youtube.com&select=id,attacker_id,attacker_tribe,defender_tribe,den_domain,winner,flipped,request_id,seed,input,knocked_out,created_at,version,data_version&order=created_at.desc&limit=1",
    );

    const wildKey = `wilds:reef:${"a".repeat(64)}`;
    expect(await repo.latestDenBattle(wildKey)).toBeNull();
    expect(urls[1]).toContain(`den_domain=eq.${encodeURIComponent(wildKey)}&`);
  });
});

describe("Supabase repository: creature progress (ADR-0040)", () => {
  const env = {
    SUPABASE_URL: "https://example.supabase.co/",
    SUPABASE_SERVICE_ROLE_KEY: "service-role-key",
  };

  it("sends awards to award_progress and maps the updated creatures with their level", async () => {
    const requests: Array<{ url: string; body: unknown }> = [];
    const fakeFetch = (async (url: string | URL | Request, init?: RequestInit) => {
      requests.push({ url: String(url), body: JSON.parse(String(init?.body)) });
      return new Response(
        JSON.stringify({
          outcome: "ok",
          creatures: [{ creature_id: "c1", xp: 666, tp_unspent: 2 }],
        }),
        { status: 200 },
      );
    }) as typeof fetch;
    const repo = createSupabaseRepository(env, fakeFetch);
    const updates = await repo.awardProgress("user-1", [
      { target: { partner: true }, source: "scout", xp: 10, tp: 0 },
      { target: { creatureId: "c1" }, source: "quest", xp: 50, tp: 1 },
    ]);
    expect(requests[0]?.url).toBe("https://example.supabase.co/rest/v1/rpc/award_progress");
    expect(requests[0]?.body).toEqual({
      p_user_id: "user-1",
      p_awards: [
        { partner: true, xp: 10, tp: 0 },
        { creature_id: "c1", xp: 50, tp: 1 },
      ],
    });
    expect(updates).toEqual([{ creatureId: "c1", xp: 666, tpUnspent: 2, level: 10 }]);
    // No awards: no request at all.
    expect(await repo.awardProgress("user-1", [])).toEqual([]);
    expect(requests).toHaveLength(1);
  });

  it("calls set_creature_item and maps held_item back onto the creature", async () => {
    const requests: Array<{ url: string; body: unknown }> = [];
    const fakeFetch = (async (url: string | URL | Request, init?: RequestInit) => {
      requests.push({ url: String(url), body: JSON.parse(String(init?.body)) });
      return new Response(
        JSON.stringify({
          outcome: "updated",
          creature: {
            id: "c1",
            owner_id: "user-1",
            species_id: "bognewt",
            stats: { vigor: 5, bite: 5, guard: 5, wits: 5 },
            care: 0,
            care_day: null,
            status: "home",
            ko_until: null,
            created_at: "2027-01-01T00:00:00.000Z",
            held_item: "storm-totem",
          },
        }),
        { status: 200 },
      );
    }) as typeof fetch;
    const repo = createSupabaseRepository(env, fakeFetch);
    const result = await repo.setCreatureItem({
      userId: "user-1",
      creatureId: "c1",
      item: "storm-totem",
    });
    expect(requests[0]).toEqual({
      url: "https://example.supabase.co/rest/v1/rpc/set_creature_item",
      body: { p_user_id: "user-1", p_creature_id: "c1", p_held_item: "storm-totem" },
    });
    expect(result.outcome).toBe("updated");
    if (result.outcome === "updated") {
      expect(result.creature.heldItem).toBe("storm-totem");
    }
  });

  it("maps the item_not_owned refusal from set_creature_item (ADR-0150)", async () => {
    const fakeFetch = (async () =>
      new Response(JSON.stringify({ outcome: "item_not_owned" }), {
        status: 200,
      })) as typeof fetch;
    const repo = createSupabaseRepository(env, fakeFetch);
    const result = await repo.setCreatureItem({
      userId: "user-1",
      creatureId: "c1",
      item: "storm-totem",
    });
    expect(result).toEqual({ outcome: "item_not_owned" });
  });

  it("lists inventory rows and grants items through grant_item (ADR-0150)", async () => {
    const calls: Array<{ url: string; body?: unknown }> = [];
    const fakeFetch = (async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({
        url: String(url),
        ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}),
      });
      if (String(url).includes("/rpc/grant_item")) {
        return new Response(
          JSON.stringify({ outcome: "granted", item_id: "shell-bell", quantity: 3 }),
          {
            status: 200,
          },
        );
      }
      return new Response(
        JSON.stringify([
          { item_id: "berry-pouch", quantity: 1 },
          { item_id: "storm-totem", quantity: 2 },
        ]),
        { status: 200 },
      );
    }) as typeof fetch;
    const repo = createSupabaseRepository(env, fakeFetch);
    expect(await repo.listInventory("user-1")).toEqual([
      { itemId: "berry-pouch", quantity: 1 },
      { itemId: "storm-totem", quantity: 2 },
    ]);
    expect(calls[0]?.url).toBe(
      "https://example.supabase.co/rest/v1/player_items?user_id=eq.user-1&select=item_id,quantity&order=item_id.asc",
    );
    expect(await repo.grantItem("user-1", "shell-bell", 2)).toEqual({
      itemId: "shell-bell",
      quantity: 3,
    });
    expect(calls[1]).toEqual({
      url: "https://example.supabase.co/rest/v1/rpc/grant_item",
      body: { p_user_id: "user-1", p_item_id: "shell-bell", p_quantity: 2 },
    });
  });

  it("grants an event reward through grant_event_reward and lists event materials (ADR-0190)", async () => {
    const calls: Array<{ url: string; body?: unknown }> = [];
    const fakeFetch = (async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({
        url: String(url),
        ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}),
      });
      if (String(url).includes("/rpc/grant_event_reward")) {
        return new Response(
          JSON.stringify({
            outcome: "granted",
            kind: "material",
            item_id: "starshard",
            quantity: 1,
            balance: 2,
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify([{ materials: { starshard: 2, peat: 4 } }]), {
        status: 200,
      });
    }) as typeof fetch;
    const repo = createSupabaseRepository(env, fakeFetch);
    const granted = await repo.grantEventReward({
      userId: "user-1",
      grantKey: "perseids-2027:starshard:0",
      eventId: "perseids-2027",
      itemId: "starshard",
      quantity: 1,
      now: Date.UTC(2027, 1, 1),
    });
    expect(granted).toEqual({
      outcome: "granted",
      itemId: "starshard",
      quantity: 1,
      balance: 2,
      capped: false,
    });
    expect(calls[0]?.url).toBe("https://example.supabase.co/rest/v1/rpc/grant_event_reward");
    expect(calls[0]?.body).toMatchObject({
      p_user_id: "user-1",
      p_grant_key: "perseids-2027:starshard:0",
      p_event_id: "perseids-2027",
      p_kind: "material",
      p_item_id: "starshard",
      p_quantity: 1,
    });
    expect(await repo.listEventMaterials("user-1")).toEqual([
      { materialId: "peat", quantity: 4 },
      { materialId: "starshard", quantity: 2 },
    ]);
    expect(calls[1]?.url).toBe(
      "https://example.supabase.co/rest/v1/profiles?id=eq.user-1&select=materials",
    );
  });

  it("maps trade_buy_cosmetic and the event grant count (ADR-0191)", async () => {
    const calls: Array<{ url: string; body?: unknown }> = [];
    const fakeFetch = (async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({
        url: String(url),
        ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}),
      });
      if (String(url).includes("/rpc/trade_buy_cosmetic")) {
        return new Response(
          JSON.stringify({
            outcome: "purchased",
            kind: "cosmetic",
            title: "starwatcher",
            material_id: "starshard",
            material_quantity: 3,
            material_balance: 1,
            price: 0,
            shells: 12,
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify([{ grant_key: "perseids-2027:starshard:0" }]), {
        status: 200,
      });
    }) as typeof fetch;
    const repo = createSupabaseRepository(env, fakeFetch);
    const bought = await repo.tradeBuyCosmetic({
      userId: "user-1",
      requestId: "req-cosmetic-001",
      sku: "cosmetic:starwatcher",
      title: "starwatcher",
      materialId: "starshard",
      quantity: 3,
      now: Date.UTC(2027, 1, 1),
    });
    expect(bought).toEqual({
      outcome: "purchased",
      shells: 12,
      title: "starwatcher",
      materialId: "starshard",
      quantity: 3,
      balance: 1,
    });
    expect(calls[0]?.url).toBe("https://example.supabase.co/rest/v1/rpc/trade_buy_cosmetic");
    expect(calls[0]?.body).toMatchObject({
      p_user_id: "user-1",
      p_request_id: "req-cosmetic-001",
      p_sku: "cosmetic:starwatcher",
      p_title: "starwatcher",
      p_material_id: "starshard",
      p_quantity: 3,
    });
    expect(await repo.countEventGrants("user-1", "perseids-2027", "starshard")).toBe(1);
    expect(calls[1]?.url).toBe(
      "https://example.supabase.co/rest/v1/event_grants?user_id=eq.user-1&event_id=eq.perseids-2027&kind=eq.material&item_id=eq.starshard&select=grant_key",
    );
  });

  it("maps a trade_buy purchase and an insufficient_shells refusal (ADR-0151)", async () => {
    const requests: Array<{ url: string; body: unknown }> = [];
    const fakeFetch = (async (url: string | URL | Request, init?: RequestInit) => {
      requests.push({ url: String(url), body: JSON.parse(String(init?.body)) });
      const outcome = String(init?.body).includes("req-poor-0001")
        ? { outcome: "insufficient_shells", shells: 5, price: 40 }
        : {
            outcome: "purchased",
            kind: "item",
            item_id: "storm-totem",
            quantity: 1,
            shells: 60,
            price: 40,
          };
      return new Response(JSON.stringify(outcome), { status: 200 });
    }) as typeof fetch;
    const repo = createSupabaseRepository(env, fakeFetch);
    const bought = await repo.tradeBuy({
      userId: "user-1",
      requestId: "req-buy-0001",
      sku: "item:storm-totem",
      kind: "item",
      price: 40,
      itemId: "storm-totem",
      amount: 0,
      now: Date.UTC(2027, 0, 1),
    });
    expect(bought).toEqual({
      outcome: "purchased",
      shells: 60,
      price: 40,
      itemId: "storm-totem",
      quantity: 1,
    });
    expect(requests[0]?.url).toBe("https://example.supabase.co/rest/v1/rpc/trade_buy");
    expect(requests[0]?.body).toMatchObject({
      p_user_id: "user-1",
      p_request_id: "req-buy-0001",
      p_sku: "item:storm-totem",
      p_kind: "item",
      p_price: 40,
      p_item_id: "storm-totem",
      p_creature_id: null,
      p_egg_id: null,
      p_text: null,
      p_amount: 0,
    });

    const poor = await repo.tradeBuy({
      userId: "user-1",
      requestId: "req-poor-0001",
      sku: "item:storm-totem",
      kind: "item",
      price: 40,
      itemId: "storm-totem",
      amount: 0,
      now: Date.UTC(2027, 0, 1),
    });
    expect(poor).toEqual({ outcome: "insufficient_shells", shells: 5, price: 40 });
  });

  it("calls set_creature_orders and maps orders back onto the creature", async () => {
    const requests: Array<{ url: string; body: unknown }> = [];
    const saved: Orders = {
      overexert: "never",
      rules: [{ if: [{ "self.hp.below": 25 }], do: "withdraw" }],
    };
    const fakeFetch = (async (url: string | URL | Request, init?: RequestInit) => {
      requests.push({ url: String(url), body: JSON.parse(String(init?.body)) });
      return new Response(
        JSON.stringify({
          outcome: "updated",
          creature: {
            id: "c1",
            owner_id: "user-1",
            species_id: "bognewt",
            stats: { vigor: 5, bite: 5, guard: 5, wits: 5 },
            care: 0,
            care_day: null,
            status: "home",
            ko_until: null,
            created_at: "2027-01-01T00:00:00.000Z",
            orders: saved,
          },
        }),
        { status: 200 },
      );
    }) as typeof fetch;
    const repo = createSupabaseRepository(env, fakeFetch);
    const result = await repo.setCreatureOrders({
      userId: "user-1",
      creatureId: "c1",
      orders: saved,
    });
    expect(requests[0]).toEqual({
      url: "https://example.supabase.co/rest/v1/rpc/set_creature_orders",
      body: { p_user_id: "user-1", p_creature_id: "c1", p_orders: saved },
    });
    expect(result.outcome).toBe("updated");
    if (result.outcome === "updated") {
      expect(result.creature.orders).toEqual(saved);
    }
  });

  it("throws when award_progress refuses the batch, so callers can log it", async () => {
    const fakeFetch = (async () =>
      new Response(JSON.stringify({ outcome: "invalid" }), { status: 200 })) as typeof fetch;
    const repo = createSupabaseRepository(env, fakeFetch);
    await expect(
      repo.awardProgress("user-1", [{ target: { partner: true }, source: "scout", xp: 10, tp: 0 }]),
    ).rejects.toThrow("award_progress: invalid");
  });
});
