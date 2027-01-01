import { isTraitId } from "@wildweb/shared";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app";
import { buildChallengeV2Combatant } from "../src/challenge";
import { grantTraitSafely } from "../src/traits";
import { MemoryGameRepository, TEST_EXTENSION_ORIGIN } from "./helpers";

// Creature traits on the Worker (ADR-0290).

const NOW = 1_800_000_000_000;
const GAME_SEED = "test-game-seed";

function setup() {
  const now = () => NOW;
  const repository = new MemoryGameRepository(now);
  const app = createApp({
    tokenVerifier: async (token) =>
      token === "token-user" ? { userId: "user-1", displayName: "Ada" } : null,
    turnstileVerifier: async () => true,
    repository,
    logger: { info: () => {}, warn: () => {}, error: () => {} },
    gameSeed: GAME_SEED,
    now,
    rateLimiter: { consume: async () => ({ allowed: true, retryAfterSeconds: 0 }) },
  });
  const env = { EXTENSION_ORIGIN: TEST_EXTENSION_ORIGIN };
  const request = (path: string, init: RequestInit = {}, token: string | null = "token-user") => {
    const headers = new Headers(init.headers);
    if (token) headers.set("Authorization", `Bearer ${token}`);
    return app.request(path, { ...init, headers }, env);
  };
  const signup = () =>
    request("/auth/complete-signup", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ turnstileToken: "good-captcha" }),
    });
  return { repository, request, signup };
}

describe("creature traits (ADR-0290)", () => {
  it("gives the starter a trait at hatch and lists it on /me", async () => {
    const ctx = setup();
    expect((await ctx.request("/me/hatch", { method: "POST" }, null)).status).toBe(401);
    await ctx.signup();
    const hatch = await ctx.request("/me/hatch", { method: "POST" });
    expect(hatch.status).toBe(201);
    const body = (await hatch.json()) as {
      creature: { id: string; speciesId: string; trait?: string };
    };
    expect(isTraitId(body.creature.trait)).toBe(true);

    const me = await ctx.request("/me");
    const listed = (await me.json()) as { creatures: Array<{ id: string; trait?: string }> };
    const mine = listed.creatures.find((c) => c.id === body.creature.id);
    expect(mine?.trait).toBe(body.creature.trait);
  });

  it("never replaces a trait the creature already has", async () => {
    const ctx = setup();
    await ctx.signup();
    const hatch = (await (await ctx.request("/me/hatch", { method: "POST" })).json()) as {
      creature: { id: string; trait: string };
    };
    const other = isTraitId("warden") && hatch.creature.trait === "warden" ? "raider" : "warden";
    const granted = await grantTraitSafely(ctx.repository, {
      userId: "user-1",
      creatureId: hatch.creature.id,
      trait: other,
    });
    expect(granted?.trait).toBe(hatch.creature.trait);
  });

  it("ignores an invalid trait id and a missing creature", async () => {
    const ctx = setup();
    expect(
      await grantTraitSafely(ctx.repository, {
        userId: "user-1",
        creatureId: crypto.randomUUID(),
        trait: "not-a-trait",
      }),
    ).toBeNull();
    expect(
      await grantTraitSafely(ctx.repository, {
        userId: "user-1",
        creatureId: crypto.randomUUID(),
        trait: "warden",
      }),
    ).toBeNull();
  });

  it("hands the stored trait to the v2 combatant and ignores unknown ids", () => {
    const attacker = {
      creatureId: crypto.randomUUID(),
      speciesId: "bognewt",
      stats: { vigor: 6, bite: 4, guard: 4, wits: 4 },
      trait: "warden",
    };
    expect(buildChallengeV2Combatant(attacker, { nowMs: NOW }).trait).toBe("warden");
    expect(
      buildChallengeV2Combatant({ ...attacker, trait: "not-a-trait" }, { nowMs: NOW }).trait,
    ).toBeUndefined();
  });
});
