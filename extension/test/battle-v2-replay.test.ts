import {
  BATTLE_CONTENT_VERSION,
  type BattleInputV2,
  type CombatantV2,
  simulateBattleV2,
  toBattleLogV2,
} from "@wildweb/shared";
import { describe, expect, it } from "vitest";
import {
  battleTextLines,
  buildReplayAny,
  buildReplayV2,
  cycleFormation,
  isBattleLogV2,
  isValidAnyBattleLog,
  isValidBattleLog,
  isValidBattleLogV2,
  logFighters,
  outcomeText,
} from "../src/battle-replay";

const STATS = {
  vigor: 60,
  stamina: 30,
  bite: 30,
  guard: 20,
  spark: 30,
  ward: 20,
  wits: 25,
};

function mon(over: Partial<CombatantV2> & { id: string }): CombatantV2 {
  return {
    speciesId: "bognewt",
    types: ["mire"],
    level: 20,
    stats: { ...STATS },
    techniques: ["mudslap", "bog-surge"],
    ...over,
  };
}

const INPUT: BattleInputV2 = {
  version: 2,
  dataVersion: BATTLE_CONTENT_VERSION,
  mode: "den",
  seed: "ext-v2-seed",
  field: { biome: "swamp", weather: "clear", phase: "day", homeground: "swamp" },
  sides: [
    {
      creatures: [
        mon({ id: "a1" }),
        mon({ id: "a2", speciesId: "glowmoth", types: ["crystal", "circuit"] }),
      ],
      active: ["a1", "a2"],
      defending: false,
    },
    {
      creatures: [mon({ id: "d1", speciesId: "highland-ibex", types: ["gale"] })],
      active: ["d1"],
      defending: true,
    },
  ],
};
const RESULT = simulateBattleV2(INPUT);
const LOG = toBattleLogV2(INPUT, RESULT);

describe("battle v2 replay (ADR-0118)", () => {
  it("validates v2 logs and keeps v1 logs valid too", () => {
    expect(isValidBattleLogV2(LOG)).toBe(true);
    expect(isValidAnyBattleLog(LOG)).toBe(true);
    expect(isValidBattleLog(LOG)).toBe(false);
    expect(isValidBattleLogV2(null)).toBe(false);
    expect(isValidBattleLogV2({ ...LOG, v: 1 })).toBe(false);
    expect(isValidBattleLogV2({ ...LOG, winner: "nobody" })).toBe(false);
    expect(isValidBattleLogV2({ ...LOG, combatants: [] })).toBe(false);
    expect(isValidBattleLogV2({ ...LOG, events: [[1, "hit", 0, 99, 0, 5, 1, 0]] })).toBe(false);
    // An attacker cannot hit its own side.
    expect(isValidBattleLogV2({ ...LOG, events: [[1, "hit", 0, 1, 0, 5, 1, 0]] })).toBe(false);
  });

  it("builds per-action frames with HP after each action and the final state", () => {
    expect(isBattleLogV2(LOG)).toBe(true);
    const replay = buildReplayAny(LOG);
    expect(replay.fighters.map((f) => f.id)).toEqual(["a1", "a2", "d1"]);
    expect(replay.frames[0]).toEqual({ round: 0, hp: [60, 60, 60], hits: [] });
    expect(replay.frames.length).toBeGreaterThan(1);
    expect(replay.frames.some((f) => f.label?.startsWith("Turn 1"))).toBe(true);
    const last = replay.frames.at(-1);
    const lastHp = last?.hp ?? [];
    LOG.combatants.forEach((c, i) => {
      expect(lastHp[i] === 0).toBe(RESULT.knockedOut.includes(c.id));
    });
    expect(replay.frames).toEqual(buildReplayV2(LOG).frames);
    expect(logFighters(LOG)).toHaveLength(3);
  });

  it("writes readable v2 text lines and outcome text", () => {
    const lines = battleTextLines(LOG);
    expect(lines[0]).toBe(
      "Attackers: Attacker bognewt, Attacker glowmoth vs Defenders: Defender highland ibex.",
    );
    expect(lines.some((line) => line.includes("hits"))).toBe(true);
    const outcome = outcomeText(LOG, RESULT.winner === "attacker", "Mossborn");
    expect(["Victory!", "Defeat"]).toContain(outcome.title);
    expect(lines.at(-1)).toMatch(/^(Attackers win|Defenders hold) in \d+ turns?\.$/);
  });

  it("cycles the three-creature formation through all three active pairs", () => {
    const selected = ["a", "b", "c"];
    const first = cycleFormation(selected, null);
    expect(first).toEqual(["b", "c"]);
    const second = cycleFormation(selected, first);
    expect(second).toEqual(["c", "a"]);
    const third = cycleFormation(selected, second);
    expect(third).toEqual(["a", "b"]);
    expect(cycleFormation(["a", "b"], null)).toEqual(["a", "b"]);
    expect(cycleFormation(["a"], null)).toEqual(["a"]);
    expect(cycleFormation(selected, ["x", "y"])).toEqual(["b", "c"]);
  });
});
