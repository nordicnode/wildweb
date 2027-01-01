import { describe, expect, it } from "vitest";
import { createSupabaseRepository } from "../src/supabase-repository";

const env = {
  SUPABASE_URL: "https://example.supabase.co/",
  SUPABASE_SERVICE_ROLE_KEY: "service-role-key",
};

function fakeSupabase(payloads: unknown[]) {
  const requests: Array<{ url: string; body: Record<string, unknown> }> = [];
  const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
    const raw = String(init?.body ?? "{}");
    requests.push({
      url: String(url),
      body: raw === "{}" ? {} : (JSON.parse(raw) as Record<string, unknown>),
    });
    return new Response(JSON.stringify(payloads.shift()), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }) as typeof fetch;
  return { requests, repo: createSupabaseRepository(env, fetchImpl) };
}

const NOW = Date.UTC(2027, 0, 1, 12);

describe("Supabase repository: materials (ADR-0145)", () => {
  it("forage_material passes the den key and the Worker's rolled material", async () => {
    const { requests, repo } = fakeSupabase([
      { outcome: "foraged", material: "peat", count: 3, forages_today: 2 },
    ]);
    const result = await repo.forageMaterial({
      userId: "user-1",
      denKey: "wilds:abc",
      material: "peat",
      day: "2027-01-01",
      dailyCap: 20,
      now: NOW,
    });
    expect(requests[0]?.url).toBe("https://example.supabase.co/rest/v1/rpc/forage_material");
    expect(requests[0]?.body).toEqual({
      p_user_id: "user-1",
      p_den_key: "wilds:abc",
      p_material: "peat",
      p_day: "2027-01-01",
      p_daily_cap: 20,
      p_now: "2027-01-01T12:00:00.000Z",
    });
    expect(result).toEqual({ outcome: "foraged", material: "peat", count: 3, foragesToday: 2 });
  });

  it("maps a refused forage to its outcome", async () => {
    const { repo } = fakeSupabase([{ outcome: "already_foraged" }, { outcome: "daily_cap" }]);
    const once = await repo.forageMaterial({
      userId: "user-1",
      denKey: "wilds:abc",
      material: "peat",
      day: "2027-01-01",
      dailyCap: 20,
      now: NOW,
    });
    expect(once.outcome).toBe("already_foraged");
    const cap = await repo.forageMaterial({
      userId: "user-1",
      denKey: "wilds:def",
      material: "peat",
      day: "2027-01-01",
      dailyCap: 20,
      now: NOW,
    });
    expect(cap.outcome).toBe("daily_cap");
  });

  it("grant_material adds a cleanse material and listMaterials reads the shared wallet", async () => {
    const { requests, repo } = fakeSupabase([
      { outcome: "granted", count: 2 },
      [{ materials: { peat: 1, blightshard: 2, reed: 0 } }],
    ]);
    const granted = await repo.grantMaterial("user-1", "blightshard", 2, NOW);
    expect(requests[0]?.url).toBe("https://example.supabase.co/rest/v1/rpc/grant_material");
    expect(requests[0]?.body).toEqual({
      p_user_id: "user-1",
      p_material: "blightshard",
      p_count: 2,
      p_now: "2027-01-01T12:00:00.000Z",
    });
    expect(granted).toEqual({ outcome: "granted", material: "blightshard", count: 2 });

    const inventory = await repo.listMaterials("user-1");
    expect(requests[1]?.url).toContain("profiles?id=eq.user-1&select=materials");
    // Sorted, positive counts only: the wallet is profiles.materials (ADR-0145).
    expect(inventory).toEqual([
      { material: "blightshard", count: 2 },
      { material: "peat", count: 1 },
    ]);
  });
});
