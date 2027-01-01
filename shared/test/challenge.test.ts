import { describe, expect, it } from "vitest";
import { type BattleInput, simulateBattle } from "../src/battle";
import {
  battleMaxHp,
  CHALLENGE,
  formatKoRemaining,
  isValidRequestId,
  koStateAt,
  koUntilFrom,
  postStrengthAt,
  stayHomeCreature,
  toBattleLog,
  toStoredBattleInput,
} from "../src/challenge";
import { DEN_DECAY_MS, KO_RECOVERY_MS } from "../src/constants";

const NOW = Date.UTC(2027, 0, 1);
const HOUR = 3_600_000;

const INPUT: BattleInput = {
  denBiome: "jungle",
  attackers: [
    {
      creatureId: "a1",
      speciesId: "canopy-howler",
      stats: { vigor: 6, bite: 6, guard: 3, wits: 3 },
    },
    { creatureId: "a2", speciesId: "glowmoth", stats: { vigor: 4, bite: 4, guard: 5, wits: 5 } },
  ],
  defenders: [
    {
      creatureId: "d1",
      speciesId: "reef-puffer",
      stats: { vigor: 5, bite: 3, guard: 6, wits: 4 },
      postStrength: 0.8,
    },
  ],
  seed: "log-seed",
};

describe("challenge constants", () => {
  it("pins the ADR-0031 numbers", () => {
    expect(CHALLENGE.maxAttackers).toBe(3);
    expect(CHALLENGE.minAttackers).toBe(1);
    expect(CHALLENGE.denCooldownMs).toBe(10 * 60_000);
    expect(CHALLENGE.minIntervalMs).toBe(5_000);
    expect(CHALLENGE.battleRetentionMs).toBe(28 * 24 * HOUR);
    expect(koUntilFrom(NOW)).toBe(NOW + 8 * HOUR);
    expect(KO_RECOVERY_MS).toBe(8 * HOUR);
  });

  it("accepts only well-formed request ids", () => {
    expect(isValidRequestId("req-00000001")).toBe(true);
    expect(isValidRequestId(crypto.randomUUID())).toBe(true);
    expect(isValidRequestId("a".repeat(64))).toBe(true);
    for (const bad of ["short", "a".repeat(65), "has space 123", "semi;colon12", 12345678, null]) {
      expect(isValidRequestId(bad), String(bad)).toBe(false);
    }
  });
});

describe("KO state computed on read", () => {
  it("reports time left while recovering and home once the time has passed", () => {
    const until = new Date(NOW + 2 * HOUR).toISOString();
    expect(koStateAt("ko", until, NOW)).toEqual({
      status: "ko",
      koUntil: until,
      koRemainingMs: 2 * HOUR,
    });
    expect(koStateAt("ko", until, NOW + 2 * HOUR)).toEqual({
      status: "home",
      koUntil: null,
      koRemainingMs: 0,
    });
  });

  it("never leaves a creature stuck: a KO without a valid time reads as recovered", () => {
    expect(koStateAt("ko", null, NOW).status).toBe("home");
    expect(koStateAt("ko", "not a date", NOW).status).toBe("home");
  });

  it("passes other statuses through untouched", () => {
    expect(koStateAt("posted", null, NOW)).toEqual({
      status: "posted",
      koUntil: null,
      koRemainingMs: 0,
    });
    expect(koStateAt("home", "2027-01-02T00:00:00Z", NOW).koUntil).toBeNull();
  });

  it("formats countdowns", () => {
    expect(formatKoRemaining(8 * HOUR)).toBe("8h 0m");
    expect(formatKoRemaining(7 * HOUR + 59 * 60_000 + 1)).toBe("7h 59m");
    expect(formatKoRemaining(7 * HOUR + 58 * 60_000)).toBe("7h 58m");
    expect(formatKoRemaining(12 * 60_000)).toBe("12m");
    expect(formatKoRemaining(45_000)).toBe("45s");
    expect(formatKoRemaining(0)).toBe("0s");
    expect(formatKoRemaining(-5)).toBe("0s");
  });
});

describe("battle helpers", () => {
  it("computes max HP like the sim and post freshness like den decay", () => {
    expect(battleMaxHp({ vigor: 6, bite: 0, guard: 0, wits: 0 })).toBe(22);
    expect(battleMaxHp({ vigor: -3, bite: 0, guard: 0, wits: 0 })).toBe(10);
    expect(postStrengthAt(NOW, NOW)).toBe(1);
    expect(postStrengthAt(NOW, NOW + DEN_DECAY_MS / 2)).toBeCloseTo(0.5);
    expect(postStrengthAt(NOW, NOW + DEN_DECAY_MS)).toBe(0);
  });

  it("builds a compact log whose indices and HP trail match the battle", () => {
    const result = simulateBattle(INPUT);
    const log = toBattleLog(INPUT, result);
    expect(log.v).toBe(result.version);
    expect(log.winner).toBe(result.winner);
    expect(log.rounds).toBe(result.rounds);
    expect(log.fighters.map((f) => [f.id, f.side, f.maxHp])).toEqual([
      ["a1", "attacker", 22],
      ["a2", "attacker", 18],
      ["d1", "defender", 20],
    ]);
    expect(log.hits).toHaveLength(result.hits.length);
    const hp = log.fighters.map((f) => f.maxHp);
    log.hits.forEach(([round, actor, target, damage, after], i) => {
      const hit = result.hits[i];
      expect(round).toBe(hit?.round);
      expect(log.fighters[actor]?.id).toBe(hit?.attackerId);
      expect(log.fighters[target]?.id).toBe(hit?.targetId);
      expect(log.fighters[actor]?.side).not.toBe(log.fighters[target]?.side);
      hp[target] = Math.max(0, (hp[target] as number) - damage);
      expect(after).toBe(hp[target]);
    });
  });

  it("stores an input that replays the exact same battle from the seed", () => {
    const stored = toStoredBattleInput(INPUT);
    const json = JSON.parse(JSON.stringify(stored)) as typeof stored;
    const replay = simulateBattle({ ...json, seed: INPUT.seed });
    expect(replay).toEqual(simulateBattle(INPUT));
    expect(json.defenders[0]?.postStrength).toBe(0.8);
    expect(json.attackers[0]).not.toHaveProperty("postStrength");
  });
});

describe("fair knockouts: one creature stays home (ADR-0142)", () => {
  const squad = ["a1", "a2", "a3"];
  const home = (id: string) => ({ id, status: "home" as const, koUntil: null });
  const ko = (id: string) => ({
    id,
    status: "ko" as const,
    koUntil: new Date(NOW + 8 * HOUR).toISOString(),
  });
  const base = {
    lost: true,
    previousWasLoss: false,
    squad,
    knockedOut: squad,
    nowMs: NOW,
  };

  it("spares the last creature in squad order when a first loss would KO the whole roster", () => {
    const roster = [home("a1"), home("a2"), home("a3")];
    expect(stayHomeCreature({ ...base, roster })).toBe("a3");
  });

  it("spares nobody when another healthy creature is at home, on a win, or on a repeat loss", () => {
    // A fourth healthy creature stayed behind: the team is not wiped.
    expect(stayHomeCreature({ ...base, roster: [...squad.map(home), home("a4")] })).toBeNull();
    // A win never spares anyone.
    expect(stayHomeCreature({ ...base, lost: false, roster: squad.map(home) })).toBeNull();
    // A repeat loss (the previous challenge was also a loss) knocks the team out.
    expect(
      stayHomeCreature({ ...base, previousWasLoss: true, roster: squad.map(home) }),
    ).toBeNull();
    // A KO'd creature at home is not healthy: the roster can still be wiped.
    expect(stayHomeCreature({ ...base, roster: [...squad.map(home), ko("a4")] })).toBe("a3");
  });

  it("spares the last knocked-out squad member, and a lone creature on a first loss", () => {
    expect(
      stayHomeCreature({
        ...base,
        squad: ["a1", "a2"],
        knockedOut: ["a1", "a2"],
        roster: [home("a1"), home("a2")],
      }),
    ).toBe("a2");
    // A one-creature roster keeps its only creature on a first loss.
    expect(
      stayHomeCreature({
        ...base,
        squad: ["a1"],
        knockedOut: ["a1"],
        roster: [home("a1")],
      }),
    ).toBe("a1");
  });
});
