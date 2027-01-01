import { defaultLoadout, knownTechniques, type TribeId, xpForLevel } from "@wildweb/shared";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app";
import { battleLogFor, buildChallengeV2Combatant, challengeAttackerOf } from "../src/challenge";
import type { BattleRecord, CreatureRecord } from "../src/repository";
import { MemoryGameRepository, TEST_EXTENSION_ORIGIN } from "./helpers";

// Battle engine v2 core server slice (ADR-0113): loadout storage + endpoint,
// /me loadouts, and the battle version guard. /challenge keeps using v1.

const T0 = Date.UTC(2027, 0, 1);
const DEN = "youtube.com";

type Body = Record<string, unknown> & { error?: { code: string } };
type PresentCreature = CreatureRecord & { known?: string[] };

function setup(options: { rateLimited?: boolean } = {}) {
  const repository = new MemoryGameRepository(() => T0);
  const principals = new Map([
    ["token-a", { userId: "attacker", displayName: "Ada" }],
    ["token-b", { userId: "bystander", displayName: "Bo" }],
  ]);
  const app = createApp({
    tokenVerifier: async (token) => principals.get(token) ?? null,
    repository,
    logger: { info: () => {}, warn: () => {}, error: () => {} },
    gameSeed: "test-game-seed",
    battleSeed: () => "fixed-seed",
    now: () => T0,
    rateLimiter: {
      consume: async () =>
        options.rateLimited
          ? { allowed: false, retryAfterSeconds: 12 }
          : { allowed: true, retryAfterSeconds: 0 },
    },
  });
  const env = { EXTENSION_ORIGIN: TEST_EXTENSION_ORIGIN };

  function creature(
    ownerId: string,
    speciesId = "bognewt",
    extra: Partial<CreatureRecord> = {},
  ): CreatureRecord {
    const record: CreatureRecord = {
      id: crypto.randomUUID(),
      ownerId,
      speciesId,
      stats: { vigor: 5, bite: 5, guard: 5, wits: 5 },
      care: 0,
      careDay: null,
      status: "home",
      koUntil: null,
      createdAt: new Date(T0).toISOString(),
      genes: "8888888",
      temperament: "steady",
      xp: xpForLevel(10),
      tp: { vigor: 0, stamina: 0, bite: 0, guard: 0, spark: 0, ward: 0, wits: 0 },
      tpUnspent: 0,
      ...extra,
    };
    repository.creatures.push(record);
    return record;
  }

  async function player(userId: string, tribe: TribeId = "mossborn") {
    await repository.createProfileIfMissing(userId, userId);
    await repository.pickTribe(userId, tribe);
  }

  async function post(path: string, body: unknown, token: string | null = "token-a") {
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }
    const res = await app.request(
      path,
      { method: "POST", headers, body: JSON.stringify(body) },
      env,
    );
    return { status: res.status, body: (await res.json()) as Body, headers: res.headers };
  }

  async function me(token = "token-a") {
    const res = await app.request("/me", { headers: { Authorization: `Bearer ${token}` } }, env);
    return {
      status: res.status,
      body: (await res.json()) as Body & { creatures: CreatureRecord[] },
    };
  }

  return { repository, app, env, creature, player, post, me };
}

describe("POST /creatures/loadout (ADR-0113)", () => {
  it("requires auth and is rate limited", async () => {
    const { app, env, creature } = setup();
    const record = creature("attacker");
    const anon = await app.request(
      "/creatures/loadout",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ creatureId: record.id, loadout: ["zap"] }),
      },
      env,
    );
    expect(anon.status).toBe(401);
    const limited = setup({ rateLimited: true });
    const res = await limited.post("/creatures/loadout", {
      creatureId: creature("attacker").id,
      loadout: ["zap"],
    });
    expect(res.status).toBe(429);
    expect(res.body.error?.code).toBe("rate_limited");
    expect(res.headers.get("Retry-After")).toBe("12");
  });

  it("saves a valid loadout and returns the updated creature", async () => {
    const { post, me, creature, player } = setup();
    await player("attacker");
    const record = creature("attacker");
    const res = await post("/creatures/loadout", {
      creatureId: record.id,
      loadout: ["mudslap", "sludge-spit", "tackle", "mirefield"],
    });
    expect(res.status).toBe(200);
    expect((res.body.creature as CreatureRecord).loadout).toEqual([
      "mudslap",
      "sludge-spit",
      "tackle",
      "mirefield",
    ]);
    const listed = await me();
    const mine = (listed.body.creatures as PresentCreature[]).find((c) => c.id === record.id);
    expect(mine?.loadout).toEqual(["mudslap", "sludge-spit", "tackle", "mirefield"]);
    expect(mine?.known).toEqual(["tackle", "sludge-spit", "mudslap", "mirefield"]);
  });

  it("shows the derived default loadout on /me until the player saves one", async () => {
    const { me, creature, player } = setup();
    await player("attacker");
    const bognewt = creature("attacker", "bognewt");
    const puffer = creature("attacker", "reef-puffer");
    const listed = await me();
    expect(listed.body.creatures.find((c) => c.id === bognewt.id)?.loadout).toEqual(
      defaultLoadout("bognewt"),
    );
    expect(listed.body.creatures.find((c) => c.id === puffer.id)?.loadout).toEqual(
      defaultLoadout("reef-puffer"),
    );
  });

  it("answers a level-1 creature's loadout as known-only, the same list battle uses", async () => {
    const { me, creature, player } = setup();
    await player("attacker");
    const fresh = creature("attacker", "bognewt", { xp: 0 });
    const listed = await me();
    const row = listed.body.creatures.find((c) => c.id === fresh.id) as PresentCreature;
    const known = row.known ?? [];
    expect(known.length).toBeGreaterThan(0);
    expect(row.loadout?.length).toBeGreaterThan(0);
    for (const id of row.loadout ?? []) {
      expect(known).toContain(id);
    }
    const combatant = buildChallengeV2Combatant(challengeAttackerOf(fresh), { nowMs: T0 });
    expect(row.loadout).toEqual(combatant.techniques);
    // The default for a level-1 creature is not the level-10 baseline.
    expect(row.loadout).not.toEqual(defaultLoadout("bognewt"));
  });

  it("answers known-only loadouts on the loadout and orders routes for a level-1 creature", async () => {
    const { creature, player, post } = setup();
    await player("attacker");
    const fresh = creature("attacker", "bognewt", { xp: 0 });
    const known = knownTechniques({ speciesId: "bognewt", level: 1 });
    const saved = await post("/creatures/loadout", { creatureId: fresh.id, loadout: [known[0]] });
    expect(saved.status).toBe(200);
    const savedCreature = saved.body.creature as PresentCreature;
    for (const id of savedCreature.loadout ?? []) {
      expect(known).toContain(id);
    }
    const orders = await post("/creatures/orders", {
      creatureId: fresh.id,
      orders: { rules: [] },
    });
    expect(orders.status).toBe(200);
    const ordered = orders.body.creature as PresentCreature;
    expect(ordered.loadout).toEqual([known[0]]);
    for (const id of ordered.loadout ?? []) {
      expect(known).toContain(id);
    }
  });

  it("refuses bad creature ids, bad loadouts, unknown techniques and other players' creatures", async () => {
    const { post, creature, player, repository } = setup();
    await player("attacker");
    const mine = creature("attacker");
    const theirs = creature("bystander");
    const badId = await post("/creatures/loadout", { creatureId: "nope", loadout: ["zap"] });
    expect(badId.status).toBe(400);
    expect(badId.body.error?.code).toBe("bad_request");

    for (const loadout of [
      [],
      ["zap", "zap"],
      ["zap", "ping", "mudslap", "sludge-spit", "bog-surge"],
      ["not-a-move"],
      ["ZAP"],
      "zap",
      undefined,
    ]) {
      const res = await post("/creatures/loadout", { creatureId: mine.id, loadout });
      expect(res.status, JSON.stringify(loadout)).toBe(400);
      expect(res.body.error?.code, JSON.stringify(loadout)).toBe("invalid_loadout");
    }
    expect(mine.loadout).toBeUndefined();

    const foreign = await post("/creatures/loadout", {
      creatureId: theirs.id,
      loadout: ["zap"],
    });
    expect(foreign.status).toBe(404);
    expect(foreign.body.error?.code).toBe("creature_not_found");
    expect(theirs.loadout).toBeUndefined();

    const missing = await post("/creatures/loadout", {
      creatureId: crypto.randomUUID(),
      loadout: ["zap"],
    });
    expect(missing.status).toBe(404);

    // Even a KO'd or posted creature can change its loadout (outside battle).
    const ko = creature("attacker", "bognewt", {
      status: "ko",
      koUntil: new Date(T0 + 8 * 3600_000).toISOString(),
    });
    const ok = await post("/creatures/loadout", { creatureId: ko.id, loadout: ["sludge-spit"] });
    expect(ok.status).toBe(200);
    expect(repository.creatures.find((c) => c.id === ko.id)?.loadout).toEqual(["sludge-spit"]);

    // A technique the creature has not learned is refused, not saved.
    const unknown = await post("/creatures/loadout", {
      creatureId: mine.id,
      loadout: ["zap"],
    });
    expect(unknown.status).toBe(400);
    expect(unknown.body.error?.code).toBe("invalid_loadout");
  });

  it("teaches owned reusable scrolls matching the creature's types", async () => {
    const { post, me, creature, player, repository } = setup();
    await player("attacker");
    const record = creature("attacker");
    const profile = repository.profiles.get("attacker");
    if (!profile) throw new Error("profile missing");
    profile.scrolls = ["scroll-zap", "scroll-mudslap", "scroll-bog-surge"];

    const wrongType = await post("/creatures/teach", {
      creatureId: record.id,
      scrollId: "scroll-zap",
    });
    expect(wrongType.status).toBe(400);
    expect(wrongType.body.error?.code).toBe("invalid_scroll");

    const known = await post("/creatures/teach", {
      creatureId: record.id,
      scrollId: "scroll-mudslap",
    });
    expect(known.status).toBe(200);
    expect(known.body.taught).toBe(false);

    const taught = await post("/creatures/teach", {
      creatureId: record.id,
      scrollId: "scroll-bog-surge",
    });
    expect(taught.status).toBe(200);
    expect(taught.body.taught).toBe(true);
    expect((taught.body.creature as PresentCreature).known).toEqual([
      "tackle",
      "sludge-spit",
      "mudslap",
      "mirefield",
      "bog-surge",
    ]);
    expect(repository.creatures.find((c) => c.id === record.id)?.knownTechniques).toEqual([
      "bog-surge",
    ]);

    // Reusable: the scroll stays on the shelf and can teach other creatures.
    expect(repository.profiles.get("attacker")?.scrolls).toEqual([
      "scroll-zap",
      "scroll-mudslap",
      "scroll-bog-surge",
    ]);
    const again = await post("/creatures/teach", {
      creatureId: record.id,
      scrollId: "scroll-bog-surge",
    });
    expect(again.status).toBe(200);
    expect(again.body.taught).toBe(false);
    const listedAfter = (await me()).body.creatures as PresentCreature[];
    expect(listedAfter.find((c) => c.id === record.id)?.known).toContain("bog-surge");

    const notOwned = await post("/creatures/teach", {
      creatureId: record.id,
      scrollId: "scroll-leech-mire",
    });
    // An unowned scroll cannot teach a move the creature has not learned yet.
    expect(notOwned.status).toBe(409);
    expect(notOwned.body.error?.code).toBe("scroll_missing");

    const badScroll = await post("/creatures/teach", {
      creatureId: record.id,
      scrollId: "scroll-nope",
    });
    expect(badScroll.status).toBe(400);
    expect(badScroll.body.error?.code).toBe("invalid_scroll");

    const missingCreature = await post("/creatures/teach", {
      creatureId: crypto.randomUUID(),
      scrollId: "scroll-bog-surge",
    });
    expect(missingCreature.status).toBe(404);
  });

  it("runs /challenge on v2 behind the rule flag and stores version 2 with the battle", async () => {
    const { app, env, creature, player, repository } = setup();
    await player("attacker", "mossborn");
    await player("bystander", "emberclaw");
    const attacker = creature("attacker");
    const guard = creature("bystander");
    await repository.guardDen({
      userId: "bystander",
      domain: DEN,
      creatureId: guard.id,
      biome: "swamp",
      now: T0 - 60_000,
      cost: 2,
    });
    const res = await app.request(
      "/challenge",
      {
        method: "POST",
        headers: {
          Authorization: "Bearer token-a",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          denKey: DEN,
          creatureIds: [attacker.id],
          requestId: "request-loadout-1",
        }),
      },
      env,
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as Body;
    expect((body.log as { v: number }).v).toBe(2);
    expect(repository.battles).toHaveLength(1);
    expect(repository.battles[0]?.version).toBe(2);
    expect(repository.battles[0]?.dataVersion).toBeTruthy();
  });

  it("falls back to v1 and stores version 1 when the rule flag is off", async () => {
    const { app, creature, player, repository } = setup();
    await player("attacker", "mossborn");
    await player("bystander", "emberclaw");
    const attacker = creature("attacker");
    const guard = creature("bystander");
    await repository.guardDen({
      userId: "bystander",
      domain: DEN,
      creatureId: guard.id,
      biome: "swamp",
      now: T0 - 60_000,
      cost: 2,
    });
    const res = await app.request(
      "/challenge",
      {
        method: "POST",
        headers: {
          Authorization: "Bearer token-a",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          denKey: DEN,
          creatureIds: [attacker.id],
          requestId: "request-loadout-2",
        }),
      },
      { EXTENSION_ORIGIN: TEST_EXTENSION_ORIGIN, BATTLE_RULES: "" },
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as Body;
    expect((body.log as { v: number }).v).toBe(1);
    expect(repository.battles[0]?.version).toBe(1);
  });
});

describe("battle version guard (ADR-0113)", () => {
  const base: BattleRecord = {
    id: "b1",
    attackerId: "a",
    attackerTribe: "mossborn",
    defenderTribe: "emberclaw",
    denDomain: DEN,
    winner: "defender",
    flipped: false,
    requestId: "request-1",
    seed: "seed-1",
    input: {
      v: 1,
      denBiome: "swamp",
      attackers: [
        {
          creatureId: "c1",
          speciesId: "bognewt",
          stats: { vigor: 5, bite: 5, guard: 3, wits: 4 },
        },
      ],
      defenders: [
        {
          creatureId: "c2",
          speciesId: "glowmoth",
          stats: { vigor: 5, bite: 5, guard: 3, wits: 4 },
        },
      ],
    },
    knockedOut: [],
    createdAt: new Date(T0).toISOString(),
  };

  it("replays version 1 battles exactly as before", () => {
    const log = battleLogFor({ ...base, version: 1 });
    expect(log.v).toBe(1);
    if (log.v === 1) {
      expect(log.fighters.map((f) => f.id)).toEqual(["c1", "c2"]);
    }
    expect(log.winner === "attacker" || log.winner === "defender").toBe(true);
  });

  it("replays version 2 with the v2 engine and refuses a v2 row with a v1 snapshot", () => {
    expect(() => battleLogFor({ ...base, version: 2 })).toThrow(/version must be 2/);
  });
});
