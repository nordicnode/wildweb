import { type HeartLedger, type WorldPulse } from "@wildweb/shared";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app";
import type { CreatureRecord } from "../src/repository";
import { MemoryGameRepository, TEST_EXTENSION_ORIGIN } from "./helpers";

// The Heart history ledger and season story chapters (ADR-0280): GET
// /blight/history carries the Hearts of this and the last seven weeks with
// damage by tribe and clan, the player's own part, who broke each one, the
// region named and the season chapters.

const START = Date.UTC(2027, 0, 4, 0, 5);
const USER = "user-1";
const OTHER = "user-2";

function setup(options: { rateLimited?: boolean } = {}) {
  let nowMs = START;
  const now = () => nowMs;
  const repository = new MemoryGameRepository(now);
  let limiterCalls = 0;
  const app = createApp({
    tokenVerifier: async (token) =>
      token === "token-user"
        ? { userId: USER, displayName: "Ada" }
        : token === "token-other"
          ? { userId: OTHER, displayName: "Bo" }
          : null,
    repository,
    logger: { info: () => {}, warn: () => {}, error: () => {} },
    now,
    battleSeed: () => "heart-ledger-seed-0001",
    rateLimiter: {
      consume: async () => {
        limiterCalls += 1;
        return options.rateLimited
          ? { allowed: false, retryAfterSeconds: 9 }
          : { allowed: true, retryAfterSeconds: 0 };
      },
    },
  });
  const env = { EXTENSION_ORIGIN: TEST_EXTENSION_ORIGIN };
  const request = (path: string, token: string | null = "token-user") => {
    const headers = new Headers();
    if (token) headers.set("Authorization", `Bearer ${token}`);
    return app.request(path, { headers }, env);
  };
  let counter = 0;
  async function addCreature(owner: string, tribe: "mossborn" | "emberclaw" | "tidewalkers") {
    if (!repository.profiles.has(owner)) {
      await repository.createProfileIfMissing(owner, owner === USER ? "Ada" : "Bo");
      const profile = repository.profiles.get(owner);
      if (profile) profile.tribeId = tribe;
    }
    const record: CreatureRecord = {
      id: crypto.randomUUID(),
      ownerId: owner,
      speciesId: "bognewt",
      stats: { vigor: 6, bite: 4, guard: 4, wits: 4 },
      care: 0,
      careDay: null,
      status: "home",
      koUntil: null,
      createdAt: new Date(START - 30 * 86_400_000).toISOString(),
    };
    repository.creatures.push(record);
    return record;
  }
  async function heartId(): Promise<{ id: number; maxHp: number }> {
    const res = await request("/world", null);
    const body = (await res.json()) as { pulse: WorldPulse };
    const heart = body.pulse.state.blight?.hearts[0];
    if (!heart) throw new Error("no heart placed");
    return { id: heart.id, maxHp: heart.maxHp };
  }
  return {
    repository,
    addCreature,
    heartId,
    history: (token: string | null = "token-user") => request("/blight/history", token),
    strike: (body: unknown, token = "token-user") =>
      app.request(
        "/hearts/strike",
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify(body),
        },
        env,
      ),
    nextRequestId: () => `ledger-request-${++counter}`,
    setNow: (ms: number) => {
      nowMs = ms;
    },
    limiterCalls: () => limiterCalls,
  };
}

describe("GET /blight/history", () => {
  it("requires sign-in and goes through the rate limiter", async () => {
    const ctx = setup();
    expect((await ctx.history(null)).status).toBe(401);
    const limited = setup({ rateLimited: true });
    expect((await limited.history()).status).toBe(429);
    expect(limited.limiterCalls()).toBe(1);
  });

  it("starts with this week's Hearts and no chapters", async () => {
    const ctx = setup();
    // The pulse places this week's Hearts; the ledger reads them back.
    await ctx.heartId();
    const res = await ctx.history();
    expect(res.status).toBe(200);
    const body = (await res.json()) as HeartLedger;
    expect(body.week).toBe(Math.floor(START / 3_600_000 / 168));
    expect(body.seasonStartWeek).toBe(Math.floor(body.week / 4) * 4);
    expect(body.chapters).toEqual([]);
    expect(body.hearts.length).toBeGreaterThanOrEqual(1);
    const heart = body.hearts[0];
    expect(heart?.hp).toBe(heart?.maxHp);
    expect(heart?.myDamage).toBe(0);
    expect(heart?.chapter).toBeNull();
  });

  it("records damage by tribe, the breaking blow and the season chapter", async () => {
    const ctx = setup();
    const mine = await ctx.addCreature(USER, "mossborn");
    const theirs = await ctx.addCreature(OTHER, "emberclaw");
    const heart = await ctx.heartId();
    const live = ctx.repository.hearts[0];
    if (!live) throw new Error("no heart in the memory repository");
    live.hp = 100;

    const first = await ctx.strike({
      heartId: heart.id,
      creatureIds: [mine.id],
      requestId: ctx.nextRequestId(),
    });
    expect(first.status).toBe(200);
    // The second striker lands the breaking blow.
    live.hp = 1;
    ctx.setNow(START + 60_000);
    const second = await ctx.strike(
      {
        heartId: heart.id,
        creatureIds: [theirs.id],
        requestId: ctx.nextRequestId(),
      },
      "token-other",
    );
    expect(second.status).toBe(200);

    const ledger = (await (await ctx.history()).json()) as HeartLedger;
    const row = ledger.hearts.find((h) => h.id === heart.id);
    expect(row).toBeDefined();
    expect(row?.hp).toBe(0);
    expect(row?.damage).toBe(heart.maxHp);
    expect(row?.tribes.map((t) => t.tribe).sort()).toEqual(["emberclaw", "mossborn"]);
    expect(row?.myDamage).toBeGreaterThan(0);
    expect(row?.myStrikes).toBe(1);
    expect(row?.chapter).toBe(1);
    expect(ledger.chapters).toHaveLength(1);
    expect(ledger.chapters[0]).toMatchObject({
      chapter: 1,
      heartId: heart.id,
      biome: row?.biome,
    });
    expect(ledger.chapters[0]?.brokenByTribe).toBe("emberclaw");
    // For the other player, the breaking blow was theirs.
    const other = (await (await ctx.history("token-other")).json()) as HeartLedger;
    expect(other.hearts.find((h) => h.id === heart.id)?.brokenByMe).toBe(true);
    expect(ledger.hearts.find((h) => h.id === heart.id)?.brokenByMe).toBe(false);
  });
});
