import { describe, expect, it } from "vitest";
import {
  BATTLE_CONTENT_VERSION,
  type BattleEventV2,
  type BattleFieldV2,
  type BattleInputV2,
  type CombatantV2,
  contentWithTechniques,
  denChallengeLevel,
  duskAdjustedDamage,
  duskDamageBp,
  HIT_FLAGS,
  resolveFormation,
  simulateBattleV2,
  softSyncLevel,
  TECHNIQUES,
  type Technique,
  WARDEN,
  wardenFreshnessBp,
  wardenOrder,
  wardenScore,
} from "../src/index";

const STATS = {
  vigor: 500,
  stamina: 100,
  bite: 100,
  guard: 50,
  spark: 100,
  ward: 50,
  wits: 60,
};

function mon(over: Partial<CombatantV2> & { id: string }): CombatantV2 {
  return {
    speciesId: "bognewt",
    types: ["mire"],
    level: 30,
    stats: { ...STATS },
    techniques: [],
    ...over,
  };
}

function move(over: Partial<Technique> & { id: string }): Technique {
  return {
    name: over.id,
    type: "plain",
    class: "special",
    power: 100,
    stamina: 0,
    priority: "normal",
    target: "1F",
    cooldown: 0,
    accuracy: 100,
    effects: [],
    synergy: null,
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
    field?: Partial<BattleFieldV2>;
  } = {},
): BattleInputV2 {
  const field: BattleFieldV2 = {
    biome: "highlands",
    weather: "clear",
    phase: "day",
    ...options.field,
  };
  if (field.homeground === undefined) {
    field.homeground = field.biome;
  }
  return {
    version: 2,
    dataVersion: BATTLE_CONTENT_VERSION,
    mode: "den",
    seed: options.seed ?? "doubles-seed",
    field,
    sides: [
      {
        creatures: attackers,
        active: options.activeA ?? attackers.map((c) => c.id).slice(0, 2),
        defending: false,
      },
      {
        creatures: defenders,
        active: options.activeD ?? defenders.map((c) => c.id).slice(0, 2),
        defending: true,
      },
    ],
  };
}

type HitEvent = [number, "hit", number, number, number, number, number, number];

function hits(events: readonly BattleEventV2[]): HitEvent[] {
  return events.filter((event): event is HitEvent => event[1] === "hit");
}

function eventsOf<K extends BattleEventV2[1]>(
  events: readonly BattleEventV2[],
  kind: K,
): Array<Extract<BattleEventV2, [number, K, ...unknown[]]>> {
  return events.filter(
    (event): event is Extract<BattleEventV2, [number, K, ...unknown[]]> => event[1] === kind,
  );
}

describe("doubles synergy (ADR-0118)", () => {
  it("boosts Chain Lightning with a Tide partner on the field and logs the synergy", () => {
    const attacker = mon({
      id: "a",
      types: ["storm"],
      techniques: ["chain-lightning"],
      orders: { rules: [{ do: "chain-lightning" }] },
    });
    const foe = mon({ id: "d", types: ["mire"] });
    const withTide = simulateBattleV2(
      battle([attacker, mon({ id: "b", types: ["tide"] })], [foe], { seed: "synergy-tide" }),
    );
    const withoutTide = simulateBattleV2(
      battle([attacker, mon({ id: "b", types: ["mire"] })], [foe], { seed: "synergy-tide" }),
    );
    const synHit = hits(withTide.events).find((h) => h[0] === 1 && h[2] === 0);
    const plainHit = hits(withoutTide.events).find((h) => h[0] === 1 && h[2] === 0);
    expect(synHit).toBeDefined();
    expect(plainHit).toBeDefined();
    expect((synHit?.[7] ?? 0) & HIT_FLAGS.synergy).toBe(HIT_FLAGS.synergy);
    expect((plainHit?.[7] ?? 0) & HIT_FLAGS.synergy).toBe(0);
    expect(synHit?.[5]).toBeGreaterThan(plainHit?.[5] ?? 0);
    expect(eventsOf(withTide.events, "synergy")[0]).toEqual([1, "synergy", 0, 1, 0]);
    expect(eventsOf(withTide.events, "synergy").length).toBeGreaterThan(0);
    expect(eventsOf(withoutTide.events, "synergy")).toHaveLength(0);
  });

  it("turns synergy off while the attacker is Glitched", () => {
    const attacker = mon({
      id: "a",
      types: ["storm"],
      techniques: ["overclock", "chain-lightning"],
      orders: {
        rules: [{ if: [{ "self.firstTurn": true }], do: "overclock" }, { do: "chain-lightning" }],
      },
    });
    const foe = mon({ id: "d", types: ["mire"] });
    const result = simulateBattleV2(
      battle([attacker, mon({ id: "b", types: ["tide"] })], [foe], { seed: "synergy-glitch" }),
    );
    const glitchedHits = hits(result.events).filter((h) => h[0] === 2 && h[2] === 0);
    expect(glitchedHits.length).toBeGreaterThan(0);
    for (const hit of glitchedHits) {
      expect(hit[7] & HIT_FLAGS.synergy).toBe(0);
    }
    expect(eventsOf(result.events, "synergy").filter((e) => e[0] === 2)).toHaveLength(0);
    expect(eventsOf(result.events, "synergy").filter((e) => e[0] === 3).length).toBeGreaterThan(0);
  });

  it("applies extra and replacement synergy effects (Ransom, custom replace)", () => {
    const ransom = simulateBattleV2(
      battle(
        [
          mon({
            id: "a",
            types: ["gilt"],
            techniques: ["ransom"],
            orders: { rules: [{ do: "ransom" }] },
          }),
          mon({ id: "b", types: ["circuit"] }),
        ],
        [mon({ id: "d", types: ["mire"] })],
        { seed: "ransom-synergy" },
      ),
    );
    const statuses = eventsOf(ransom.events, "status").map((event) => event[3]);
    expect(statuses).toContain("tarnished");
    expect(statuses).toContain("glitched");

    const plain = simulateBattleV2(
      battle(
        [
          mon({
            id: "a",
            types: ["gilt"],
            techniques: ["ransom"],
            orders: { rules: [{ do: "ransom" }] },
          }),
          mon({ id: "b", types: ["mire"] }),
        ],
        [mon({ id: "d", types: ["mire"] })],
        { seed: "ransom-synergy" },
      ),
    );
    const plainStatuses = eventsOf(plain.events, "status").map((event) => event[3]);
    expect(plainStatuses).toContain("tarnished");
    expect(plainStatuses).not.toContain("glitched");

    const custom = move({
      id: "t-replace",
      class: "status",
      power: 0,
      target: "1F",
      effects: [{ kind: "status", status: "poisoned", turns: 2, chance: 100 }],
      synergy: {
        partnerType: "mire",
        replaceEffects: [{ kind: "status", status: "chilled", turns: 2, chance: 100 }],
      },
    });
    const content = contentWithTechniques([...TECHNIQUES, custom]);
    const replaced = simulateBattleV2(
      battle(
        [
          mon({
            id: "a",
            types: ["mire"],
            techniques: ["t-replace"],
          }),
          mon({ id: "b", types: ["mire"] }),
        ],
        [mon({ id: "d", types: ["mire"] })],
        { seed: "replace-synergy" },
      ),
      content,
    );
    const replacedStatuses = eventsOf(replaced.events, "status").map((event) => event[3]);
    expect(replacedStatuses).toContain("chilled");
    expect(replacedStatuses).not.toContain("poisoned");
  });

  it("ignores Guard stages with Forge Strike beside a Gilt partner", () => {
    const attacker = mon({
      id: "a",
      types: ["ember"],
      techniques: ["forge-strike"],
      orders: { rules: [{ do: "forge-strike" }] },
    });
    const foe = mon({
      id: "d",
      types: ["mire"],
      stats: { ...STATS, guard: 200 },
    });
    const withGilt = simulateBattleV2(
      battle([attacker, mon({ id: "b", types: ["gilt"] })], [foe], {
        seed: "forge-synergy",
      }),
    );
    const withoutGilt = simulateBattleV2(
      battle([attacker, mon({ id: "b", types: ["mire"] })], [foe], {
        seed: "forge-synergy",
      }),
    );
    const synHit = hits(withGilt.events).find((h) => h[0] === 1 && h[2] === 0);
    const plainHit = hits(withoutGilt.events).find((h) => h[0] === 1 && h[2] === 0);
    expect((synHit?.[7] ?? 0) & HIT_FLAGS.synergy).toBe(HIT_FLAGS.synergy);
    expect(synHit?.[5]).toBeGreaterThan(plainHit?.[5] ?? 0);
  });
});

describe("Dusk (ADR-0118)", () => {
  it("multiplies damage by x1.25 each turn from turn 9", () => {
    expect(duskDamageBp(8)).toBe(10_000);
    expect(duskDamageBp(9)).toBe(12_500);
    expect(duskDamageBp(10)).toBe(15_625);
    expect(duskDamageBp(11)).toBe(19_531);
    expect(duskDamageBp(12)).toBe(24_413);
  });

  it("never lets Dusk land a killing blow by itself", () => {
    // 8 damage would leave 1 HP; Dusk would make it 10 and KO, so it stops at 8.
    expect(duskAdjustedDamage(8, 9, 9)).toBe(8);
    expect(duskAdjustedDamage(8, 9, 8)).toBe(8);
    // A hit that would already KO without Dusk still KOs.
    expect(duskAdjustedDamage(9, 9, 9)).toBe(11);
    expect(duskAdjustedDamage(1, 1, 9)).toBe(1);
  });

  it("flags Dusk hits from turn 9 onward and not before", () => {
    const weak = {
      ...STATS,
      vigor: 1000,
      stamina: 200,
      bite: 40,
      spark: 40,
      guard: 200,
      ward: 200,
      wits: 30,
    };
    const a = mon({
      id: "a",
      types: ["mire"],
      stats: weak,
      techniques: ["mudslap"],
      orders: { rules: [{ do: "mudslap" }] },
    });
    const d = mon({
      id: "d",
      types: ["mire"],
      stats: weak,
      techniques: ["mudslap"],
      orders: { rules: [{ do: "mudslap" }] },
    });
    const result = simulateBattleV2(battle([a], [d], { seed: "dusk-long" }));
    expect(result.turns).toBe(12);
    const allHits = hits(result.events);
    const before = allHits.filter((h) => h[0] < 9);
    const during = allHits.filter((h) => h[0] >= 9);
    expect(before.length).toBeGreaterThan(0);
    expect(during.length).toBeGreaterThan(0);
    for (const hit of before) {
      expect(hit[7] & HIT_FLAGS.dusk).toBe(0);
    }
    for (const hit of during) {
      expect(hit[7] & HIT_FLAGS.dusk).toBe(HIT_FLAGS.dusk);
    }
  });
});

describe("warden order, formation and level fairness (ADR-0118)", () => {
  const now = Date.UTC(2027, 0, 10);
  const hour = 3_600_000;

  it("orders active guards by post freshness x level, strongest first, top three", () => {
    expect(wardenFreshnessBp(now, now)).toBe(10_000);
    expect(wardenFreshnessBp(now - 36 * hour, now)).toBe(5_000);
    expect(wardenFreshnessBp(now - 72 * hour, now)).toBe(0);
    const freshWeak = { creatureId: "a", level: 10, postedAt: new Date(now).toISOString() };
    const oldStrong = {
      creatureId: "b",
      level: 40,
      postedAt: new Date(now - 36 * hour).toISOString(),
    };
    const freshStrong = {
      creatureId: "c",
      level: 20,
      postedAt: new Date(now - hour).toISOString(),
    };
    const expired = {
      creatureId: "d",
      level: 50,
      postedAt: new Date(now - 72 * hour).toISOString(),
    };
    expect(wardenScore(freshWeak, now)).toBe(100_000);
    expect(wardenScore(oldStrong, now)).toBe(200_000);
    const ordered = wardenOrder([freshWeak, oldStrong, freshStrong, expired], now);
    expect(ordered.map((g) => g.creatureId)).toEqual(["b", "c", "a"]);
    expect(WARDEN.maxDefenders).toBe(3);
  });

  it("soft-syncs den levels and floors new accounts at 35", () => {
    expect(softSyncLevel(10)).toBe(30);
    expect(softSyncLevel(50)).toBe(50);
    expect(softSyncLevel(1)).toBe(25);
    expect(denChallengeLevel(10, 30 * 24 * hour)).toBe(30);
    expect(denChallengeLevel(10, 3 * 24 * hour)).toBe(35);
    expect(denChallengeLevel(50, 3 * 24 * hour)).toBe(50);
  });

  it("builds a formation: first two active by default, explicit pair validated", () => {
    expect(resolveFormation(["a", "b", "c"])).toEqual({ active: ["a", "b"], reserve: ["c"] });
    expect(resolveFormation(["a", "b"])).toEqual({ active: ["a", "b"], reserve: [] });
    expect(resolveFormation(["a"])).toEqual({ active: ["a"], reserve: [] });
    expect(resolveFormation(["a", "b", "c"], ["c", "a"])).toEqual({
      active: ["c", "a"],
      reserve: ["b"],
    });
    expect(resolveFormation(["a", "b", "c"], ["a"])).toBeNull();
    expect(resolveFormation(["a", "b", "c"], ["a", "a"])).toBeNull();
    expect(resolveFormation(["a", "b", "c"], ["a", "x"])).toBeNull();
    expect(resolveFormation(["a", "b"], ["a"])).toBeNull();
  });
});
