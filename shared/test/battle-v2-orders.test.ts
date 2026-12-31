import { describe, expect, it } from "vitest";
import {
  autoPresetId,
  BATTLE_CONTENT_VERSION,
  type BattleEventV2,
  type BattleFieldV2,
  type BattleInputV2,
  type CombatantV2,
  contentWithTechniques,
  effectiveOrders,
  maxOrderSlots,
  ORDERS_DATA,
  type Orders,
  orderSlots,
  ordersForPreset,
  parseOrders,
  parseOrdersData,
  simulateBattleV2,
  suggestOrders,
  TECHNIQUES,
  type Technique,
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
    biome: "swamp",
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
    seed: options.seed ?? "orders-seed",
    field,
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

function eventsOf<K extends BattleEventV2[1]>(
  events: readonly BattleEventV2[],
  kind: K,
): Array<Extract<BattleEventV2, [number, K, ...unknown[]]>> {
  return events.filter(
    (event): event is Extract<BattleEventV2, [number, K, ...unknown[]]> => event[1] === kind,
  );
}

function sampleConditionValue(
  def: (typeof ORDERS_DATA.conditions)[number],
): boolean | number | string {
  switch (def.kind) {
    case "boolean":
      return true;
    case "number":
      return def.values?.[0] ?? 25;
    case "integer":
      return def.min ?? 1;
    case "technique":
      return "tackle";
    case "type":
      return "mire";
    case "status":
      return "asleep";
    case "weather":
      return "drizzle";
    case "terrain":
      return def.allowNone ? "none" : "mirefield";
  }
}

describe("orders data and parser (ADR-0117)", () => {
  it("loads the launch catalogue: slots, 24 conditions, 6 targets and 4 presets", () => {
    expect(ORDERS_DATA.version).toBe(1);
    expect(ORDERS_DATA.slots).toEqual({
      base: 2,
      levelUnlocks: [10, 20, 30],
      bondUnlock: 60,
      tacticianBonus: 1,
      max: 7,
    });
    expect(ORDERS_DATA.conditions).toHaveLength(24);
    expect(ORDERS_DATA.conditions.map((c) => c.id)).toEqual([
      "self.hp.below",
      "self.stamina.below",
      "self.status.negative",
      "self.status.noPositive",
      "self.firstTurn",
      "self.partnerKo",
      "partner.hp.below",
      "partner.status.negative",
      "partner.isType",
      "partner.status.is",
      "foe.weakTo",
      "foe.resistsMyTypes",
      "foe.hp.below",
      "foe.status.is",
      "foe.status.none",
      "foe.isSettingUp",
      "foe.isEvading",
      "field.weather.is",
      "field.weather.not",
      "field.terrain.is",
      "field.turn.atLeast",
      "field.dusk",
      "field.defending",
      "field.attacking",
    ]);
    expect(ORDERS_DATA.targets.map((t) => t.id)).toEqual([
      "foe.lowestHp",
      "foe.weakestToThisTechnique",
      "foe.highestOffense",
      "foe.thatHitMeLast",
      "partner",
      "self",
    ]);
    expect(ORDERS_DATA.specialActions).toEqual(["rest", "withdraw"]);
    expect(ORDERS_DATA.presets.map((p) => p.name)).toEqual([
      "Brawler",
      "Guardian",
      "Trickster",
      "Cautious",
    ]);
  });

  it("rejects malformed data files", () => {
    const clone = () => structuredClone(ORDERS_DATA) as unknown as Record<string, unknown>;
    const duplicate = clone();
    (duplicate.conditions as Array<Record<string, unknown>>).push({
      id: "self.hp.below",
      group: "self",
      kind: "number",
      values: [25],
      label: "dup",
    });
    expect(() => parseOrdersData(duplicate)).toThrow(/duplicate condition/);

    const badMax = clone();
    (badMax.slots as Record<string, unknown>).max = 6;
    expect(() => parseOrdersData(badMax)).toThrow(/slots\.max/);

    const badPreset = clone();
    const presets = badPreset.presets as Array<Record<string, unknown>>;
    (presets[0] as Record<string, unknown>).rules = [
      { do: "@not-a-token", target: "foe.lowestHp" },
    ];
    expect(() => parseOrdersData(badPreset)).toThrow(/unknown action/);

    const badTarget = clone();
    const presets2 = badTarget.presets as Array<Record<string, unknown>>;
    (presets2[0] as Record<string, unknown>).rules = [{ do: "tackle", target: "nobody" }];
    expect(() => parseOrdersData(badTarget)).toThrow(/unknown target/);
  });

  it("parses the design Puffer example and every launch condition", () => {
    const example = {
      rules: [
        { if: [{ "self.hp.below": 25 }], do: "withdraw" },
        { if: [{ "partner.status.negative": true }], do: "purify", target: "partner" },
        {
          if: [{ "field.weather.not": "drizzle" }, { "self.firstTurn": true }],
          do: "drizzle-call",
        },
        { if: [{ "foe.weakTo": "tsunami" }], do: "tsunami" },
        { do: "splash-jet", target: "foe.lowestHp" },
      ],
    };
    const parsed = parseOrders(example);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.orders.rules).toHaveLength(5);
      expect(parsed.orders.rules[0]).toEqual({
        if: [{ "self.hp.below": 25 }],
        do: "withdraw",
      });
      expect(parsed.orders.rules[1]?.target).toBe("partner");
      expect(parsed.orders.rules[4]).toEqual({ do: "splash-jet", target: "foe.lowestHp" });
    }
    const all = ORDERS_DATA.conditions.map((def) => ({
      [def.id]: sampleConditionValue(def),
    }));
    const parsedAll = parseOrders({ rules: [{ if: all, do: "tackle" }] });
    expect(parsedAll.ok).toBe(true);
    if (parsedAll.ok) {
      expect(parsedAll.orders.rules[0]?.if).toHaveLength(ORDERS_DATA.conditions.length);
    }
  });

  it("rejects malformed saved orders, unknown ids and too many rules", () => {
    expect(parseOrders(null)).toMatchObject({ ok: false });
    expect(parseOrders({})).toMatchObject({ ok: false });
    expect(parseOrders({ rules: "no" })).toMatchObject({ ok: false });
    expect(parseOrders({ rules: [], extra: 1 })).toMatchObject({
      ok: false,
      error: /unknown field: extra/,
    });
    expect(parseOrders({ rules: [], overexert: "always" })).toMatchObject({ ok: false });
    expect(parseOrders({ rules: [] })).toEqual({ ok: true, orders: { rules: [] } });
    expect(parseOrders({ rules: [{ do: "tackle", if: [] }] })).toEqual({
      ok: true,
      orders: { rules: [{ do: "tackle" }] },
    });
    expect(parseOrders({ rules: [{ do: "tackle" }], overexert: "never" })).toEqual({
      ok: true,
      orders: { rules: [{ do: "tackle" }], overexert: "never" },
    });

    const badRules: Array<[unknown, RegExp]> = [
      [{ rules: [null] }, /must be an object/],
      [{ rules: [{ do: "tackle", wat: true }] }, /unknown field wat/],
      [{ rules: [{ do: "" }] }, /do must be an action/],
      [{ rules: [{ do: "not-a-technique" }] }, /unknown action/],
      [{ rules: [{ do: "@strongest-hit" }] }, /preset token/],
      [{ rules: [{ do: "tackle", if: "x" }] }, /if must be a list/],
      [{ rules: [{ do: "tackle", if: [true] }] }, /condition must be an object/],
      [
        { rules: [{ do: "tackle", if: [{ "self.hp.below": 25, "self.firstTurn": true }] }] },
        /exactly one key/,
      ],
      [{ rules: [{ do: "tackle", if: [{ nope: true }] }] }, /unknown condition nope/],
      [{ rules: [{ do: "tackle", if: [{ "self.hp.below": 30 }] }] }, /needs one of 25, 50, 75/],
      [{ rules: [{ do: "tackle", if: [{ "self.firstTurn": "yes" }] }] }, /needs true or false/],
      [{ rules: [{ do: "tackle", if: [{ "self.stamina.below": 0 }] }] }, /needs an integer/],
      [{ rules: [{ do: "tackle", if: [{ "foe.weakTo": "nope" }] }] }, /known technique/],
      [{ rules: [{ do: "tackle", if: [{ "partner.isType": "nope" }] }] }, /known type/],
      [{ rules: [{ do: "tackle", if: [{ "foe.status.is": "nope" }] }] }, /known status/],
      [{ rules: [{ do: "tackle", if: [{ "field.weather.is": "nope" }] }] }, /known weather/],
      [{ rules: [{ do: "tackle", if: [{ "field.terrain.is": "nope" }] }] }, /known terrain/],
      [{ rules: [{ do: "tackle", target: "nope" }] }, /unknown target/],
      [{ rules: [{ do: "tackle", overexert: "sometimes" }] }, /overexert/],
    ];
    for (const [raw, pattern] of badRules) {
      const parsed = parseOrders(raw);
      expect(parsed.ok, JSON.stringify(raw)).toBe(false);
      if (!parsed.ok) {
        expect(parsed.error).toMatch(pattern);
      }
    }

    expect(
      parseOrders(
        { rules: [{ do: "tackle" }, { do: "tackle" }, { do: "tackle" }] },
        { maxRules: 2 },
      ),
    ).toMatchObject({
      ok: false,
      error: /at most 2 rules/,
    });
    const seven = Array.from({ length: 7 }, () => ({
      if: Array.from({ length: 8 }, () => ({ "self.firstTurn": true })),
      do: "tackle",
    }));
    expect(parseOrders({ rules: seven })).toMatchObject({ ok: false, error: /1 KB/ });
    expect(
      parseOrders({ rules: Array.from({ length: 8 }, () => ({ do: "tackle" })) }),
    ).toMatchObject({
      ok: false,
      error: /at most 7 rules/,
    });
  });

  it("computes rule slots from level, bond and Tactician", () => {
    expect(maxOrderSlots({ level: 1 })).toBe(2);
    expect(maxOrderSlots({ level: 9 })).toBe(2);
    expect(maxOrderSlots({ level: 10 })).toBe(3);
    expect(maxOrderSlots({ level: 19 })).toBe(3);
    expect(maxOrderSlots({ level: 20 })).toBe(4);
    expect(maxOrderSlots({ level: 30 })).toBe(5);
    expect(maxOrderSlots({ level: 50 })).toBe(5);
    expect(maxOrderSlots({ level: 50, bond: 59 })).toBe(5);
    expect(maxOrderSlots({ level: 50, bond: 60 })).toBe(6);
    expect(maxOrderSlots({ level: 1, bond: 60 })).toBe(3);
    expect(maxOrderSlots({ level: 1, trait: "tactician" })).toBe(3);
    expect(maxOrderSlots({ level: 50, bond: 60, trait: "tactician" })).toBe(7);
    expect(maxOrderSlots({ level: 50, bond: 100, trait: "tactician" })).toBe(7);
    expect(orderSlots({ level: 20 })).toBe(4);
  });
});

describe("orders presets and suggestions (ADR-0117)", () => {
  it("resolves Brawler, Guardian, Trickster and Cautious presets from the loadout", () => {
    const brawler = ordersForPreset("brawler", ["zap", "thunderclap", "tackle", "brace"]);
    expect(brawler).toEqual({
      rules: [
        {
          if: [{ "foe.hp.below": 50 }],
          do: "thunderclap",
          target: "foe.lowestHp",
        },
        { do: "thunderclap", target: "foe.weakestToThisTechnique" },
      ],
    });

    const guardian = ordersForPreset("guardian", ["patch", "cover", "tackle", "zap"]);
    expect(guardian).toEqual({
      rules: [
        {
          if: [{ "partner.hp.below": 50 }],
          do: "patch",
          target: "partner",
        },
        {
          if: [{ "self.status.noPositive": true }],
          do: "cover",
          target: "self",
        },
      ],
    });

    const trickster = ordersForPreset("trickster", ["lull", "zap", "tackle", "sludge-spit"]);
    expect(trickster).toEqual({
      rules: [
        {
          if: [{ "foe.status.none": true }],
          do: "lull",
          target: "foe.lowestHp",
        },
        { do: "sludge-spit", target: "foe.weakestToThisTechnique" },
      ],
    });

    expect(ordersForPreset("cautious", ["tackle"])).toEqual({
      overexert: "never",
      rules: [
        { if: [{ "self.hp.below": 25 }], do: "withdraw" },
        { if: [{ "self.stamina.below": 20 }], do: "rest" },
      ],
    });
  });

  it("drops unresolved tokens, caps slots and falls back safely", () => {
    expect(ordersForPreset("guardian", ["zap", "tackle"])).toEqual({ rules: [] });
    expect(ordersForPreset("missing", ["zap"])).toEqual({ rules: [] });
    expect(ordersForPreset("brawler", ["zap", "tackle"], { maxRules: 1 })).toEqual({
      rules: [{ if: [{ "foe.hp.below": 50 }], do: "tackle", target: "foe.lowestHp" }],
    });
    expect(ordersForPreset("guardian", ["tidal-mend", "zap"])).toEqual({
      rules: [
        { if: [{ "partner.hp.below": 50 }], do: "tidal-mend", target: "partner" },
        {
          if: [{ "self.status.noPositive": true }],
          do: "tidal-mend",
          target: "self",
        },
      ],
    });
  });

  it("auto-selects a role preset and suggests concrete orders", () => {
    expect(autoPresetId(["zap", "tackle"])).toBe("brawler");
    expect(autoPresetId(["patch", "tackle"])).toBe("guardian");
    expect(autoPresetId(["cover", "zap"])).toBe("guardian");
    expect(autoPresetId(["lull", "zap"])).toBe("trickster");
    expect(autoPresetId([])).toBe("brawler");
    expect(suggestOrders(["zap", "tackle"])).toEqual(ordersForPreset("brawler", ["zap", "tackle"]));
    expect(suggestOrders(["patch", "tackle"])).toEqual(
      ordersForPreset("guardian", ["patch", "tackle"]),
    );
    expect(suggestOrders(["lull", "tackle"])).toEqual(
      ordersForPreset("trickster", ["lull", "tackle"]),
    );
    expect(suggestOrders([])).toEqual({ rules: [] });
    expect(suggestOrders(["zap", "tackle"], { maxRules: 1 }).rules).toHaveLength(1);
  });

  it("uses saved orders when present and suggested orders when empty or invalid", () => {
    const saved: Orders = { rules: [{ do: "tackle", target: "foe.lowestHp" }] };
    expect(effectiveOrders(saved, ["zap", "tackle"], { maxRules: 2 })).toEqual(saved);
    expect(effectiveOrders({ rules: [] }, ["zap", "tackle"], { maxRules: 2 })).toEqual(
      suggestOrders(["zap", "tackle"], { maxRules: 2 }),
    );
    expect(effectiveOrders({ nope: true }, ["zap", "tackle"], { maxRules: 2 })).toEqual(
      suggestOrders(["zap", "tackle"], { maxRules: 2 }),
    );
    expect(
      effectiveOrders({ rules: [{ do: "tackle" }, { do: "brace" }] }, ["zap", "tackle"], {
        maxRules: 1,
      }),
    ).toEqual(suggestOrders(["zap", "tackle"], { maxRules: 1 }));
  });
});

describe("orders evaluator (ADR-0117)", () => {
  it("runs the first matching rule, tracks first turn, and validates orders input", () => {
    const attacker = mon({
      id: "a1",
      level: 30,
      stats: { ...STATS, wits: 100 },
      techniques: ["tackle", "brace"],
      orders: {
        rules: [
          { if: [{ "self.firstTurn": true }], do: "brace" },
          { do: "tackle", target: "foe.lowestHp" },
        ],
      },
    });
    const defender = mon({
      id: "d1",
      stats: { ...STATS, wits: 1 },
      techniques: ["tackle"],
    });
    const result = simulateBattleV2(battle([attacker], [defender]));
    expect(eventsOf(result.events, "brace")).toEqual([[1, "brace", 0]]);
    const techs = eventsOf(result.events, "tech").filter((event) => event[2] === 0);
    expect(techs[0]?.[3]).toBe(1);
    expect(techs[0]?.[0]).toBe(1);
    expect(techs.some((event) => event[0] === 2 && event[3] === 0)).toBe(true);
    expect(() =>
      simulateBattleV2(
        battle([mon({ id: "a1", orders: { rules: [{ do: "nope" }] } })], [defender]),
      ),
    ).toThrow(/orders: Rule 1: unknown action/);
    expect(() => simulateBattleV2(battle([mon({ id: "a1", bond: 101 })], [defender]))).toThrow(
      /bond must be an integer 0-100/,
    );
  });

  it("checks self HP, stamina and status conditions", () => {
    const hpOrder = {
      rules: [
        { if: [{ "self.hp.below": 50 }], do: "brace" },
        { do: "tackle", target: "foe.lowestHp" },
      ],
    };
    const attacker = mon({
      id: "a1",
      stats: { ...STATS, vigor: 100, wits: 1 },
      techniques: ["tackle", "brace"],
      orders: hpOrder,
    });
    const defender = mon({
      id: "d1",
      stats: { ...STATS, wits: 100 },
      techniques: ["maul"],
    });
    const result = simulateBattleV2(battle([attacker], [defender]));
    expect(eventsOf(result.events, "brace")).toEqual([[2, "brace", 0]]);
    expect(eventsOf(result.events, "tech").some((event) => event[0] === 1 && event[2] === 0)).toBe(
      true,
    );

    const staminaAttacker = mon({
      id: "a2",
      stats: { ...STATS, stamina: 100, wits: 100 },
      techniques: ["bog-surge", "brace"],
      orders: {
        rules: [{ if: [{ "self.stamina.below": 100 }], do: "brace" }, { do: "bog-surge" }],
      },
    });
    const restDefender = mon({ id: "d2", stats: { ...STATS, wits: 1 }, techniques: [] });
    const staminaResult = simulateBattleV2(battle([staminaAttacker], [restDefender]));
    expect(eventsOf(staminaResult.events, "brace")[0]).toEqual([2, "brace", 0]);

    const statusAttacker = mon({
      id: "a3",
      types: ["gale"],
      stats: { ...STATS, wits: 1 },
      techniques: ["tackle", "brace"],
      orders: {
        rules: [
          { if: [{ "self.status.negative": true }], do: "brace" },
          { do: "tackle", target: "foe.lowestHp" },
        ],
      },
    });
    const poisoner = mon({
      id: "d3",
      stats: { ...STATS, wits: 100 },
      techniques: ["miasma"],
    });
    const statusResult = simulateBattleV2(battle([statusAttacker], [poisoner]));
    expect(
      eventsOf(statusResult.events, "status").some(
        (event) => event[0] === 1 && event[2] === 0 && event[3] === "poisoned",
      ),
    ).toBe(true);
    expect(eventsOf(statusResult.events, "brace")[0]).toEqual([2, "brace", 0]);
  });

  it("checks partner HP, type, negative status and partner KO", () => {
    const actor = mon({
      id: "a1",
      stats: { ...STATS, wits: 100 },
      techniques: ["patch", "brace", "tackle"],
      orders: {
        rules: [
          { if: [{ "partner.hp.below": 50 }], do: "patch", target: "partner" },
          { if: [{ "partner.isType": "tide" }], do: "brace" },
          { do: "tackle", target: "foe.lowestHp" },
        ],
      },
    });
    const partner = mon({
      id: "a2",
      types: ["tide"],
      stats: { ...STATS, vigor: 80, wits: 1 },
      techniques: ["tackle"],
    });
    const brute = mon({
      id: "d1",
      stats: { ...STATS, wits: 1 },
      techniques: ["maul"],
    });
    const result = simulateBattleV2(
      battle([actor, partner], [brute], { activeA: ["a1", "a2"], activeD: ["d1"] }),
    );
    expect(eventsOf(result.events, "brace")).toEqual([[1, "brace", 0]]);
    const heals = eventsOf(result.events, "heal").filter(
      (event) => event[0] === 2 && event[2] === 1,
    );
    expect(heals.length).toBeGreaterThan(0);

    const poisonPartner = mon({
      id: "b1",
      types: ["gale"],
      stats: { ...STATS, wits: 1 },
      techniques: ["brace", "tackle"],
      orders: {
        rules: [
          {
            if: [{ "partner.status.negative": true }, { "partner.status.is": "poisoned" }],
            do: "brace",
          },
          { do: "tackle", target: "foe.lowestHp" },
        ],
      },
    });
    const poisonPartnerAlly = mon({
      id: "b2",
      types: ["gale"],
      stats: { ...STATS, wits: 1 },
      techniques: ["tackle"],
    });
    const miasmaFoe = mon({
      id: "d2",
      stats: { ...STATS, wits: 100 },
      techniques: ["miasma"],
    });
    const poisonResult = simulateBattleV2(
      battle([poisonPartner, poisonPartnerAlly], [miasmaFoe], {
        activeA: ["b1", "b2"],
        activeD: ["d2"],
      }),
    );
    expect(
      eventsOf(poisonResult.events, "status").some(
        (event) => event[0] === 1 && event[2] === 1 && event[3] === "poisoned",
      ),
    ).toBe(true);
    expect(eventsOf(poisonResult.events, "brace")[0]).toEqual([2, "brace", 0]);

    const avenger = mon({
      id: "c1",
      stats: { ...STATS, wits: 1 },
      techniques: ["tackle", "brace"],
      orders: {
        rules: [
          { if: [{ "self.partnerKo": true }], do: "brace" },
          { do: "tackle", target: "foe.lowestHp" },
        ],
      },
    });
    const fragile = mon({
      id: "c2",
      stats: { ...STATS, vigor: 1, wits: 1 },
      techniques: ["tackle"],
    });
    const killer = mon({
      id: "d3",
      stats: { ...STATS, wits: 100 },
      techniques: ["maul"],
    });
    const koResult = simulateBattleV2(
      battle([avenger, fragile], [killer], { activeA: ["c1", "c2"], activeD: ["d3"] }),
    );
    expect(eventsOf(koResult.events, "ko").some((event) => event[2] === 1)).toBe(true);
    expect(eventsOf(koResult.events, "brace")[0]).toEqual([2, "brace", 0]);
  });

  it("checks foe weaknesses, resistances, status, HP, setup and evading", () => {
    const attacker = mon({
      id: "a1",
      types: ["ember"],
      stats: { ...STATS, wits: 100 },
      techniques: ["ember-flick", "tackle"],
      orders: {
        rules: [
          {
            if: [{ "foe.weakTo": "ember-flick" }],
            do: "ember-flick",
            target: "foe.weakestToThisTechnique",
          },
          { do: "tackle", target: "foe.lowestHp" },
        ],
      },
    });
    const weakFoe = mon({
      id: "d1",
      types: ["verdant"],
      stats: { ...STATS, vigor: 500, wits: 1 },
      techniques: [],
    });
    const resistingFoe = mon({
      id: "d2",
      types: ["tide"],
      stats: { ...STATS, vigor: 50, wits: 1 },
      techniques: [],
    });
    const weakResult = simulateBattleV2(
      battle([attacker], [weakFoe, resistingFoe], { activeD: ["d1", "d2"] }),
    );
    const weakHits = eventsOf(weakResult.events, "hit").filter((event) => event[2] === 0);
    expect(weakHits[0]?.[3]).toBe(1);
    expect(weakHits[0]?.[4]).toBe(0);

    const resistOrder = {
      rules: [
        { if: [{ "foe.resistsMyTypes": true }], do: "brace" },
        { do: "tackle", target: "foe.lowestHp" },
      ],
    };
    const resistedResult = simulateBattleV2(
      battle(
        [mon({ id: "r1", types: ["mire"], techniques: ["tackle", "brace"], orders: resistOrder })],
        [mon({ id: "r2", types: ["mire"], techniques: [] })],
      ),
    );
    expect(eventsOf(resistedResult.events, "brace")[0]).toEqual([1, "brace", 0]);
    const notResistedResult = simulateBattleV2(
      battle(
        [mon({ id: "r3", types: ["mire"], techniques: ["tackle", "brace"], orders: resistOrder })],
        [mon({ id: "r4", types: ["verdant"], techniques: [] })],
      ),
    );
    expect(eventsOf(notResistedResult.events, "brace")).toHaveLength(0);

    const statusAttacker = mon({
      id: "s1",
      stats: { ...STATS, wits: 100 },
      techniques: ["lull", "tackle", "brace"],
      orders: {
        rules: [
          { if: [{ "foe.status.is": "asleep" }], do: "brace" },
          { if: [{ "foe.status.none": true }], do: "lull", target: "foe.lowestHp" },
          { do: "tackle", target: "foe.lowestHp" },
        ],
      },
    });
    const statusFoe = mon({
      id: "s2",
      types: ["mire"],
      stats: { ...STATS, wits: 1 },
      techniques: [],
    });
    const statusResult = simulateBattleV2(battle([statusAttacker], [statusFoe]));
    expect(eventsOf(statusResult.events, "brace")[0]).toEqual([2, "brace", 0]);
    expect(
      eventsOf(statusResult.events, "tech").some((event) => event[0] === 1 && event[3] === 0),
    ).toBe(true);

    const hpAttacker = mon({
      id: "h1",
      stats: { ...STATS, wits: 100 },
      techniques: ["tackle", "brace"],
      orders: {
        rules: [
          { if: [{ "foe.hp.below": 50 }], do: "brace" },
          { do: "tackle", target: "foe.lowestHp" },
        ],
      },
    });
    const hpFoe = mon({ id: "h2", stats: { ...STATS, vigor: 35, wits: 1 }, techniques: [] });
    const hpResult = simulateBattleV2(battle([hpAttacker], [hpFoe]));
    expect(eventsOf(hpResult.events, "brace")).toEqual([[2, "brace", 0]]);

    const setupAttacker = mon({
      id: "u1",
      stats: { ...STATS, wits: 100 },
      techniques: ["tackle", "brace"],
      orders: {
        rules: [
          { if: [{ "foe.isSettingUp": true }], do: "brace" },
          { do: "tackle", target: "foe.lowestHp" },
        ],
      },
    });
    const setupFoe = mon({ id: "u2", stats: { ...STATS, wits: 1 }, techniques: ["kindle"] });
    const setupResult = simulateBattleV2(battle([setupAttacker], [setupFoe]));
    expect(eventsOf(setupResult.events, "brace")).toEqual([[2, "brace", 0]]);

    const evadeAttacker = mon({
      id: "e1",
      stats: { ...STATS, wits: 100 },
      techniques: ["gust", "brace"],
      orders: {
        rules: [
          { if: [{ "foe.isEvading": true }], do: "brace" },
          { do: "gust", target: "foe.lowestHp" },
        ],
      },
    });
    const evadeFoe = mon({ id: "e2", stats: { ...STATS, wits: 1 }, techniques: ["updraft"] });
    const evadeResult = simulateBattleV2(battle([evadeAttacker], [evadeFoe]));
    expect(eventsOf(evadeResult.events, "brace")[0]).toEqual([2, "brace", 0]);
  });

  it("checks weather, terrain, turn, Dusk, defending and attacking", () => {
    const weatherAttacker = mon({
      id: "w1",
      stats: { ...STATS, wits: 100 },
      techniques: ["drizzle-call", "tackle"],
      orders: {
        rules: [
          { if: [{ "field.weather.not": "drizzle" }], do: "drizzle-call" },
          { if: [{ "field.weather.is": "drizzle" }], do: "tackle", target: "foe.lowestHp" },
        ],
      },
    });
    const weatherFoe = mon({ id: "w2", stats: { ...STATS, wits: 1 }, techniques: [] });
    const weatherResult = simulateBattleV2(battle([weatherAttacker], [weatherFoe]));
    expect(eventsOf(weatherResult.events, "weather")[0]).toEqual([1, "weather", "drizzle", 5]);
    const weatherTechs = eventsOf(weatherResult.events, "tech").filter((event) => event[2] === 0);
    expect(weatherTechs[0]?.[0]).toBe(1);
    expect(weatherTechs[0]?.[3]).toBe(0);
    expect(weatherTechs[1]?.[0]).toBe(2);
    expect(weatherTechs[1]?.[3]).toBe(1);
    expect(weatherTechs[1]?.[4]).toBe(1);

    const terrainResult = simulateBattleV2(
      battle(
        [
          mon({
            id: "t1",
            techniques: ["tackle", "brace"],
            orders: {
              rules: [
                { if: [{ "field.terrain.is": "mirefield" }], do: "brace" },
                { do: "tackle", target: "foe.lowestHp" },
              ],
            },
          }),
        ],
        [mon({ id: "t2", techniques: [] })],
      ),
    );
    expect(eventsOf(terrainResult.events, "brace")[0]).toEqual([1, "brace", 0]);

    const turnResult = simulateBattleV2(
      battle(
        [
          mon({
            id: "n1",
            techniques: ["tackle", "brace"],
            orders: {
              rules: [
                { if: [{ "field.turn.atLeast": 2 }], do: "brace" },
                { do: "tackle", target: "foe.lowestHp" },
              ],
            },
          }),
        ],
        [mon({ id: "n2", techniques: [] })],
      ),
    );
    expect(eventsOf(turnResult.events, "brace")[0]).toEqual([2, "brace", 0]);

    const longResult = simulateBattleV2(
      battle(
        [
          mon({
            id: "k1",
            stats: { ...STATS, vigor: 5000, wits: 100 },
            techniques: ["tackle", "brace"],
            orders: {
              rules: [
                { if: [{ "field.dusk": true }], do: "brace" },
                { do: "tackle", target: "foe.lowestHp" },
              ],
            },
          }),
        ],
        [mon({ id: "k2", stats: { ...STATS, vigor: 5000, wits: 1 }, techniques: [] })],
      ),
    );
    const duskBrace = eventsOf(longResult.events, "brace")[0];
    expect(duskBrace?.[0]).toBe(9);
    expect(duskBrace?.[2]).toBe(0);

    const sideResult = simulateBattleV2(
      battle(
        [
          mon({
            id: "p1",
            techniques: ["tackle", "brace"],
            orders: {
              rules: [
                { if: [{ "field.attacking": true }], do: "brace" },
                { do: "tackle", target: "foe.lowestHp" },
              ],
            },
          }),
        ],
        [
          mon({
            id: "p2",
            techniques: ["tackle", "brace"],
            orders: {
              rules: [
                { if: [{ "field.defending": true }], do: "brace" },
                { do: "tackle", target: "foe.lowestHp" },
              ],
            },
          }),
        ],
      ),
    );
    expect(eventsOf(sideResult.events, "brace").filter((event) => event[0] === 1)).toEqual([
      [1, "brace", 0],
      [1, "brace", 1],
    ]);
  });

  it("selects foe targets: lowest HP, weakest to technique, highest offense and last hitter", () => {
    const lowestAttacker = mon({
      id: "l1",
      stats: { ...STATS, wits: 100 },
      techniques: ["tackle"],
      orders: { rules: [{ do: "tackle", target: "foe.lowestHp" }] },
    });
    const lowestResult = simulateBattleV2(
      battle(
        [lowestAttacker],
        [
          mon({ id: "l2", stats: { ...STATS, vigor: 300, wits: 1 }, techniques: [] }),
          mon({ id: "l3", stats: { ...STATS, vigor: 100, wits: 1 }, techniques: [] }),
        ],
        { activeD: ["l2", "l3"] },
      ),
    );
    expect(eventsOf(lowestResult.events, "hit")[0]?.[3]).toBe(2);

    const offenseAttacker = mon({
      id: "o1",
      stats: { ...STATS, wits: 100 },
      techniques: ["tackle"],
      orders: { rules: [{ do: "tackle", target: "foe.highestOffense" }] },
    });
    const offenseResult = simulateBattleV2(
      battle(
        [offenseAttacker],
        [
          mon({ id: "o2", stats: { ...STATS, bite: 100, spark: 50, wits: 1 }, techniques: [] }),
          mon({ id: "o3", stats: { ...STATS, bite: 10, spark: 90, wits: 1 }, techniques: [] }),
        ],
        { activeD: ["o2", "o3"] },
      ),
    );
    expect(eventsOf(offenseResult.events, "hit")[0]?.[3]).toBe(1);

    const lastHitAttacker = mon({
      id: "x1",
      stats: { ...STATS, vigor: 500, wits: 1 },
      techniques: ["tackle", "brace"],
      orders: {
        rules: [
          { if: [{ "field.turn.atLeast": 2 }], do: "tackle", target: "foe.thatHitMeLast" },
          { do: "brace" },
        ],
      },
    });
    const lastHitResult = simulateBattleV2(
      battle(
        [lastHitAttacker],
        [
          mon({ id: "x2", stats: { ...STATS, wits: 100 }, techniques: ["tackle"] }),
          mon({ id: "x3", stats: { ...STATS, wits: 1 }, techniques: [] }),
        ],
        { activeD: ["x2", "x3"] },
      ),
    );
    const turn2Hit = eventsOf(lastHitResult.events, "hit").find(
      (event) => event[0] === 2 && event[2] === 0,
    );
    expect(turn2Hit?.[3]).toBe(1);

    const incompatible = simulateBattleV2(
      battle(
        [
          mon({
            id: "i1",
            stats: { ...STATS, wits: 100 },
            techniques: ["kindle", "tackle"],
            orders: {
              rules: [
                { if: [{ "field.weather.is": "drizzle" }], do: "brace" },
                { do: "kindle", target: "partner" },
                { do: "tackle", target: "foe.lowestHp" },
              ],
            },
          }),
        ],
        [mon({ id: "i2", techniques: [] })],
      ),
    );
    const firstTech = eventsOf(incompatible.events, "tech").find((event) => event[2] === 0);
    expect(firstTech?.[3]).toBe(1);
  });

  it("skips redundant status, heal, weather and Rest rules", () => {
    const statusAttacker = mon({
      id: "r1",
      stats: { ...STATS, wits: 100 },
      techniques: ["miasma", "tackle"],
      orders: { rules: [{ do: "miasma" }] },
    });
    const statusFoe = mon({
      id: "r2",
      types: ["gale"],
      stats: { ...STATS, vigor: 100, wits: 1 },
      techniques: [],
    });
    const statusResult = simulateBattleV2(battle([statusAttacker], [statusFoe]));
    const actorTechs = eventsOf(statusResult.events, "tech").filter((event) => event[2] === 0);
    expect(actorTechs[0]?.[0]).toBe(1);
    expect(actorTechs[0]?.[3]).toBe(0);
    expect(actorTechs.some((event) => event[0] === 2 && event[3] === 0)).toBe(false);
    expect(actorTechs.some((event) => event[0] === 2 && event[3] === 1)).toBe(true);

    const healAttacker = mon({
      id: "h1",
      stats: { ...STATS, wits: 100 },
      techniques: ["patch", "tackle"],
      orders: { rules: [{ do: "patch", target: "self" }] },
    });
    const healFoe = mon({ id: "h2", stats: { ...STATS, vigor: 100, wits: 1 }, techniques: [] });
    const healResult = simulateBattleV2(battle([healAttacker], [healFoe]));
    expect(eventsOf(healResult.events, "heal")).toHaveLength(0);
    expect(
      eventsOf(healResult.events, "tech").some((event) => event[2] === 0 && event[3] === 1),
    ).toBe(true);

    const drizzle = TECHNIQUES.find((tech) => tech.id === "drizzle-call") as Technique;
    const content = contentWithTechniques([
      ...TECHNIQUES.filter((tech) => tech.id !== "drizzle-call"),
      { ...drizzle, cooldown: 0 },
    ]);
    const weatherAttacker = mon({
      id: "w1",
      stats: { ...STATS, wits: 100 },
      techniques: ["drizzle-call", "tackle"],
      orders: { rules: [{ do: "drizzle-call" }] },
    });
    const weatherFoe = mon({ id: "w2", stats: { ...STATS, vigor: 100, wits: 1 }, techniques: [] });
    const weatherResult = simulateBattleV2(battle([weatherAttacker], [weatherFoe]), content);
    const weatherTechs = eventsOf(weatherResult.events, "tech").filter((event) => event[2] === 0);
    expect(weatherTechs[0]?.[0]).toBe(1);
    expect(weatherTechs[0]?.[3]).toBe(0);
    expect(weatherTechs[1]?.[0]).toBe(2);
    expect(weatherTechs[1]?.[3]).toBe(1);
    expect(weatherTechs.some((event) => event[0] === 2 && event[3] === 0)).toBe(false);

    const restAttacker = mon({
      id: "q1",
      stats: { ...STATS, wits: 100 },
      techniques: ["tackle"],
      orders: { rules: [{ do: "rest" }] },
    });
    const restFoe = mon({ id: "q2", stats: { ...STATS, vigor: 100, wits: 1 }, techniques: [] });
    const restResult = simulateBattleV2(battle([restAttacker], [restFoe]));
    expect(eventsOf(restResult.events, "rest").filter((event) => event[2] === 0)).toHaveLength(0);
    expect(
      eventsOf(restResult.events, "tech").some((event) => event[2] === 0 && event[3] === 0),
    ).toBe(true);
  });

  it("skips cooldown, taunt-blocked, unavailable and partnerless rules", () => {
    const cooldownAttacker = mon({
      id: "c1",
      stats: { ...STATS, wits: 100 },
      techniques: ["lull", "tackle"],
      orders: {
        rules: [
          { do: "lull", target: "foe.lowestHp" },
          { do: "tackle", target: "foe.lowestHp" },
        ],
      },
    });
    const cooldownFoe = mon({ id: "c2", stats: { ...STATS, wits: 1 }, techniques: [] });
    const cooldownResult = simulateBattleV2(battle([cooldownAttacker], [cooldownFoe]));
    const turn2Tech = eventsOf(cooldownResult.events, "tech").find(
      (event) => event[0] === 2 && event[2] === 0,
    );
    expect(turn2Tech?.[3]).toBe(1);

    const tauntAttacker = mon({
      id: "t1",
      stats: { ...STATS, wits: 1 },
      techniques: ["lull", "tackle"],
      orders: {
        rules: [
          { do: "lull", target: "foe.lowestHp" },
          { do: "tackle", target: "foe.lowestHp" },
        ],
      },
    });
    const taunter = mon({ id: "t2", stats: { ...STATS, wits: 100 }, techniques: ["taunt"] });
    const tauntResult = simulateBattleV2(battle([tauntAttacker], [taunter]));
    expect(eventsOf(tauntResult.events, "taunt").length).toBeGreaterThan(0);
    const tauntedTurn2 = eventsOf(tauntResult.events, "tech").find(
      (event) => event[0] === 2 && event[2] === 0,
    );
    expect(tauntedTurn2?.[3]).toBe(1);

    const unavailableAttacker = mon({
      id: "u1",
      stats: { ...STATS, wits: 100 },
      techniques: ["tackle"],
      orders: {
        rules: [
          { do: "kindle" },
          { do: "patch", target: "partner" },
          { do: "tackle", target: "foe.lowestHp" },
        ],
      },
    });
    const unavailableFoe = mon({ id: "u2", stats: { ...STATS, wits: 1 }, techniques: [] });
    const unavailableResult = simulateBattleV2(battle([unavailableAttacker], [unavailableFoe]));
    const firstTech = eventsOf(unavailableResult.events, "tech").find((event) => event[2] === 0);
    expect(firstTech?.[3]).toBe(0);
  });

  it("overexerts only when it KOs unless forbidden", () => {
    const makeAttacker = (orders: Orders) =>
      mon({
        id: "o1",
        stats: { ...STATS, stamina: 1, vigor: 100, wits: 100 },
        techniques: ["tackle"],
        orders,
      });
    const fragile = mon({ id: "o2", stats: { ...STATS, vigor: 1, wits: 1 }, techniques: [] });
    const tough = mon({ id: "o3", stats: { ...STATS, vigor: 500, wits: 1 }, techniques: [] });

    const allowed = simulateBattleV2(
      battle([makeAttacker({ rules: [{ do: "tackle" }] })], [fragile]),
    );
    expect(allowed.winner).toBe("attacker");
    expect(allowed.turns).toBe(1);
    expect(eventsOf(allowed.events, "hit").some((event) => event[2] === 0)).toBe(true);
    expect(eventsOf(allowed.events, "status").some((event) => event[3] === "winded")).toBe(true);

    const never = simulateBattleV2(
      battle([makeAttacker({ rules: [{ do: "tackle" }], overexert: "never" })], [fragile]),
    );
    expect(eventsOf(never.events, "hit").some((event) => event[2] === 0)).toBe(false);
    expect(eventsOf(never.events, "rest").length).toBeGreaterThan(0);

    const noKo = simulateBattleV2(battle([makeAttacker({ rules: [{ do: "tackle" }] })], [tough]));
    expect(eventsOf(noKo.events, "hit").some((event) => event[2] === 0)).toBe(false);

    const ruleNever = simulateBattleV2(
      battle(
        [
          mon({
            id: "o4",
            stats: { ...STATS, stamina: 1, vigor: 100, wits: 100 },
            techniques: ["tackle"],
            orders: {
              overexert: "if-ko",
              rules: [{ do: "tackle", overexert: "never" }, { do: "withdraw" }],
            },
          }),
          mon({ id: "o5", stats: { ...STATS, wits: 100 }, techniques: ["tackle"] }),
        ],
        [fragile],
      ),
    );
    expect(eventsOf(ruleNever.events, "withdraw")).toEqual([[1, "withdraw", 0]]);
    expect(eventsOf(ruleNever.events, "hit").some((event) => event[2] === 0)).toBe(false);
  });

  it("withdraws to the reserve, resets stages and respects Snared and empty reserves", () => {
    const withdrawer = mon({
      id: "a1",
      stats: { ...STATS, wits: 100 },
      techniques: ["kindle", "tackle"],
      orders: {
        rules: [{ if: [{ "field.turn.atLeast": 2 }], do: "withdraw" }, { do: "kindle" }],
      },
    });
    const reserve = mon({
      id: "a2",
      stats: { ...STATS, wits: 100 },
      techniques: ["tackle"],
      orders: { rules: [{ do: "tackle", target: "foe.lowestHp" }] },
    });
    const foe = mon({ id: "d1", stats: { ...STATS, vigor: 500, wits: 1 }, techniques: [] });
    const result = simulateBattleV2(battle([withdrawer, reserve], [foe]));
    expect(eventsOf(result.events, "withdraw")).toEqual([[2, "withdraw", 0]]);
    expect(
      eventsOf(result.events, "stage").some(
        (event) => event[0] === 2 && event[2] === 0 && event[3] === "spark" && event[5] === 0,
      ),
    ).toBe(true);
    expect(eventsOf(result.events, "enter").some((event) => event[0] === 2 && event[2] === 1)).toBe(
      true,
    );
    expect(eventsOf(result.events, "tech").some((event) => event[0] === 3 && event[2] === 1)).toBe(
      true,
    );
    expect(result.knockedOut).toEqual([]);

    const snared = simulateBattleV2(
      battle(
        [
          mon({
            id: "s1",
            types: ["gale"],
            stats: { ...STATS, wits: 1 },
            techniques: ["tackle", "brace"],
            orders: {
              rules: [{ if: [{ "field.turn.atLeast": 2 }], do: "withdraw" }, { do: "brace" }],
            },
          }),
          mon({ id: "s2", stats: { ...STATS, wits: 1 }, techniques: ["tackle"] }),
        ],
        [mon({ id: "s3", stats: { ...STATS, wits: 100 }, techniques: ["snare-roots"] })],
      ),
    );
    expect(
      eventsOf(snared.events, "status").some(
        (event) => event[0] === 1 && event[2] === 0 && event[3] === "snared",
      ),
    ).toBe(true);
    expect(eventsOf(snared.events, "withdraw")).toHaveLength(0);

    const solo = simulateBattleV2(
      battle(
        [
          mon({
            id: "z1",
            stats: { ...STATS, wits: 100 },
            techniques: ["tackle"],
            orders: { rules: [{ do: "withdraw" }] },
          }),
        ],
        [mon({ id: "z2", stats: { ...STATS, wits: 1 }, techniques: [] })],
      ),
    );
    expect(eventsOf(solo.events, "withdraw")).toHaveLength(0);
    expect(eventsOf(solo.events, "tech").some((event) => event[2] === 0)).toBe(true);
  });

  it("caps active rules at the creature's slots, including Bond 60 and Tactician", () => {
    const orders: Orders = {
      rules: [
        { if: [{ "field.weather.is": "drizzle" }], do: "brace" },
        { if: [{ "field.weather.is": "drizzle" }], do: "brace" },
        { do: "withdraw" },
      ],
    };
    const noTrait = simulateBattleV2(
      battle(
        [
          mon({ id: "a1", level: 1, techniques: ["tackle"], orders }),
          mon({ id: "a2", level: 1, techniques: ["tackle"] }),
        ],
        [mon({ id: "d1", techniques: [] })],
      ),
    );
    expect(eventsOf(noTrait.events, "withdraw")).toHaveLength(0);

    const tactician = simulateBattleV2(
      battle(
        [
          mon({ id: "b1", level: 1, trait: "tactician", techniques: ["tackle"], orders }),
          mon({ id: "b2", level: 1, techniques: ["tackle"] }),
        ],
        [mon({ id: "d2", techniques: [] })],
      ),
    );
    expect(eventsOf(tactician.events, "withdraw")).toEqual([[1, "withdraw", 0]]);

    const bond = simulateBattleV2(
      battle(
        [
          mon({ id: "c1", level: 1, bond: 60, techniques: ["tackle"], orders }),
          mon({ id: "c2", level: 1, techniques: ["tackle"] }),
        ],
        [mon({ id: "d3", techniques: [] })],
      ),
    );
    expect(eventsOf(bond.events, "withdraw")).toEqual([[1, "withdraw", 0]]);
  });

  it("is deterministic with orders and keeps the fallback default AI", () => {
    const make = () =>
      battle(
        [
          mon({
            id: "a1",
            techniques: ["tackle", "brace"],
            orders: {
              rules: [
                { if: [{ "foe.hp.below": 50 }], do: "tackle", target: "foe.lowestHp" },
                { do: "brace" },
              ],
            },
          }),
        ],
        [mon({ id: "d1", techniques: ["tackle"], stats: { ...STATS, vigor: 500 } })],
      );
    const first = simulateBattleV2(make());
    const second = simulateBattleV2(make());
    expect(second.events).toEqual(first.events);
    expect(first.events.some((event) => event[1] === "tech")).toBe(true);

    const fallback = simulateBattleV2(
      battle(
        [mon({ id: "f1", techniques: ["tackle"], orders: { rules: [] } })],
        [mon({ id: "f2", stats: { ...STATS, vigor: 100 }, techniques: [] })],
      ),
    );
    expect(eventsOf(fallback.events, "hit").some((event) => event[2] === 0)).toBe(true);
  });
});
