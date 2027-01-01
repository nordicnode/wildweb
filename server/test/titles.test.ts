import { PAID_TITLE_SLUGS, xpForLevel } from "@wildweb/shared";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app";
import type { CreatureRecord } from "../src/repository";
import { MemoryGameRepository, TEST_EXTENSION_ORIGIN } from "./helpers";

// Titles and milestones ledger (ADR-0260): GET /me/titles and POST /me/titles/equip.

const T0 = Date.UTC(2027, 0, 1, 12, 0, 0);

type Body = Record<string, unknown> & { error?: { code: string } };

interface TitlesResponse {
  facts: Record<string, number>;
  titles: Array<{
    id: string;
    name: string;
    earned: boolean;
    progress: number;
    goal: number;
    earnedAt: string | null;
  }>;
  earned: number;
  total: number;
  next: { id: string } | null;
  line: string;
  equipped: string | null;
  equippedName: string | null;
  owned: string[];
}

function setup() {
  let nowMs = T0;
  const repository = new MemoryGameRepository(() => nowMs);
  const principals = new Map([["token-a", { userId: "ada", displayName: "Ada" }]]);
  const app = createApp({
    tokenVerifier: async (token) => principals.get(token) ?? null,
    repository,
    logger: { info: () => {}, warn: () => {}, error: () => {} },
    gameSeed: "test-game-seed",
    battleSeed: () => "fixed-seed",
    now: () => nowMs,
    rateLimiter: { consume: async () => ({ allowed: true, retryAfterSeconds: 0 }) },
  });
  const env = { EXTENSION_ORIGIN: TEST_EXTENSION_ORIGIN };

  function creature(level: number): CreatureRecord {
    const record: CreatureRecord = {
      id: crypto.randomUUID(),
      ownerId: "ada",
      speciesId: "bognewt",
      stats: { vigor: 3, bite: 2, guard: 2, wits: 1 },
      care: 0,
      careDay: null,
      status: "home",
      koUntil: null,
      createdAt: new Date(T0).toISOString(),
      xp: xpForLevel(level),
    };
    repository.creatures.push(record);
    return record;
  }

  async function titles(): Promise<TitlesResponse> {
    const res = await app.request(
      "/me/titles",
      { headers: { Authorization: "Bearer token-a" } },
      env,
    );
    expect(res.status).toBe(200);
    return (await res.json()) as TitlesResponse;
  }

  async function equip(titleId: unknown): Promise<{ status: number; body: Body }> {
    const res = await app.request(
      "/me/titles/equip",
      {
        method: "POST",
        headers: { Authorization: "Bearer token-a", "Content-Type": "application/json" },
        body: JSON.stringify({ titleId }),
      },
      env,
    );
    return { status: res.status, body: (await res.json()) as Body };
  }

  return {
    repository,
    creature,
    titles,
    equip,
    setNow: (ms: number) => {
      nowMs = ms;
    },
  };
}

describe("titles ledger (ADR-0260)", () => {
  it("a new trainer has no titles and the ledger points at the first one", async () => {
    const ctx = setup();
    await ctx.repository.createProfileIfMissing("ada", "Ada");
    const body = await ctx.titles();
    expect(body.earned).toBe(0);
    expect(body.total).toBe(8);
    expect(body.next?.id).toBe("first-steps");
    expect(body.line).toBe(
      "0 of 8 titles earned. Next: First Steps — Raise a creature to level 5. (0 of 5)",
    );
    expect(body.equipped).toBeNull();
  });

  it("a level-10 creature, a dens win and a tribe earn titles and record them once", async () => {
    const ctx = setup();
    await ctx.repository.createProfileIfMissing("ada", "Ada");
    await ctx.repository.pickTribe("ada", "mossborn");
    ctx.creature(10);
    ctx.repository.battles.push({
      id: "b1",
      attackerId: "ada",
      attackerTribe: "mossborn",
      defenderTribe: "emberclaw",
      denDomain: "youtube.com",
      winner: "attacker",
      flipped: true,
      requestId: "req-00000001",
      seed: "seed",
      input: {},
      knockedOut: [],
      createdAt: new Date(T0).toISOString(),
    } as unknown as (typeof ctx.repository.battles)[number]);
    const first = await ctx.titles();
    expect(first.earned).toBe(4);
    expect(first.titles.filter((t) => t.earned).map((t) => t.id)).toEqual([
      "first-steps",
      "rising-star",
      "den-claimer",
      "tribe-member",
    ]);
    expect(first.next?.id).toBe("champion");
    expect(first.facts).toMatchObject({ topLevel: 10, densTaken: 1, tribePicked: 1 });

    // Recorded in the ledger on the first read and never moved afterwards.
    ctx.setNow(T0 + 60_000);
    const second = await ctx.titles();
    expect(second.titles.find((t) => t.id === "rising-star")?.earnedAt).toBe(
      new Date(T0).toISOString(),
    );
    expect((await ctx.repository.listPlayerTitles("ada")).map((r) => r.titleId).sort()).toEqual([
      "den-claimer",
      "first-steps",
      "rising-star",
      "tribe-member",
    ]);
  });

  it("equips an earned title, a bought Trader title, and clears it", async () => {
    const ctx = setup();
    await ctx.repository.createProfileIfMissing("ada", "Ada");
    ctx.creature(5);
    await ctx.titles();

    const earned = await ctx.equip("first-steps");
    expect(earned.status).toBe(200);
    expect(earned.body).toMatchObject({
      equipped: "first-steps",
      equippedName: "First Steps",
      line: "Title equipped: First Steps.",
    });
    expect(ctx.repository.profiles.get("ada")?.title).toBe("first-steps");

    const unearned = await ctx.equip("champion");
    expect(unearned.status).toBe(400);
    expect(unearned.body.error?.code).toBe("title_not_earned");

    const paidSlug = PAID_TITLE_SLUGS[0] as string;
    const notOwned = await ctx.equip(paidSlug);
    expect(notOwned.status).toBe(400);

    // A bought title (a recorded Trader purchase) can be equipped too.
    ctx.repository.trades.set("ada:req-buy-1", {
      outcome: "purchased",
      shells: 10,
      price: 90,
      title: paidSlug,
    });
    const bought = await ctx.equip(paidSlug);
    expect(bought.status).toBe(200);
    expect(ctx.repository.profiles.get("ada")?.title).toBe(paidSlug);
    expect((await ctx.titles()).owned).toContain(paidSlug);

    const cleared = await ctx.equip(null);
    expect(cleared.status).toBe(200);
    expect(cleared.body).toMatchObject({ equipped: null, line: "Title cleared." });
    expect(ctx.repository.profiles.get("ada")?.title).toBeNull();
  });

  it("rejects a missing or malformed title id", async () => {
    const ctx = setup();
    await ctx.repository.createProfileIfMissing("ada", "Ada");
    expect((await ctx.equip(42)).status).toBe(400);
    expect((await ctx.equip("not-a-title")).status).toBe(400);
  });
});
