import { describe, expect, it } from "vitest";
import { createSupabaseRepository } from "../src/supabase-repository";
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
});
