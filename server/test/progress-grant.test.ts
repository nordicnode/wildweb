import { bridgeBattleStats, readProgress, XP_AWARDS, xpForLevel } from "@wildweb/shared";
import { describe, expect, it } from "vitest";
import { combatantStats } from "../src/challenge";
import { buildGrant, grantXp, grantXpSafely } from "../src/progress";
import type { CreatureRecord } from "../src/repository";
import { MemoryGameRepository } from "./helpers";

// The Worker path of grantXp (ADR-0040): what quests (L4) and later reward
// sources call to give a creature XP. It goes through the same award_progress
// clamps as play (the memory repository mirrors the SQL).

const T0 = Date.UTC(2027, 0, 1);

function setup() {
  const repository = new MemoryGameRepository(() => T0);
  const make = (ownerId: string, extra: Partial<CreatureRecord> = {}): CreatureRecord => {
    const record: CreatureRecord = {
      id: crypto.randomUUID(),
      ownerId,
      speciesId: "bognewt",
      stats: { vigor: 5, bite: 5, guard: 5, wits: 5 },
      care: 0,
      careDay: null,
      status: "home",
      koUntil: null,
      createdAt: new Date(T0).toISOString(),
      genes: "8888888",
      temperament: "steady",
      xp: 0,
      tp: { vigor: 0, stamina: 0, bite: 0, guard: 0, spark: 0, ward: 0, wits: 0 },
      tpUnspent: 0,
      ...extra,
    };
    repository.creatures.push(record);
    return record;
  };
  return { repository, make };
}

describe("grantXp (server path)", () => {
  it("grants a quest's XP to a named creature and reports the level it reached", async () => {
    const { repository, make } = setup();
    make("u1");
    const second = make("u1", { xp: xpForLevel(4) });
    const update = await grantXp(
      repository,
      "u1",
      second.id,
      "quest",
      xpForLevel(6) - xpForLevel(4),
    );
    // Levels 4 -> 6 pay 2 TP each (ADR-0141) on top of the award's own TP.
    expect(update).toEqual({
      creatureId: second.id,
      xp: xpForLevel(6),
      tpUnspent: 4,
      level: 6,
    });
    expect(second.xp).toBe(xpForLevel(6));
    expect(repository.awards.at(-1)?.awards).toEqual([
      {
        target: { creatureId: second.id },
        source: "quest",
        xp: xpForLevel(6) - xpForLevel(4),
        tp: 0,
      },
    ]);
  });

  it("gives the partner (the first creature) XP and TP, and uses source defaults", async () => {
    const { repository, make } = setup();
    const starter = make("u1");
    make("u1");
    // 30 XP: level 1 -> 3, so 2 award TP + 2 TP per level.
    const quest = await grantXp(repository, "u1", { partner: true }, "quest", { xp: 30, tp: 2 });
    expect(quest).toMatchObject({ creatureId: starter.id, xp: 30, tpUnspent: 6, level: 3 });
    // 30 -> 70 XP: level 3 -> 4 (1 level): 1 battle TP + 2 level TP.
    const win = await grantXp(repository, "u1", { creatureId: starter.id }, "battleWin");
    expect(win).toMatchObject({ xp: 30 + XP_AWARDS.battleWin.xp, tpUnspent: 9 });
  });

  it("clamps every grant like award_progress: 200 XP, 3 TP, level 50, 120 TP budget", async () => {
    const { repository, make } = setup();
    const c = make("u1", {
      xp: xpForLevel(50) - 10,
      tp: { vigor: 40, stamina: 40, bite: 39, guard: 0, spark: 0, ward: 0, wits: 0 },
    });
    expect(buildGrant(c.id, "quest", { xp: 10_000, tp: 9 })).toMatchObject({ xp: 200, tp: 3 });
    expect(buildGrant(c.id, "quest", -50)).toMatchObject({ xp: 0, tp: 0 });
    const update = await grantXp(repository, "u1", c.id, "quest", { xp: 10_000, tp: 9 });
    expect(update).toEqual({ creatureId: c.id, xp: xpForLevel(50), tpUnspent: 1, level: 50 });
  });

  it("answers null without a database call for an empty grant or an unknown creature", async () => {
    const { repository, make } = setup();
    make("u1");
    // `quest` has no default: no amount means nothing to grant.
    expect(await grantXp(repository, "u1", { partner: true }, "quest")).toBeNull();
    expect(repository.awards).toHaveLength(0);
    expect(await grantXp(repository, "nobody", { partner: true }, "scout")).toBeNull();
    expect(await grantXp(repository, "u1", crypto.randomUUID(), "scout")).toBeNull();
  });

  it("has a safe variant that reports a failed award instead of throwing", async () => {
    const { repository, make } = setup();
    make("u1");
    repository.failAwards = true;
    await expect(grantXp(repository, "u1", { partner: true }, "scout")).rejects.toThrow();
    let failures = 0;
    const result = await grantXpSafely(
      repository,
      "u1",
      { partner: true },
      "scout",
      undefined,
      () => {
        failures += 1;
      },
    );
    expect(result).toBeNull();
    expect(failures).toBe(1);
  });
});

describe("combatant stats use the genome's size lean", () => {
  it("makes a size-3 guard bulkier and a size-0 guard quicker in battle v1", () => {
    const progress = { genes: "8888888", temperament: "steady", xp: xpForLevel(10), tp: {} };
    const at = (size: number | null) =>
      combatantStats({
        creatureId: "c",
        speciesId: "bognewt",
        stats: { vigor: 1, bite: 1, guard: 1, wits: 1 },
        progress: { ...progress, size },
      });
    const plain = at(null);
    expect(plain).toEqual(bridgeBattleStats("bognewt", readProgress(progress)));
    expect(at(2)).toEqual(plain);
    expect(at(3).vigor).toBeGreaterThan(plain.vigor);
    expect(at(3).wits).toBeLessThan(plain.wits);
    expect(at(0).wits).toBeGreaterThan(plain.wits);
    expect(at(0).bite).toBe(plain.bite);
  });
});
