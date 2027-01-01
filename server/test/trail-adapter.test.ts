import { describe, expect, it } from "vitest";
import { createSupabaseRepository } from "../src/supabase-repository";

// The Supabase adapter for migration 0061 (onboarding O4, ADR-0128): trail_save,
// quest_pin_systems, the new quest_state fields and the profile columns.

const env = {
  SUPABASE_URL: "https://example.supabase.co/",
  SUPABASE_SERVICE_ROLE_KEY: "service-role-key",
};
const NOW = Date.UTC(2027, 0, 4, 12);
const PLAYER_ID = "11111111-1111-4111-8111-111111111111";

type Handler = (name: string, body: Record<string, unknown>) => unknown;

function fakeRepository(handler: Handler) {
  const requests: Array<{ name: string; body: Record<string, unknown> }> = [];
  const fakeFetch = (async (url: string | URL | Request, init?: RequestInit) => {
    const name = String(url).includes("/rpc/")
      ? (String(url).split("/rpc/")[1] ?? "")
      : (String(url).split("/rest/v1/")[1] ?? "");
    const body = (init?.body ? JSON.parse(String(init.body)) : {}) as Record<string, unknown>;
    requests.push({ name, body });
    return new Response(JSON.stringify(handler(name, body)), { status: 200 });
  }) as typeof fetch;
  return { repository: createSupabaseRepository(env, fakeFetch), requests };
}

const baseState = {
  outcome: "ok",
  week_seed: "0123456789abcdef0123456789abcdef",
  shells: 5,
  reroll_slot: null,
  day_counters: {},
  week_counters: {},
  claims: [],
  streak: null,
};

describe("Supabase repository onboarding progress adapter", () => {
  it("sends trail_save its arguments and maps the saved record to ISO times", async () => {
    const { repository, requests } = fakeRepository(() => ({
      outcome: "saved",
      trail: { done: 5, steps: 3, skipped_at: "2027-01-04T12:00:00+00:00", show_everything: true },
    }));
    const result = await repository.saveTrail({
      userId: PLAYER_ID,
      done: 4,
      steps: 2,
      skipped: true,
      showEverything: null,
      now: NOW,
    });
    expect(requests).toEqual([
      {
        name: "trail_save",
        body: {
          p_user_id: PLAYER_ID,
          p_done: 4,
          p_steps: 2,
          p_skipped: true,
          p_show_everything: null,
          p_now: "2027-01-04T12:00:00.000Z",
        },
      },
    ]);
    expect(result).toEqual({
      outcome: "saved",
      trail: { done: 5, steps: 3, skippedAt: "2027-01-04T12:00:00.000Z", showEverything: true },
    });
  });

  it("maps trail_save refusals", async () => {
    for (const [outcome, expected] of [
      ["invalid", "invalid"],
      ["profile_missing", "profile_missing"],
    ] as const) {
      const { repository } = fakeRepository(() => ({ outcome }));
      expect(
        await repository.saveTrail({
          userId: PLAYER_ID,
          done: 0,
          steps: 0,
          skipped: false,
          showEverything: false,
          now: NOW,
        }),
      ).toEqual({ outcome: expected });
    }
  });

  it("pins quest systems and answers what is pinned, or null for a missing profile", async () => {
    const { repository, requests } = fakeRepository(() => ({
      outcome: "pinned",
      daily_systems: 15,
      weekly_systems: null,
    }));
    expect(
      await repository.pinQuestSystems({
        userId: PLAYER_ID,
        day: 20822,
        week: 2975,
        daily: 15,
        weekly: null,
        now: NOW,
      }),
    ).toEqual({ daily: 15, weekly: null });
    expect(requests[0]).toEqual({
      name: "quest_pin_systems",
      body: {
        p_user_id: PLAYER_ID,
        p_day: 20822,
        p_week: 2975,
        p_daily: 15,
        p_weekly: null,
        p_now: "2027-01-04T12:00:00.000Z",
      },
    });
    const missing = fakeRepository(() => ({ outcome: "profile_missing" }));
    expect(
      await missing.repository.pinQuestSystems({
        userId: PLAYER_ID,
        day: 1,
        week: 1,
        daily: 15,
        weekly: 15,
        now: NOW,
      }),
    ).toBeNull();
  });

  it("reads the onboarding fields of quest_state, and none from an older database", async () => {
    const input = {
      userId: PLAYER_ID,
      day: 20822,
      week: 2975,
      weekStartDay: 20822,
      weekSeed: "0123456789abcdef0123456789abcdef",
      now: NOW,
    };
    const withFields = fakeRepository(() => ({
      ...baseState,
      hatched_at: "2027-01-04T10:00:00+00:00",
      trail: { done: 8, steps: 1, skipped_at: null, show_everything: false },
      daily_systems: 47,
      weekly_systems: null,
    }));
    const state = await withFields.repository.questState(input);
    expect(state?.onboarding).toEqual({
      hatchedAt: "2027-01-04T10:00:00+00:00",
      trail: { done: 8, steps: 1, skippedAt: null, showEverything: false },
      dailySystems: 47,
      weeklySystems: null,
    });
    const older = fakeRepository(() => baseState);
    const oldState = await older.repository.questState(input);
    expect(oldState).not.toBeNull();
    expect(oldState && "onboarding" in oldState).toBe(false);
  });

  it("maps the profile's trail columns, and leaves them out before 0061", async () => {
    const row = {
      id: PLAYER_ID,
      display_name: "Ada",
      tribe_id: "mossborn",
      tribe_picked_at: null,
      energy: 12,
      energy_updated_at: "2027-01-04T10:00:00+00:00",
      hatched_at: null,
      created_at: "2027-01-04T10:00:00+00:00",
      smallest_tribe_bonus: false,
      shells: 0,
    };
    const after = fakeRepository(() => [
      {
        ...row,
        trail_done: 1,
        trail_steps: 31,
        trail_skipped_at: null,
        trail_show_everything: false,
      },
    ]);
    expect((await after.repository.getProfile(PLAYER_ID))?.trail).toEqual({
      done: 1,
      steps: 31,
      skippedAt: null,
      showEverything: false,
    });
    const before = fakeRepository(() => [row]);
    const profile = await before.repository.getProfile(PLAYER_ID);
    expect(profile).not.toBeNull();
    expect(profile && "trail" in profile).toBe(false);
  });
});
