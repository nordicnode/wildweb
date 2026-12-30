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
      } else if (String(url).endsWith("/rpc/den_snapshot")) {
        payload = [{ domain: "youtube.com", owner_tribe: "mossborn" }];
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

    expect(await repo.listDenSnapshot(now)).toEqual([
      { domain: "youtube.com", ownerTribe: "mossborn" },
    ]);
    expect(await repo.decayDens(now)).toEqual({
      expiredGuards: 1,
      densUpdated: 3,
      densCleared: 1,
      densPruned: 2,
    });
    expect(requests.map((r) => r.url.split("/rpc/")[1])).toEqual([
      "scout_den",
      "guard_den",
      "den_snapshot",
      "decay_dens",
    ]);
    expect(requests[0]?.body).toMatchObject({ p_egg_species_id: "canopy-howler", p_cost: 1 });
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
