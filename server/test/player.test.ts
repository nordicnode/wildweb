import { createRng, SPECIES, SPECIES_IDS, trainerNameFromSeed } from "@wildweb/shared";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app";
import { createCaptureLogger } from "../src/logging";
import { base64UrlEncodeText, MemoryGameRepository, TEST_EXTENSION_ORIGIN } from "./helpers";

const NOW = 1_800_000_000_000;
const GAME_SEED = "test-game-seed";

function setup(
  options: { rateLimit?: number; loggerRecords?: Parameters<typeof createCaptureLogger>[0] } = {},
) {
  const now = () => NOW;
  const repository = new MemoryGameRepository(now);
  const principals = new Map([
    ["token-user", { userId: "user-1", displayName: "Ada" }],
    ["token-other", { userId: "user-2", displayName: null }],
  ]);
  const logger = options.loggerRecords
    ? createCaptureLogger(options.loggerRecords)
    : { info: () => {}, warn: () => {}, error: () => {} };
  const app = createApp({
    tokenVerifier: async (token) => principals.get(token) ?? null,
    turnstileVerifier: async (token) => token === "good-captcha",
    repository,
    logger,
    gameSeed: GAME_SEED,
    now,
    ...(options.rateLimit !== undefined
      ? {
          rateLimit: options.rateLimit,
          rateLimiter: {
            consume: async () => ({ allowed: true, retryAfterSeconds: 0 }),
          },
        }
      : {
          rateLimiter: {
            consume: async () => ({ allowed: true, retryAfterSeconds: 0 }),
          },
        }),
  });
  const env = {
    EXTENSION_ORIGIN: TEST_EXTENSION_ORIGIN,
  };
  return { app, env, repository };
}

function request(
  app: ReturnType<typeof setup>["app"],
  env: ReturnType<typeof setup>["env"],
  path: string,
  init: RequestInit = {},
  token: string | null = "token-user",
) {
  const headers = new Headers(init.headers);
  if (token) {
    headers.set("Authorization", `Bearer ${token}`);
  }
  return app.request(path, { ...init, headers }, env);
}

async function signup(
  app: ReturnType<typeof setup>["app"],
  env: ReturnType<typeof setup>["env"],
  token = "token-user",
) {
  return request(
    app,
    env,
    "/auth/complete-signup",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ turnstileToken: "good-captcha" }),
    },
    token,
  );
}

describe("M1-6a player endpoints auth", () => {
  it("returns 401 without a token on all four endpoints", async () => {
    const { app, env } = setup();
    for (const [path, method] of [
      ["/me", "GET"],
      ["/auth/complete-signup", "POST"],
      ["/me/tribe", "POST"],
      ["/me/hatch", "POST"],
    ] as const) {
      const res = await request(app, env, path, { method }, null);
      expect(res.status, path).toBe(401);
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe("unauthorized");
    }
  });

  it("rate limits player actions per account with Retry-After", async () => {
    const { app, env } = setup();
    const limitedApp = createApp({
      tokenVerifier: async () => ({ userId: "user-rl", displayName: null }),
      turnstileVerifier: async () => true,
      repository: new MemoryGameRepository(() => NOW),
      logger: { info: () => {}, warn: () => {}, error: () => {} },
      rateLimiter: {
        consume: async () => ({ allowed: false, retryAfterSeconds: 17 }),
      },
    });
    const res = await limitedApp.request(
      "/me/tribe",
      {
        method: "POST",
        headers: {
          Authorization: "Bearer token",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ tribeId: "mossborn" }),
      },
      env,
    );
    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toBe("17");
    const limitedSignup = await limitedApp.request(
      "/auth/complete-signup",
      {
        method: "POST",
        headers: { Authorization: "Bearer token", "Content-Type": "application/json" },
        body: JSON.stringify({ turnstileToken: "x" }),
      },
      env,
    );
    expect(limitedSignup.status).toBe(429);
    // Sanity: the un-limited app is usable.
    expect((await signup(app, env)).status).toBe(200);
  });
});

describe("POST /auth/complete-signup", () => {
  it("rejects a missing or invalid Turnstile token with 400", async () => {
    const { app, env } = setup();
    const missing = await request(app, env, "/auth/complete-signup", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(missing.status).toBe(400);
    expect(((await missing.json()) as { error: { code: string } }).error.code).toBe(
      "turnstile_failed",
    );

    const invalid = await request(app, env, "/auth/complete-signup", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ turnstileToken: "bad-captcha" }),
    });
    expect(invalid.status).toBe(400);
    expect(((await invalid.json()) as { error: { code: string } }).error.code).toBe(
      "turnstile_failed",
    );

    const malformed = await request(app, env, "/auth/complete-signup", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "not json",
    });
    expect(malformed.status).toBe(400);
  });

  it("creates the profile once with a generated trainer name, never the provider name", async () => {
    // The stub principal carries displayName "Ada" (as a Google/GitHub token
    // would); signup must ignore it (board task #71, ADR-0586).
    const { app, env, repository } = setup();
    const first = await signup(app, env);
    expect(first.status).toBe(200);
    const firstBody = (await first.json()) as {
      profile: { id: string; displayName: string; freeRenameAvailable?: boolean };
    };
    expect(firstBody.profile.id).toBe("user-1");
    expect(firstBody.profile.displayName).toBe(trainerNameFromSeed("user-1"));
    expect(firstBody.profile.displayName).not.toBe("Ada");
    expect(firstBody.profile.freeRenameAvailable).toBe(true);

    const second = await signup(app, env);
    expect(second.status).toBe(200);
    expect(repository.profiles.size).toBe(1);
    expect(repository.profiles.get("user-1")?.displayName).toBe(trainerNameFromSeed("user-1"));
  });

  it("seeds the same generated name when the JWT has no name at all", async () => {
    const { app, env } = setup();
    const res = await signup(app, env, "token-other");
    expect(res.status).toBe(200);
    const body = (await res.json()) as { profile: { displayName: string } };
    expect(body.profile.displayName).toBe(trainerNameFromSeed("user-2"));
  });
});

describe("GET /me", () => {
  it("returns profile null before signup and the profile + creatures after", async () => {
    const { app, env } = setup();
    const before = await request(app, env, "/me");
    expect(before.status).toBe(200);
    expect(await before.json()).toEqual({
      userId: "user-1",
      profile: null,
      firstWildReady: false,
      creatures: [],
      eggs: [],
      scrolls: [],
      clan: null,
      clanCooldownUntil: null,
      guardedDens: [],
      inventory: [],
    });

    await signup(app, env);
    await request(app, env, "/me/tribe", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ tribeId: "mossborn" }),
    });
    const hatch = await request(app, env, "/me/hatch", { method: "POST" });
    expect(hatch.status).toBe(201);
    const hatched = (await hatch.json()) as { creature: { id: string } };

    const after = await request(app, env, "/me");
    const body = (await after.json()) as {
      userId: string;
      profile: {
        displayName: string;
        tribeId: string;
        hatchedAt: string | null;
        firstCatchAt: string | null;
      };
      firstWildReady: boolean;
      creatures: Array<{ id: string }>;
    };
    expect(body.userId).toBe("user-1");
    expect(body.profile.displayName).toBe(trainerNameFromSeed("user-1"));
    expect(body.profile.tribeId).toBe("mossborn");
    expect(body.profile.hatchedAt).not.toBeNull();
    expect(body.creatures).toHaveLength(1);
    expect(body.creatures[0]?.id).toBe(hatched.creature.id);
    // Hatched and nothing caught yet: the first wild creature is owed (ADR-0127).
    expect(body.profile.firstCatchAt).toBeNull();
    expect(body.firstWildReady).toBe(true);
  });

  it("carries the tribe nudge before the pick, so the bonus shows first (O8)", async () => {
    const { app, env, repository } = setup();
    for (const [id, tribe] of [
      ["fixture-1", "mossborn"],
      ["fixture-2", "mossborn"],
      ["fixture-3", "tidewalkers"],
    ] as const) {
      await repository.createProfileIfMissing(id, "Fixture");
      await repository.pickTribe(id, tribe);
    }
    await signup(app, env);
    const before = (await (await request(app, env, "/me")).json()) as {
      tribeNudge?: {
        smallestTribe: string;
        counts: Record<string, number>;
        standings: Array<{ tribe: string; underdog: boolean }>;
      };
    };
    expect(before.tribeNudge).toEqual({
      smallestTribe: "emberclaw",
      counts: { mossborn: 2, emberclaw: 0, tidewalkers: 1 },
      standings: [],
    });
    await request(app, env, "/me/tribe", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ tribeId: "emberclaw" }),
    });
    const after = (await (await request(app, env, "/me")).json()) as {
      tribeNudge?: unknown;
    };
    expect(after.tribeNudge).toBeUndefined();
  });
});

describe("POST /me/tribe", () => {
  it("rejects unknown tribes with 400", async () => {
    const { app, env } = setup();
    await signup(app, env);
    const res = await request(app, env, "/me/tribe", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ tribeId: "atlantis" }),
    });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("invalid_tribe");
  });

  it("allows one pick, rejects a second pick and a switch with 409", async () => {
    const { app, env, repository } = setup();
    await signup(app, env);
    const pick = await request(app, env, "/me/tribe", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ tribeId: "mossborn" }),
    });
    expect(pick.status).toBe(200);

    for (const tribeId of ["mossborn", "emberclaw"]) {
      const again = await request(app, env, "/me/tribe", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tribeId }),
      });
      expect(again.status).toBe(409);
      expect(((await again.json()) as { error: { code: string } }).error.code).toBe("tribe_locked");
    }
    expect(repository.profiles.get("user-1")?.tribeId).toBe("mossborn");
  });

  it("names the smallest tribe as the nudge from profile counts", async () => {
    const { app, env, repository } = setup();
    const seedMembers = async (
      userIds: string[],
      tribe: "mossborn" | "emberclaw" | "tidewalkers",
    ) => {
      for (const id of userIds) {
        await repository.createProfileIfMissing(id, "Fixture");
        await repository.pickTribe(id, tribe);
      }
    };
    await seedMembers(["fixture-1", "fixture-2"], "mossborn");
    await seedMembers(["fixture-3"], "tidewalkers");

    await signup(app, env);
    const pick = await request(app, env, "/me/tribe", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ tribeId: "mossborn" }),
    });
    expect(pick.status).toBe(200);
    const body = (await pick.json()) as {
      nudge: { smallestTribe: string; counts: Record<string, number> };
    };
    expect(body.nudge.counts).toEqual({ mossborn: 3, emberclaw: 0, tidewalkers: 1 });
    expect(body.nudge.smallestTribe).toBe("emberclaw");
  });

  it("requires a profile first", async () => {
    const { app, env } = setup();
    const res = await request(app, env, "/me/tribe", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ tribeId: "mossborn" }),
    });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("profile_required");
  });
});

describe("POST /me/hatch", () => {
  it("hatches a valid starter with the documented seeded roll and rejects a second hatch", async () => {
    const { app, env, repository } = setup();
    await signup(app, env);
    const first = await request(app, env, "/me/hatch", { method: "POST" });
    expect(first.status).toBe(201);
    const body = (await first.json()) as {
      creature: { speciesId: string; stats: Record<string, number>; care: number };
    };

    const seed = `starter:${GAME_SEED}:user-1`;
    const speciesIndex = createRng(`${seed}:species`).nextInt(0, SPECIES_IDS.length);
    const expectedSpecies = SPECIES_IDS[speciesIndex];
    expect(expectedSpecies).toBeDefined();
    expect(body.creature.speciesId).toBe(expectedSpecies);
    const expectedStats = {} as Record<string, number>;
    const base = SPECIES[expectedSpecies as keyof typeof SPECIES].baseStats;
    const rng = createRng(`${seed}:stats`);
    for (const key of ["vigor", "bite", "guard", "wits"] as const) {
      expectedStats[key] = Math.max(1, base[key] + rng.nextInt(-1, 2));
    }
    expect(body.creature.stats).toEqual(expectedStats);
    expect(body.creature.care).toBe(0);

    const second = await request(app, env, "/me/hatch", { method: "POST" });
    expect(second.status).toBe(409);
    expect(((await second.json()) as { error: { code: string } }).error.code).toBe(
      "already_hatched",
    );
    expect(repository.creatures).toHaveLength(1);
  });

  it("no longer grants the retired smallest-tribe Care bonus (ADR-0160)", async () => {
    const { app, env } = setup();
    await signup(app, env);
    await request(app, env, "/me/tribe", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ tribeId: "mossborn" }),
    });
    const hatch = await request(app, env, "/me/hatch", { method: "POST" });
    expect(hatch.status).toBe(201);
    const body = (await hatch.json()) as { creature: { care: number } };
    expect(body.creature.care).toBe(0);
  });

  it("requires a profile first", async () => {
    const { app, env } = setup();
    const res = await request(app, env, "/me/hatch", { method: "POST" });
    expect(res.status).toBe(409);
  });
});

describe("POST /me/rename (one free rename, board task #71)", () => {
  async function rename(
    app: ReturnType<typeof setup>["app"],
    env: ReturnType<typeof setup>["env"],
    name: unknown,
    token = "token-user",
  ) {
    return request(
      app,
      env,
      "/me/rename",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name }),
      },
      token,
    );
  }

  it("renames once for free, then refuses a second free rename", async () => {
    const { app, env, repository } = setup();
    await signup(app, env);
    const res = await rename(app, env, "  Moss   Runner ");
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      profile: { displayName: string; freeRenameAvailable?: boolean };
    };
    expect(body.profile.displayName).toBe("Moss Runner");
    expect(body.profile.freeRenameAvailable).toBe(false);
    expect(repository.profiles.get("user-1")?.displayName).toBe("Moss Runner");
    // No Shells were charged: the free rename is not a Trader purchase.
    expect(repository.profiles.get("user-1")?.shells ?? 0).toBe(0);

    const second = await rename(app, env, "Other Name");
    expect(second.status).toBe(409);
    expect(((await second.json()) as { error: { code: string } }).error.code).toBe(
      "free_rename_used",
    );
    expect(repository.profiles.get("user-1")?.displayName).toBe("Moss Runner");
  });

  it("does not spend the free rename on a taken or invalid name", async () => {
    const { app, env, repository } = setup();
    await signup(app, env);
    await signup(app, env, "token-other");
    const takenName = repository.profiles.get("user-2")?.displayName as string;

    const taken = await rename(app, env, takenName.toLowerCase());
    expect(taken.status).toBe(409);
    expect(((await taken.json()) as { error: { code: string } }).error.code).toBe(
      "trainer_name_taken",
    );

    const invalid = await rename(app, env, "x".repeat(21));
    expect(invalid.status).toBe(400);
    expect(((await invalid.json()) as { error: { code: string } }).error.code).toBe(
      "invalid_trainer_name",
    );

    const ok = await rename(app, env, "Still Free");
    expect(ok.status).toBe(200);
  });

  it("needs a profile first and a token", async () => {
    const { app, env } = setup();
    const noProfile = await rename(app, env, "Early Name");
    expect(noProfile.status).toBe(409);
    expect(((await noProfile.json()) as { error: { code: string } }).error.code).toBe(
      "profile_required",
    );
    const noToken = await request(
      app,
      env,
      "/me/rename",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "Early Name" }),
      },
      null,
    );
    expect(noToken.status).toBe(401);
  });
});

describe("log hygiene", () => {
  it("never logs tokens, emails, display names or Turnstile tokens", async () => {
    const records: Parameters<typeof createCaptureLogger>[0] = [];
    const { app, env } = setup({ loggerRecords: records });
    const res = await request(app, env, "/auth/complete-signup?email=secret%40example.com", {
      method: "POST",
      headers: {
        Authorization: "Bearer token-user",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ turnstileToken: "good-captcha" }),
    });
    expect(res.status).toBe(200);
    const serialized = JSON.stringify(records);
    expect(serialized).not.toContain("token-user");
    expect(serialized).not.toContain("good-captcha");
    expect(serialized).not.toContain("secret@example.com");
    expect(serialized).not.toContain("Ada");
  });
});

describe("supabase auth metadata", () => {
  it("ignores user_metadata name keys: the principal never carries a provider name", async () => {
    const { createHs256Verifier } = await import("../src/auth");
    const secret = "test-secret";
    const header = base64UrlEncodeText(JSON.stringify({ alg: "HS256", typ: "JWT" }));
    const body = base64UrlEncodeText(
      JSON.stringify({
        sub: "user-meta",
        exp: Math.floor(Date.now() / 1000) + 3600,
        name: "Grace Hopper",
        full_name: "Grace Hopper",
        user_name: "gracehopper",
        user_metadata: {
          name: "Grace Hopper",
          full_name: "  Grace   Hopper  ",
          user_name: "gracehopper",
        },
      }),
    );
    const key = await crypto.subtle.importKey(
      "raw",
      new TextEncoder().encode(secret),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"],
    );
    const signature = await crypto.subtle.sign(
      "HMAC",
      key,
      new TextEncoder().encode(`${header}.${body}`),
    );
    const signatureSegment = btoa(String.fromCharCode(...new Uint8Array(signature)))
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/, "");
    const principal = await createHs256Verifier(secret)(`${header}.${body}.${signatureSegment}`);
    expect(principal).toEqual({ userId: "user-meta", displayName: null });
  });
});
