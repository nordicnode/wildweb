import { describe, expect, it } from "vitest";
import { createApp } from "../src/app";
import { MemoryGameRepository, TEST_EXTENSION_ORIGIN } from "./helpers";

// Backlog B-02 (ADR-0305): `/me` grants the one-time 30 Shells starter kit.

function appWith(repository: MemoryGameRepository) {
  return createApp({
    tokenVerifier: async (token) => (token === "good-token" ? { userId: "user-1", displayName: null } : null),
    logger: { info: () => {}, warn: () => {}, error: () => {} },
    rateLimiter: { consume: async () => ({ allowed: true, retryAfterSeconds: 0 }) },
    repository,
  });
}

const env = { EXTENSION_ORIGIN: TEST_EXTENSION_ORIGIN };
const headers = { Authorization: "Bearer good-token" };

type Me = {
  profile: { shells?: number } | null;
  starterKit?: { shells: number; grantedAt: string | null };
};

describe("starter kit on /me", () => {
  it("grants 30 Shells once and reports the starter kit", async () => {
    const repository = new MemoryGameRepository();
    await repository.createProfileIfMissing("user-1", "Ada");
    const app = appWith(repository);

    const first = (await (await app.request("/me", { headers }, env)).json()) as Me;
    expect(first.profile?.shells).toBe(30);
    expect(first.starterKit?.shells).toBe(30);
    expect(typeof first.starterKit?.grantedAt).toBe("string");

    const second = (await (await app.request("/me", { headers }, env)).json()) as Me;
    expect(second.profile?.shells).toBe(30);
    expect(second.starterKit?.grantedAt).toBe(first.starterKit?.grantedAt);
  });

  it("does not call the grant RPC once the kit has been granted", async () => {
    const repository = new MemoryGameRepository();
    await repository.createProfileIfMissing("user-1", "Ada");
    let calls = 0;
    const grant = repository.grantStarterKit.bind(repository);
    repository.grantStarterKit = async (userId, nowMs) => {
      calls += 1;
      return grant(userId, nowMs);
    };
    const app = appWith(repository);
    await app.request("/me", { headers }, env);
    expect(calls).toBe(1);
    await app.request("/me", { headers }, env);
    await app.request("/me", { headers }, env);
    expect(calls).toBe(1);
  });

  it("leaves a new profile's other Shells alone and never grants twice", async () => {
    const repository = new MemoryGameRepository();
    const profile = await repository.createProfileIfMissing("user-1", "Ada");
    profile.shells = 15;
    const app = appWith(repository);
    const first = (await (await app.request("/me", { headers }, env)).json()) as Me;
    expect(first.profile?.shells).toBe(45);
    const second = (await (await app.request("/me", { headers }, env)).json()) as Me;
    expect(second.profile?.shells).toBe(45);
  });
});
