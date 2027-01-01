import { describe, expect, it } from "vitest";
import contentSource from "../src/battle/v2/content.ts?raw";
import engineSource from "../src/battle/v2/engine.ts?raw";
import fieldSource from "../src/battle/v2/field.ts?raw";
import loadoutSource from "../src/battle/v2/loadout.ts?raw";
import rulesSource from "../src/battle/v2/rules.ts?raw";
import statusesSource from "../src/battle/v2/statuses.ts?raw";
import techniquesSource from "../src/battle/v2/techniques.ts?raw";
import {
  applyDamageModifiers,
  BATTLE_CONTENT,
  BATTLE_CONTENT_VERSION,
  BATTLE_V2,
  type BattleInputV2,
  type BattleLogV2,
  baseDamage,
  type CombatantV2,
  contentWithTechniques,
  defaultLoadout,
  effectiveLoadout,
  HIT_FLAGS,
  initiativeWits,
  knownTechniques,
  LAUNCH_TECHNIQUE_ORDER,
  type LoadoutParse,
  overexertHpPerPoint,
  PRIORITY_RANK,
  parseLoadout,
  parseTechniques,
  restAmount,
  simulateBattleV2,
  staminaRegen,
  TECHNIQUE_IDS,
  TECHNIQUES,
  type Technique,
  type TypeId,
  toBattleLogV2,
} from "../src/index";

const STATS = {
  vigor: 100,
  stamina: 30,
  bite: 50,
  guard: 40,
  spark: 50,
  ward: 40,
  wits: 20,
};

function combatant(over: Partial<CombatantV2> & { id: string }): CombatantV2 {
  return {
    speciesId: "bognewt",
    types: ["mire"],
    level: 10,
    stats: { ...STATS },
    techniques: [],
    ...over,
  };
}

function battle(
  attackers: CombatantV2[],
  defenders: CombatantV2[],
  options: {
    seed?: string;
    activeA?: string[];
    activeD?: string[];
  } = {},
): BattleInputV2 {
  return {
    version: 2,
    dataVersion: BATTLE_CONTENT_VERSION,
    mode: "den",
    seed: options.seed ?? "seed-one",
    field: { biome: "swamp", weather: "clear", phase: "day" },
    sides: [
      {
        creatures: attackers,
        active: options.activeA ?? (attackers[0] ? [attackers[0].id] : []),
        defending: false,
      },
      {
        creatures: defenders,
        active: options.activeD ?? (defenders[0] ? [defenders[0].id] : []),
        defending: true,
      },
    ],
  };
}

function tech(over: Partial<Technique> & { id: string }): Technique {
  return {
    name: over.id,
    type: "mire",
    class: "special",
    power: 40,
    stamina: 5,
    priority: "normal",
    target: "1F",
    cooldown: 0,
    accuracy: 100,
    effects: [],
    synergy: null,
    ...over,
  };
}

function contentWith(...extra: Technique[]) {
  return contentWithTechniques([...TECHNIQUES, ...extra]);
}

const TACKLE_TEST = tech({
  id: "test-tackle",
  type: "plain",
  class: "physical",
  power: 40,
  stamina: 1,
});

function eventsOf(log: BattleLogV2, kind: string) {
  return log.events.filter((event) => event[1] === kind);
}

describe("battle v2 technique data (ADR-0113)", () => {
  it("bundles all 80 launch techniques in design order", () => {
    expect(TECHNIQUES).toHaveLength(80);
    expect(TECHNIQUE_IDS).toEqual(LAUNCH_TECHNIQUE_ORDER);
    expect(TECHNIQUE_IDS[0]).toBe("sludge-spit");
    expect(TECHNIQUE_IDS[39]).toBe("drizzle-call");
    expect(TECHNIQUE_IDS[79]).toBe("second-wind");
    expect(new Set(TECHNIQUE_IDS).size).toBe(80);
    const damaging = TECHNIQUES.filter((t) => t.class !== "status");
    const status = TECHNIQUES.filter((t) => t.class === "status");
    expect(damaging).toHaveLength(45);
    expect(status).toHaveLength(35);
    expect(TECHNIQUES.filter((t) => t.synergy !== null)).toHaveLength(12);
    expect(BATTLE_CONTENT.techniques.size).toBe(80);
    expect(BATTLE_CONTENT_VERSION).toBe("battle-v2:techniques-80");
  });

  it("keeps every technique within the design invariants", () => {
    for (const t of TECHNIQUES) {
      expect(t.stamina, t.id).toBeGreaterThanOrEqual(0);
      expect(t.accuracy, t.id).toBe(100);
      expect(t.cooldown, t.id).toBeGreaterThanOrEqual(0);
      if (t.class === "status") {
        expect(t.power, t.id).toBe(0);
      } else {
        expect(t.power, t.id).toBeGreaterThan(0);
        expect(["1F", "2F"], t.id).toContain(t.target);
      }
      if (t.priority === "swift" && t.class !== "status") {
        expect(t.power, t.id).toBeLessThanOrEqual(30);
      }
      if (t.synergy) {
        // Pack Hunt is the one same-type partner (an ally Feral hit the target).
        if (t.id === "pack-hunt") {
          expect(t.synergy.partnerType).toBe("feral");
        } else {
          expect(t.synergy.partnerType, t.id).not.toBe(t.type);
        }
      }
    }
    // The design's exact first-40 effect spot checks.
    const byId = new Map(TECHNIQUES.map((t) => [t.id, t]));
    expect(byId.get("sludge-spit")?.effects).toEqual([
      { kind: "status", status: "poisoned", chance: 20 },
    ]);
    expect(byId.get("gilded-edge")?.effects).toEqual([{ kind: "high-crit" }]);
    expect(byId.get("chain-lightning")?.synergy).toEqual({ partnerType: "tide", power: 75 });
    expect(byId.get("drizzle-call")?.effects).toEqual([
      { kind: "weather", set: "drizzle", turns: 5 },
    ]);
    expect(byId.get("facet-wall")?.effects).toEqual([
      { kind: "veil", name: "facet-wall", turns: 4 },
    ]);
  });

  it("rejects malformed technique JSON naming the first problem", () => {
    const base = {
      id: "test-move",
      name: "Test Move",
      type: "mire",
      class: "special",
      power: 40,
      stamina: 5,
      priority: "normal",
      target: "1F",
      cooldown: 0,
      accuracy: 100,
      effects: [],
      synergy: null,
    };
    const wrap = (entry: unknown) => ({ version: 1, techniques: [entry] });
    expect(parseTechniques(wrap(base))).toHaveLength(1);
    expect(() => parseTechniques({ version: 1, techniques: [base, base] })).toThrow(/duplicated/);
    expect(() => parseTechniques(wrap({ ...base, type: "fire" }))).toThrow(/type/);
    expect(() => parseTechniques(wrap({ ...base, class: "status" }))).toThrow(/power 0/);
    expect(() => parseTechniques(wrap({ ...base, priority: "swift", power: 35 }))).toThrow(/Swift/);
    expect(() =>
      parseTechniques(wrap({ ...base, effects: [{ kind: "status", status: "nope" }] })),
    ).toThrow(/status is unknown/);
    expect(() =>
      parseTechniques(wrap({ ...base, effects: [{ kind: "stage", stat: "vigor", delta: 1 }] })),
    ).toThrow(/stat/);
    expect(() => parseTechniques(wrap({ ...base, synergy: { partnerType: "tide" } }))).toThrow(
      /at least one bonus/,
    );
    expect(() => parseTechniques(wrap({ ...base, target: "SELF" }))).toThrow(/1F or 2F/);
  });
});

describe("battle v2 damage formula (design 4.7)", () => {
  it("matches the worked example base damage", () => {
    expect(baseDamage(50, 90, 103, 73)).toBe(57);
    expect(baseDamage(50, 80, 68, 58)).toBe(43);
    expect(baseDamage(1, 40, 10, 10)).toBe(3);
  });

  it("applies basis-point multipliers in order with a floor after each step", () => {
    // Howler Maul on Bognewt: 57 base, STAB 1.5 -> 85, neutral, roll 0.90-1.00 -> 76-85.
    expect(applyDamageModifiers(57, [15_000, 10_000, 10_000, 10_000, 9_000])).toBe(76);
    expect(applyDamageModifiers(57, [15_000, 10_000, 10_000, 10_000, 10_000])).toBe(85);
    // Bognewt Bog Surge on Howler: 43 base, STAB 1.5 -> 64, x2 -> 128, spread -> 96, roll -> 86-96.
    expect(applyDamageModifiers(43, [15_000, 20_000, 7_500, 10_000, 9_000])).toBe(86);
    expect(applyDamageModifiers(43, [15_000, 20_000, 7_500, 10_000, 10_000])).toBe(96);
    expect(applyDamageModifiers(1, [10_000, 10_000])).toBe(BATTLE_V2.minDamage);
  });

  it("has the documented stamina and priority helpers", () => {
    expect(overexertHpPerPoint(1)).toBe(2);
    expect(overexertHpPerPoint(25)).toBe(2);
    expect(overexertHpPerPoint(26)).toBe(3);
    expect(overexertHpPerPoint(50)).toBe(3);
    expect(staminaRegen(27)).toBe(5);
    expect(staminaRegen(13)).toBe(4);
    expect(restAmount(27)).toBe(9);
    expect(restAmount(13)).toBe(4);
    expect(initiativeWits(20, "quick")).toBe(30);
    expect(initiativeWits(41, "slow")).toBe(20);
    expect(initiativeWits(41, "normal")).toBe(41);
    expect(PRIORITY_RANK.swift).toBeLessThan(PRIORITY_RANK.quick);
    expect(PRIORITY_RANK.quick).toBeLessThan(PRIORITY_RANK.normal);
    expect(PRIORITY_RANK.normal).toBeLessThan(PRIORITY_RANK.slow);
  });
});

describe("battle v2 core engine (ADR-0113)", () => {
  it("is deterministic: same input and seed give the same events", () => {
    const content = contentWith(TACKLE_TEST);
    const input = battle(
      [combatant({ id: "a", techniques: ["test-tackle"], stats: { ...STATS, wits: 30 } })],
      [combatant({ id: "d", types: ["verdant"], techniques: ["test-tackle"] })],
      { seed: "determinism" },
    );
    const first = simulateBattleV2(input, content);
    const second = simulateBattleV2(input, content);
    expect(first).toEqual(second);
    const log = toBattleLogV2(input, first);
    expect(log.events).toEqual(first.events);
    expect(log.combatants).toHaveLength(2);
    expect(log.combatants[0]).toMatchObject({
      id: "a",
      side: "attacker",
      maxHp: 100,
      maxStamina: 30,
      techniques: ["test-tackle"],
    });
    expect(log.v).toBe(2);
  });

  it("hits with STAB, type effectiveness, the chemistry refund and HP after each event", () => {
    const content = contentWith(
      tech({ id: "test-mire-spec", type: "mire", class: "special", power: 40, stamina: 6 }),
    );
    const attacker = combatant({
      id: "a",
      types: ["mire"],
      level: 10,
      stats: { ...STATS, spark: 50, ward: 40, stamina: 30, wits: 50 },
      techniques: ["test-mire-spec"],
    });
    const defender = combatant({
      id: "d",
      types: ["verdant"],
      level: 10,
      stats: { ...STATS, vigor: 100, ward: 40, wits: 1 },
      techniques: [],
    });
    const input = battle([attacker], [defender], { seed: "stab-type" });
    const result = simulateBattleV2(input, content);
    const hits = result.events.filter((event) => event[1] === "hit") as Array<
      [number, "hit", number, number, number, number, number, number]
    >;
    expect(hits.length).toBeGreaterThan(0);
    const firstHit = hits[0] as [number, "hit", number, number, number, number, number, number];
    // base 8, STAB 1.5 -> 12, x2 vs Verdant -> 24, swamp Mirefield homeground
    // +10% -> 26, roll 0.90-1.00 -> 23-26.
    expect(firstHit[5]).toBeGreaterThanOrEqual(23);
    expect(firstHit[5]).toBeLessThanOrEqual(26);
    expect(firstHit[7] & HIT_FLAGS.stab).toBe(HIT_FLAGS.stab);
    expect(firstHit[7] & HIT_FLAGS.superEffective).toBe(HIT_FLAGS.superEffective);
    expect(firstHit[7] & HIT_FLAGS.crit).toBe(0);
    // Stamina: 30 - 6 = 24, then +2 chemistry refund = 26.
    const staEvents = result.events.filter((event) => event[1] === "sta") as Array<
      [number, "sta", number, number, number]
    >;
    expect(staEvents[0]).toEqual([1, "sta", 0, 24, 100]);
    expect(staEvents[1]).toEqual([1, "sta", 0, 26, 100]);
    // HP after the hit is tracked.
    const targetHpAfter = firstHit[6];
    expect(targetHpAfter).toBe(100 - firstHit[5]);
    expect(result.events.some((event) => event[1] === "round")).toBe(true);
    expect(result.events.at(-1)?.[1]).toBe("end");
  });

  it("does not refund stamina on a neutral hit and never grants STAB to Plain", () => {
    const content = contentWith(
      tech({ id: "test-plain", type: "plain", class: "special", power: 40, stamina: 5 }),
    );
    const attacker = combatant({
      id: "a",
      types: ["mire"],
      stats: { ...STATS, wits: 50 },
      techniques: ["test-plain"],
    });
    const defender = combatant({
      id: "d",
      types: ["mire"],
      stats: { ...STATS, vigor: 100, wits: 1 },
      techniques: [],
    });
    const result = simulateBattleV2(battle([attacker], [defender], { seed: "plain" }), content);
    const hit = result.events.find((event) => event[1] === "hit") as
      | [number, "hit", number, number, number, number, number, number]
      | undefined;
    expect(hit).toBeDefined();
    expect(
      (hit as [number, "hit", number, number, number, number, number, number])[7] & HIT_FLAGS.stab,
    ).toBe(0);
    const sta = result.events.filter((event) => event[1] === "sta") as Array<
      [number, "sta", number, number, number]
    >;
    expect(sta[0]?.[3]).toBe(25);
    // No chemistry refund: the next sta event is end-of-turn regen, not a +2.
    expect(sta.some((event) => event[3] === 27 && event[0] === 1)).toBe(false);
  });

  it("orders actions by priority tier, then effective Wits, then seeded tie-break", () => {
    const content = contentWith(
      tech({ id: "t-swift", priority: "swift", power: 10, stamina: 0 }),
      tech({ id: "t-quick", priority: "quick", power: 10, stamina: 0 }),
      tech({ id: "t-normal", priority: "normal", power: 10, stamina: 0 }),
      tech({ id: "t-slow", priority: "slow", power: 10, stamina: 0 }),
    );
    const slowHighWits = combatant({
      id: "a1",
      stats: { ...STATS, wits: 99, vigor: 500 },
      techniques: ["t-slow"],
    });
    const swiftLowWits = combatant({
      id: "a2",
      stats: { ...STATS, wits: 1, vigor: 500 },
      techniques: ["t-swift"],
    });
    const quickMid = combatant({
      id: "d1",
      stats: { ...STATS, wits: 20, vigor: 500 },
      techniques: ["t-quick"],
    });
    const normalMid = combatant({
      id: "d2",
      stats: { ...STATS, wits: 30, vigor: 500 },
      techniques: ["t-normal"],
    });
    const input = battle([slowHighWits, swiftLowWits], [quickMid, normalMid], {
      seed: "order",
      activeA: ["a1", "a2"],
      activeD: ["d1", "d2"],
    });
    const result = simulateBattleV2(input, content);
    const techEvents = result.events.filter((event) => event[1] === "tech") as Array<
      [number, "tech", number, number, number]
    >;
    const turnOne = techEvents.filter((event) => event[0] === 1).map((event) => event[2]);
    // swift (a2) first; quick 20*1.5=30 ties normal 30 and wins the tie-break? Both 30:
    // deterministic by seed; normal d2 index 3, quick d1 index 2. Slow 99*0.5=49 last.
    expect(turnOne[0]).toBe(1); // a2 swift
    expect(turnOne[3]).toBe(0); // a1 slow (effective Wits 49) last
    expect(new Set(turnOne.slice(1, 3))).toEqual(new Set([2, 3]));
  });

  it("applies cooldowns: CD 2 is usable again on turn 4", () => {
    const content = contentWith(
      tech({ id: "t-cd", power: 10, stamina: 0, cooldown: 2 }),
      tech({ id: "t-chip", power: 1, stamina: 0 }),
    );
    const attacker = combatant({
      id: "a",
      stats: { ...STATS, vigor: 500, wits: 50 },
      techniques: ["t-cd"],
    });
    const defender = combatant({
      id: "d",
      stats: { ...STATS, vigor: 500, wits: 1 },
      techniques: ["t-chip"],
    });
    const result = simulateBattleV2(battle([attacker], [defender], { seed: "cooldown" }), content);
    const attackerTechs = result.events
      .filter((event) => event[1] === "tech" && event[2] === 0)
      .map((event) => event[0]);
    expect(attackerTechs.slice(0, 2)).toEqual([1, 4]);
    // Turns 2 and 3 the attacker can only Rest.
    const rests = result.events
      .filter((event) => event[1] === "rest" && event[2] === 0)
      .map((event) => event[0]);
    expect(rests).toEqual(expect.arrayContaining([2, 3]));
  });

  it("spends stamina, regenerates at end of turn, and Rests when out of stamina", () => {
    const content = contentWith(
      tech({ id: "t-big", power: 100, stamina: 20 }),
      tech({ id: "t-small", power: 1, stamina: 1 }),
    );
    const attacker = combatant({
      id: "a",
      stats: { ...STATS, stamina: 20, vigor: 500, wits: 50 },
      techniques: ["t-big"],
    });
    const defender = combatant({
      id: "d",
      types: ["feral"],
      stats: { ...STATS, stamina: 20, vigor: 100, wits: 1 },
      techniques: ["t-small"],
    });
    const result = simulateBattleV2(battle([attacker], [defender], { seed: "stamina" }), content);
    // Turn 1: t-big costs 20 (stamina 0); end of turn regen = 2 + ceil(20/10) = 4.
    const attackerSta = result.events.filter(
      (event) => event[1] === "sta" && event[2] === 0,
    ) as Array<[number, "sta", number, number, number]>;
    expect(attackerSta[0]?.[3]).toBe(0);
    expect(attackerSta[1]?.[3]).toBe(4);
    // Turn 2: cannot afford t-big (4 < 20) and it does not KO, so it Rests: +7 (35% of 20) = 11.
    const rest = result.events.find((event) => event[1] === "rest" && event[2] === 0) as
      | [number, "rest", number, number, number]
      | undefined;
    expect(rest?.[0]).toBe(2);
    expect(rest?.[3]).toBe(11);
  });

  it("overexerts only to secure a KO, pays HP, becomes Winded and Rests next turn", () => {
    const content = contentWith(tech({ id: "t-bomb", power: 100, stamina: 20 }));
    const attacker = combatant({
      id: "a",
      level: 10,
      stats: { ...STATS, stamina: 10, vigor: 100, spark: 200, wits: 50 },
      techniques: ["t-bomb"],
    });
    const weakFoe = combatant({
      id: "d1",
      stats: { ...STATS, vigor: 1, wits: 1 },
      techniques: [],
    });
    const tank = combatant({
      id: "d2",
      stats: { ...STATS, vigor: 500, wits: 1 },
      techniques: [],
    });
    const input = battle([attacker], [weakFoe, tank], {
      seed: "overexert",
      activeD: ["d1", "d2"],
    });
    const result = simulateBattleV2(input, content);
    // Turn 1: the only way to hit is overexertion; t-bomb KOs d1 (min roll >= 1 HP).
    const turnOneTech = result.events.find(
      (event) => event[1] === "tech" && event[2] === 0 && event[0] === 1,
    );
    expect(turnOneTech).toBeDefined();
    // Missing 10 stamina * 2 HP at level 10 = 20 HP paid.
    const sta = result.events.find(
      (event) => event[1] === "sta" && event[2] === 0 && event[0] === 1,
    ) as [number, "sta", number, number, number] | undefined;
    expect(sta).toEqual([1, "sta", 0, 0, 80]);
    const winded = result.events.find((event) => event[1] === "status" && event[3] === "winded");
    expect(winded).toEqual([1, "status", 0, "winded", 1, 80]);
    expect(result.events.some((event) => event[1] === "ko" && event[2] === 1)).toBe(true);
    // Turn 2: Winded, so the attacker Rests even though d2 is still up.
    const rest = result.events.find((event) => event[1] === "rest" && event[2] === 0) as
      | [number, "rest", number, number, number]
      | undefined;
    expect(rest?.[0]).toBe(2);
    expect(result.winner).toBe("defender");
  });

  it("never overexerts when the HP cost would drop below 1 HP, and never overexerts without a KO", () => {
    const content = contentWith(tech({ id: "t-bomb", power: 100, stamina: 20 }));
    const fragile = combatant({
      id: "a",
      level: 10,
      stats: { ...STATS, stamina: 10, vigor: 15, spark: 200, wits: 50 },
      techniques: ["t-bomb"],
    });
    const tank = combatant({
      id: "d",
      stats: { ...STATS, vigor: 500, wits: 1 },
      techniques: [],
    });
    const fragileResult = simulateBattleV2(
      battle([fragile], [tank], { seed: "no-ko-user" }),
      content,
    );
    expect(fragileResult.events.some((event) => event[1] === "tech" && event[2] === 0)).toBe(false);
    expect(fragileResult.events.some((event) => event[1] === "rest" && event[2] === 0)).toBe(true);

    const healthy = combatant({
      id: "a",
      level: 10,
      stats: { ...STATS, stamina: 10, vigor: 100, spark: 200, wits: 50 },
      techniques: ["t-bomb"],
    });
    const healthyResult = simulateBattleV2(
      battle([healthy], [tank], { seed: "no-ko-foe" }),
      content,
    );
    // Tank survives the min roll, so default AI refuses to overexert.
    expect(healthyResult.events.some((event) => event[1] === "tech" && event[2] === 0)).toBe(false);
    expect(healthyResult.events.some((event) => event[1] === "rest" && event[2] === 0)).toBe(true);
  });

  it("caps a battle at 12 turns and the defender holds when both sides stand", () => {
    const attacker = combatant({ id: "a", techniques: [] });
    const defender = combatant({ id: "d", techniques: [] });
    const result = simulateBattleV2(battle([attacker], [defender], { seed: "stall" }));
    expect(result.turns).toBe(12);
    expect(result.winner).toBe("defender");
    expect(result.knockedOut).toEqual([]);
    expect(result.events.filter((event) => event[1] === "round")).toHaveLength(12);
    expect(result.events.at(-1)).toEqual([12, "end", "defender"]);
  });

  it("ends immediately when a side has no creatures, or a KO leaves no reserve", () => {
    const empty = simulateBattleV2(
      battle([], [combatant({ id: "d" })], { activeA: [], activeD: ["d"] }),
    );
    expect(empty).toEqual({
      version: 2,
      winner: "defender",
      turns: 0,
      knockedOut: [],
      events: [[0, "end", "defender"]],
    });
    const noDefenders = simulateBattleV2(battle([combatant({ id: "a" })], [], { activeD: [] }));
    expect(noDefenders.winner).toBe("attacker");
    expect(noDefenders.turns).toBe(0);

    const content = contentWith(tech({ id: "t-nuke", power: 200, stamina: 0 }));
    const attacker = combatant({
      id: "a",
      stats: { ...STATS, vigor: 1, wits: 1 },
      techniques: [],
    });
    const defender = combatant({
      id: "d",
      stats: { ...STATS, spark: 200, wits: 50 },
      techniques: ["t-nuke"],
    });
    const result = simulateBattleV2(battle([attacker], [defender], { seed: "ko" }), content);
    expect(result.winner).toBe("defender");
    expect(result.turns).toBe(1);
    expect(result.knockedOut).toEqual(["a"]);
    expect(result.events.some((event) => event[1] === "ko" && event[2] === 0)).toBe(true);
  });

  it("fills an empty active slot from the reserve at end of turn", () => {
    const content = contentWith(
      tech({ id: "t-nuke", power: 200, stamina: 0 }),
      tech({ id: "t-nuke-strong", power: 200, stamina: 0 }),
    );
    const first = combatant({
      id: "a1",
      stats: { ...STATS, vigor: 1, wits: 1 },
      techniques: [],
    });
    const reserve = combatant({
      id: "a2",
      stats: { ...STATS, vigor: 100, spark: 300, wits: 50 },
      techniques: ["t-nuke-strong"],
    });
    const defender = combatant({
      id: "d",
      stats: { ...STATS, vigor: 50, spark: 200, wits: 30 },
      techniques: ["t-nuke"],
    });
    const input = battle([first, reserve], [defender], { seed: "reserve", activeA: ["a1"] });
    const result = simulateBattleV2(input, content);
    // Turn 1: defender KOs a1; end of turn a2 enters.
    const enter = result.events.find((event) => event[1] === "enter") as
      | [number, "enter", number, number, number]
      | undefined;
    expect(enter).toEqual([1, "enter", 1, 100, 30]);
    // Turn 2: a2 KOs the defender; attacker wins with a2 surviving.
    expect(result.winner).toBe("attacker");
    expect(result.knockedOut).toEqual(["a1", "d"]);
    const log = toBattleLogV2(input, result);
    expect(log.combatants.map((c) => c.id)).toEqual(["a1", "a2", "d"]);
  });

  it("spreads 2F techniques at x0.75 only when two foes are on the field", () => {
    const content = contentWith(
      tech({
        id: "t-spread",
        type: "plain",
        class: "special",
        power: 40,
        stamina: 0,
        target: "2F",
      }),
    );
    const attacker = combatant({
      id: "a",
      stats: { ...STATS, spark: 50, wits: 50 },
      techniques: ["t-spread"],
    });
    const foe1 = combatant({ id: "d1", stats: { ...STATS, vigor: 500, wits: 1 }, techniques: [] });
    const foe2 = combatant({ id: "d2", stats: { ...STATS, vigor: 500, wits: 1 }, techniques: [] });
    const two = simulateBattleV2(
      battle([attacker], [foe1, foe2], { seed: "spread-two", activeD: ["d1", "d2"] }),
      content,
    );
    const twoHits = two.events.filter((event) => event[1] === "hit" && event[0] === 1) as Array<
      [number, "hit", number, number, number, number, number, number]
    >;
    expect(twoHits).toHaveLength(2);
    for (const hit of twoHits) {
      expect(hit[7] & HIT_FLAGS.spread).toBe(HIT_FLAGS.spread);
      expect(hit[7] & HIT_FLAGS.crit).toBe(0);
      expect(hit[5]).toBeGreaterThanOrEqual(5);
      expect(hit[5]).toBeLessThanOrEqual(6);
    }
    const one = simulateBattleV2(
      battle([attacker], [foe1], { seed: "spread-two", activeD: ["d1"] }),
      content,
    );
    const oneHit = one.events.find((event) => event[1] === "hit" && event[0] === 1) as
      | [number, "hit", number, number, number, number, number, number]
      | undefined;
    expect((oneHit?.[7] ?? 0) & HIT_FLAGS.spread).toBe(0);
    expect((oneHit?.[7] ?? 0) & HIT_FLAGS.crit).toBe(0);
    expect(oneHit?.[5]).toBeGreaterThanOrEqual(7);
    expect(oneHit?.[5]).toBeLessThanOrEqual(8);
  });

  it("uses the default AI to pick the stronger type matchup and a status move when it is all it has", () => {
    const content = contentWith(
      tech({ id: "t-mire", type: "mire", power: 40, stamina: 5 }),
      tech({ id: "t-gilt", type: "gilt", power: 40, stamina: 5 }),
      tech({
        id: "t-status",
        class: "status",
        power: 0,
        stamina: 5,
        target: "SELF",
        effects: [{ kind: "stage", stat: "spark", delta: 1 }],
      }),
    );
    const attacker = combatant({
      id: "a",
      types: ["mire"],
      stats: { ...STATS, wits: 50, stamina: 30, vigor: 500 },
      techniques: ["t-gilt", "t-mire"],
    });
    // Defender is Verdant: Mire is x2, Gilt is neutral (Gilt strong vs frost, feral, mind).
    const defender = combatant({
      id: "d",
      types: ["verdant"],
      stats: { ...STATS, vigor: 100, wits: 1 },
      techniques: [],
    });
    const pick = simulateBattleV2(battle([attacker], [defender], { seed: "ai-pick" }), content);
    const firstTech = pick.events.find((event) => event[1] === "tech" && event[2] === 0);
    expect(firstTech?.[3]).toBe(1); // t-mire index 1
    expect(
      pick.events.some(
        (event) => event[1] === "hit" && (event[7] as number) & HIT_FLAGS.superEffective,
      ),
    ).toBe(true);

    const statusOnly = combatant({
      id: "a",
      stats: { ...STATS, stamina: 10, wits: 50, vigor: 500 },
      techniques: ["t-status"],
    });
    const statusRun = simulateBattleV2(
      battle([statusOnly], [defender], { seed: "ai-status" }),
      content,
    );
    expect(
      statusRun.events.some((event) => event[1] === "tech" && event[2] === 0 && event[3] === 0),
    ).toBe(true);
    expect(statusRun.events.some((event) => event[1] === "rest" && event[2] === 0)).toBe(true);
  });

  it("rolls crits at 1/16 (1/4 with high crit) and applies x1.5 damage", () => {
    const normal = tech({ id: "t-crit", power: 40, stamina: 0 });
    const high = tech({ id: "t-high", power: 40, stamina: 0, effects: [{ kind: "high-crit" }] });
    const content = contentWith(normal, high);
    const attackerNormal = combatant({
      id: "a",
      stats: { ...STATS, vigor: 5000, wits: 50 },
      techniques: ["t-crit"],
    });
    const attackerHigh = combatant({
      id: "a",
      stats: { ...STATS, vigor: 5000, wits: 50 },
      techniques: ["t-high"],
    });
    const defender = combatant({
      id: "d",
      types: ["feral"],
      stats: { ...STATS, vigor: 5000, wits: 1 },
      techniques: [],
    });
    const countCrits = (attacker: CombatantV2) => {
      let crits = 0;
      for (let i = 0; i < 300; i++) {
        const result = simulateBattleV2(
          battle([attacker], [defender], { seed: `crit-${i}` }),
          content,
        );
        const hit = result.events.find((event) => event[1] === "hit") as
          | [number, "hit", number, number, number, number, number, number]
          | undefined;
        if (hit && hit[7] & HIT_FLAGS.crit) {
          crits += 1;
        }
      }
      return crits;
    };
    const normalCrits = countCrits(attackerNormal);
    const highCrits = countCrits(attackerHigh);
    expect(normalCrits).toBeGreaterThan(0);
    expect(normalCrits).toBeLessThan(40);
    expect(highCrits).toBeGreaterThan(normalCrits * 2);
    // Crit damage: base 8 -> STAB 1.5 = 12 -> crit 1.5 = 18 -> roll 0.9-1.0 = 16-18.
    const contentCrit = contentWith(
      tech({ id: "t-high", type: "mire", power: 40, stamina: 0, effects: [{ kind: "high-crit" }] }),
    );
    let critHit: number | null = null;
    for (let i = 0; i < 100 && critHit === null; i++) {
      const result = simulateBattleV2(
        battle([attackerHigh], [defender], { seed: `crit-${i}` }),
        contentCrit,
      );
      const hit = result.events.find((event) => event[1] === "hit") as
        | [number, "hit", number, number, number, number, number, number]
        | undefined;
      if (hit && hit[7] & HIT_FLAGS.crit) {
        critHit = hit[5];
      }
    }
    expect(critHit).not.toBeNull();
    expect(critHit as number).toBeGreaterThanOrEqual(16);
    expect(critHit as number).toBeLessThanOrEqual(18);
  });

  it("can miss when a technique's accuracy is below 100", () => {
    const content = contentWith(tech({ id: "t-miss", power: 10, stamina: 0, accuracy: 50 }));
    const attacker = combatant({
      id: "a",
      stats: { ...STATS, vigor: 5000, wits: 50 },
      techniques: ["t-miss"],
    });
    const defender = combatant({
      id: "d",
      stats: { ...STATS, vigor: 5000, wits: 1 },
      techniques: [],
    });
    let misses = 0;
    let hits = 0;
    for (let i = 0; i < 30; i++) {
      const result = simulateBattleV2(
        battle([attacker], [defender], { seed: `acc-${i}` }),
        content,
      );
      const firstAction = result.events.find(
        (event) => (event[1] === "hit" || event[1] === "miss") && event[0] === 1 && event[2] === 0,
      );
      if (firstAction?.[1] === "miss") misses += 1;
      if (firstAction?.[1] === "hit") hits += 1;
    }
    expect(misses).toBeGreaterThan(0);
    expect(hits).toBeGreaterThan(0);
  });

  it("validates its input strictly", () => {
    const good = battle([combatant({ id: "a", techniques: ["zap"] })], [combatant({ id: "d" })]);
    expect(() => simulateBattleV2({ ...good, version: 1 as unknown as 2 })).toThrow(
      /version must be 2/,
    );
    expect(() => simulateBattleV2({ ...good, seed: "" })).toThrow(/seed/);
    expect(() =>
      simulateBattleV2(
        battle([combatant({ id: "a", techniques: ["no-such-move"] })], [combatant({ id: "d" })]),
      ),
    ).toThrow(/unknown technique/);
    expect(() =>
      simulateBattleV2(
        battle([combatant({ id: "a", types: ["fire" as TypeId] })], [combatant({ id: "d" })]),
      ),
    ).toThrow(/unknown type/);
    expect(() =>
      simulateBattleV2(
        battle([combatant({ id: "a", techniques: ["zap", "zap"] })], [combatant({ id: "d" })]),
      ),
    ).toThrow(/repeats/);
    expect(() =>
      simulateBattleV2(battle([combatant({ id: "a" })], [combatant({ id: "a" })])),
    ).toThrow(/repeated/);
    expect(() =>
      simulateBattleV2(
        battle([combatant({ id: "a" })], [combatant({ id: "d" })], { activeA: ["d"] }),
      ),
    ).toThrow(/active/);
  });

  it("keeps the engine free of clocks, randomness and I/O", () => {
    for (const source of [
      engineSource,
      rulesSource,
      techniquesSource,
      loadoutSource,
      contentSource,
      fieldSource,
      statusesSource,
    ]) {
      expect(source).not.toMatch(
        /\bDate\b|Math\.random|performance\.|fetch\(|setTimeout|setInterval/,
      );
    }
  });
});

describe("battle v2 loadouts (ADR-0113)", () => {
  it("parses loadouts: 1 to 4 different known technique ids", () => {
    const ok: LoadoutParse = parseLoadout(["sludge-spit", "mudslap"]);
    expect(ok).toEqual({ ok: true, loadout: ["sludge-spit", "mudslap"] });
    expect(parseLoadout(["sludge-spit", "mudslap", "bog-surge", "miasma"]).ok).toBe(true);
    expect(parseLoadout([]).ok).toBe(false);
    expect(parseLoadout(["sludge-spit", "mudslap", "bog-surge", "miasma", "zap"]).ok).toBe(false);
    expect(parseLoadout(["sludge-spit", "sludge-spit"]).ok).toBe(false);
    expect(parseLoadout(["not-a-move"]).ok).toBe(false);
    expect(parseLoadout("sludge-spit").ok).toBe(false);
    expect(parseLoadout([1]).ok).toBe(false);
  });

  it("derives sensible default loadouts from the level-10 archetype learnsets", () => {
    expect(defaultLoadout("bognewt")).toEqual(["mudslap", "sludge-spit", "tackle", "mirefield"]);
    expect(defaultLoadout("gilded-magpie")).toEqual(["coin-toss", "gust", "tackle", "haggle"]);
    expect(defaultLoadout("glowmoth")).toEqual(["shard-shot", "resonance", "tackle", "shardfield"]);
    expect(defaultLoadout("reef-puffer")).toEqual([
      "splash-jet",
      "brine-spray",
      "tackle",
      "drizzle-call",
    ]);
    expect(defaultLoadout("canopy-howler")).toEqual(["swipe", "vine-lash", "tackle", "pounce"]);
    expect(defaultLoadout("highland-ibex")).toEqual([
      "frost-nip",
      "ice-fang",
      "tackle",
      "snowfall",
    ]);
    for (const speciesId of [
      "bognewt",
      "gilded-magpie",
      "glowmoth",
      "reef-puffer",
      "canopy-howler",
      "highland-ibex",
    ]) {
      const loadout = defaultLoadout(speciesId);
      expect(loadout).toHaveLength(4);
      expect(new Set(loadout).size).toBe(4);
      expect(parseLoadout(loadout).ok).toBe(true);
    }
    // Higher levels unlock signature moves from the learnset.
    expect(knownTechniques({ speciesId: "canopy-howler", level: 40 })).toContain("pack-hunt");
    expect(knownTechniques({ speciesId: "bognewt", level: 40 })).toContain("miasma");
    expect(knownTechniques({ speciesId: "bognewt", level: 1 })).toEqual(["tackle", "sludge-spit"]);
    // A loadout must be known when a known list is supplied.
    expect(parseLoadout(["zap"], ["sludge-spit"]).ok).toBe(false);
    expect(parseLoadout(["sludge-spit"], ["sludge-spit"]).ok).toBe(true);
  });

  it("reads stored loadouts leniently and falls back to the default", () => {
    expect(effectiveLoadout(["zap", "ping"], "bognewt")).toEqual(["zap", "ping"]);
    expect(effectiveLoadout([], "bognewt")).toEqual(defaultLoadout("bognewt"));
    expect(effectiveLoadout(undefined, "bognewt")).toEqual(defaultLoadout("bognewt"));
    expect(effectiveLoadout(["zap", "nope", "zap"], "bognewt")).toEqual(["zap"]);
    expect(effectiveLoadout(["nope"], "bognewt")).toEqual(defaultLoadout("bognewt"));
    expect(effectiveLoadout(["zap", "ping", "zap", "mudslap", "sludge-spit"], "bognewt")).toEqual([
      "zap",
      "ping",
      "mudslap",
      "sludge-spit",
    ]);
  });
});

describe("battle v2 event log shape", () => {
  it("emits round, tech, hit, status, ko and end tuples with HP after each event", () => {
    const content = contentWith(
      tech({ id: "t-kill", power: 200, stamina: 5 }),
      tech({ id: "t-miss", power: 1, stamina: 0, accuracy: 1 }),
    );
    const attacker = combatant({
      id: "a",
      stats: { ...STATS, stamina: 4, vigor: 100, spark: 200, wits: 50 },
      techniques: ["t-kill"],
    });
    const defender = combatant({
      id: "d",
      stats: { ...STATS, vigor: 1, wits: 1 },
      techniques: ["t-miss"],
    });
    const result = simulateBattleV2(battle([attacker], [defender], { seed: "log-shape" }), content);
    const kinds = new Set(result.events.map((event) => event[1]));
    expect(kinds.has("round")).toBe(true);
    expect(kinds.has("tech")).toBe(true);
    expect(kinds.has("hit")).toBe(true);
    expect(kinds.has("ko")).toBe(true);
    expect(kinds.has("end")).toBe(true);
    expect(kinds.has("status")).toBe(true); // Winded after overexertion
    // Every event starts with the turn number.
    for (const event of result.events) {
      expect(typeof event[0]).toBe("number");
      expect(event[0]).toBeGreaterThanOrEqual(0);
    }
    // The KO hit leaves the target at 0 HP.
    const hit = result.events.find((event) => event[1] === "hit") as
      | [number, "hit", number, number, number, number, number, number]
      | undefined;
    expect(hit?.[6]).toBe(0);
    expect(
      eventsOf(toBattleLogV2(battle([attacker], [defender], { seed: "log-shape" }), result), "ko"),
    ).toHaveLength(1);
  });
});
