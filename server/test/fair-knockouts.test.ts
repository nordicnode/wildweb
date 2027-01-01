import { KO_RECOVERY_MS, type StatBlock, type TribeId, xpForLevel } from "@wildweb/shared";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app";
import type { CreatureRecord } from "../src/repository";
import { MemoryGameRepository, TEST_EXTENSION_ORIGIN } from "./helpers";

// Fair knockouts (ADR-0142): "one creature stays home" on a first loss, so a
// first loss never knocks out the whole roster. A repeat loss is unchanged.

const T0 = Date.UTC(2027, 0, 1);
const MINUTE = 60_000;
const DEN = "youtube.com";
const SEED = "fixed-battle-seed";
const STRONG: StatBlock = { vigor: 10, bite: 12, guard: 6, wits: 8 };
const WEAK: StatBlock = { vigor: 1, bite: 1, guard: 1, wits: 1 };

type ChallengeBody = {
  winner: "attacker" | "defender";
  knockedOut: string[];
  stayedHome: string[];
  koUntil: string | null;
};

function setup() {
  let nowMs = T0;
  const repository = new MemoryGameRepository(() => nowMs);
  const principals = new Map([
    ["token-attacker", { userId: "attacker", displayName: "Ada" }],
    ["token-defender", { userId: "defender", displayName: "Bo" }],
  ]);
  const app = createApp({
    tokenVerifier: async (token) => principals.get(token) ?? null,
    repository,
    logger: { info: () => {}, warn: () => {}, error: () => {} },
    gameSeed: "test-game-seed",
    battleSeed: () => SEED,
    now: () => nowMs,
    rateLimiter: { consume: async () => ({ allowed: true, retryAfterSeconds: 0 }) },
  });
  const env = { EXTENSION_ORIGIN: TEST_EXTENSION_ORIGIN, BATTLE_RULES: "" };

  function creature(ownerId: string, stats: StatBlock, strong: boolean) {
    const record: CreatureRecord = {
      id: crypto.randomUUID(),
      ownerId,
      speciesId: "bognewt",
      stats: { ...stats },
      care: 0,
      careDay: null,
      status: "home",
      koUntil: null,
      createdAt: new Date(T0).toISOString(),
      genes: strong ? "fffffff" : "0000000",
      temperament: "steady",
      xp: xpForLevel(strong ? 50 : 1),
      tp: { vigor: 0, stamina: 0, bite: 0, guard: 0, spark: 0, ward: 0, wits: 0 },
      tpUnspent: 0,
    };
    repository.creatures.push(record);
    return record;
  }

  async function player(userId: string, tribe: TribeId) {
    await repository.createProfileIfMissing(userId, userId);
    await repository.pickTribe(userId, tribe);
  }

  async function challenge(creatureIds: string[], requestId: string) {
    const res = await app.request(
      "/challenge",
      {
        method: "POST",
        headers: {
          Authorization: "Bearer token-attacker",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ denKey: DEN, creatureIds, requestId }),
      },
      env,
    );
    expect(res.status).toBe(200);
    return (await res.json()) as ChallengeBody;
  }

  return {
    repository,
    creature,
    player,
    challenge,
    advance: (ms: number) => {
      nowMs += ms;
    },
  };
}

describe("fair knockouts on a challenge loss (ADR-0142)", () => {
  it("spares one creature on a first loss with a 3-creature squad, then knocks the team out on a repeat loss", async () => {
    const ctx = setup();
    await ctx.player("attacker", "mossborn");
    await ctx.player("defender", "emberclaw");
    const guard = ctx.creature("defender", STRONG, true);
    const posted = await ctx.repository.guardDen({
      userId: "defender",
      creatureId: guard.id,
      domain: DEN,
      biome: "jungle",
      cost: 0,
      now: T0,
    });
    expect(posted.outcome).toBe("guarded");

    const squad = [
      ctx.creature("attacker", WEAK, false),
      ctx.creature("attacker", WEAK, false),
      ctx.creature("attacker", WEAK, false),
    ];
    ctx.advance(MINUTE);
    const first = await ctx.challenge(
      squad.map((c) => c.id),
      "fair-00000001",
    );
    expect(first.winner).toBe("defender");
    // The last creature in squad order (the reserve) stayed home.
    expect(first.stayedHome).toEqual([squad[2]?.id]);
    expect([...first.knockedOut].sort()).toEqual([squad[0]?.id, squad[1]?.id].sort());
    expect(squad[0]?.status).toBe("ko");
    expect(squad[1]?.status).toBe("ko");
    expect(squad[2]).toMatchObject({ status: "home", koUntil: null });
    // The 8 h KO is unchanged for the two that rested.
    expect(first.koUntil).toBe(new Date(T0 + MINUTE + KO_RECOVERY_MS).toISOString());

    // Repeat loss: the previous challenge was also a loss, so the team rests.
    ctx.advance(5 * MINUTE);
    const again = await ctx.challenge([squad[2]?.id as string], "fair-00000002");
    expect(again.winner).toBe("defender");
    expect(again.stayedHome).toEqual([]);
    expect(again.knockedOut).toEqual([squad[2]?.id]);
    expect(squad[2]?.status).toBe("ko");
  });

  it("spares nobody when another healthy creature is already at home", async () => {
    const ctx = setup();
    await ctx.player("attacker", "mossborn");
    await ctx.player("defender", "emberclaw");
    const guard = ctx.creature("defender", STRONG, true);
    await ctx.repository.guardDen({
      userId: "defender",
      creatureId: guard.id,
      domain: DEN,
      biome: "jungle",
      cost: 0,
      now: T0,
    });
    const squad = [ctx.creature("attacker", WEAK, false), ctx.creature("attacker", WEAK, false)];
    const atHome = ctx.creature("attacker", WEAK, false);
    ctx.advance(MINUTE);
    const res = await ctx.challenge(
      squad.map((c) => c.id),
      "fair-00000003",
    );
    expect(res.winner).toBe("defender");
    expect(res.stayedHome).toEqual([]);
    expect([...res.knockedOut].sort()).toEqual(squad.map((c) => c.id).sort());
    expect(atHome.status).toBe("home");
  });
});
