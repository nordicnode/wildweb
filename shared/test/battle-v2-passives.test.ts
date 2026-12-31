import { describe, expect, it } from "vitest";
import {
  BATTLE_CONTENT,
  BATTLE_CONTENT_VERSION,
  type BattleEventV2,
  type BattleFieldV2,
  type BattleInputV2,
  type CombatantV2,
  contentWithTechniques,
  getItem,
  getQuirk,
  getTrait,
  ITEM_IDS,
  ITEM_MAP,
  ITEMS,
  type ItemDefinition,
  isItemId,
  isQuirkId,
  isTraitId,
  PassivesDataError,
  parseItems,
  parseTraits,
  QUIRK_IDS,
  QUIRK_MAP,
  QUIRKS,
  type QuirkDefinition,
  simulateBattleV2,
  TECHNIQUES,
  type Technique,
  TRAIT_IDS,
  TRAIT_MAP,
  TRAITS,
  type TraitDefinition,
  toBattleLogV2,
} from "../src/index";

const STATS = {
  vigor: 500,
  stamina: 100,
  bite: 150,
  guard: 40,
  spark: 150,
  ward: 40,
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

function contentWith(...extra: Technique[]) {
  return contentWithTechniques([...TECHNIQUES, ...extra]);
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
    seed: options.seed ?? "passive-seed",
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

type HitEvent = [number, "hit", number, number, number, number, number, number];
type StageEvent = [number, "stage", number, string, number, number, number];
type StatusEvent = [number, "status", number, string, number, number];

function eventsOf(events: readonly BattleEventV2[], kind: string): BattleEventV2[] {
  return events.filter((event) => event[1] === kind);
}

function hitsOf(events: readonly BattleEventV2[]): HitEvent[] {
  return eventsOf(events, "hit") as HitEvent[];
}

function stagesOf(events: readonly BattleEventV2[]): StageEvent[] {
  return eventsOf(events, "stage") as StageEvent[];
}

function statusesOf(events: readonly BattleEventV2[]): StatusEvent[] {
  return eventsOf(events, "status") as StatusEvent[];
}

function run(
  attackers: CombatantV2[],
  defenders: CombatantV2[],
  options: Parameters<typeof battle>[2] = {},
) {
  return simulateBattleV2(battle(attackers, defenders, options), contentWith());
}

function damageOf(
  attackerOver: Partial<CombatantV2>,
  defenderOver: Partial<CombatantV2>,
  tech: Technique,
  options: Parameters<typeof battle>[2] = {},
): number {
  const attacker = mon({
    id: "a",
    techniques: [tech.id],
    types: ["mire"],
    ...attackerOver,
  });
  const defender = mon({
    id: "d",
    types: ["ember"],
    ...defenderOver,
  });
  const result = simulateBattleV2(
    battle([attacker], [defender], { seed: "damage-seed", ...options }),
    contentWith(tech),
  );
  return (hitsOf(result.events)[0] as HitEvent)[5];
}

describe("battle v2 passive data (ADR-0116)", () => {
  it("bundles 24 named traits + 12 Adepts, 10 quirks and 31 items", () => {
    expect(TRAITS.map((t) => t.id)).toEqual([...TRAIT_IDS]);
    expect(TRAITS).toHaveLength(36);
    expect(TRAITS.filter((t) => t.group === "named")).toHaveLength(24);
    expect(TRAITS.filter((t) => t.group === "adept")).toHaveLength(12);
    expect(QUIRKS.map((q) => q.id)).toEqual([...QUIRK_IDS]);
    expect(QUIRKS).toHaveLength(10);
    expect(ITEMS.map((i) => i.id)).toEqual([...ITEM_IDS]);
    expect(ITEMS).toHaveLength(31);
    expect(TRAIT_MAP.size).toBe(36);
    expect(QUIRK_MAP.size).toBe(10);
    expect(ITEM_MAP.size).toBe(31);
    expect(BATTLE_CONTENT.traits.size).toBe(36);
    expect(BATTLE_CONTENT.quirks.size).toBe(10);
    expect(BATTLE_CONTENT.items.size).toBe(31);
    expect(isTraitId("warden")).toBe(true);
    expect(isTraitId("nope")).toBe(false);
    expect(isQuirkId("stormborn")).toBe(true);
    expect(isQuirkId("nope")).toBe(false);
    expect(isItemId("shell-bell")).toBe(true);
    expect(isItemId("nope")).toBe(false);
    expect(getTrait("warden")?.name).toBe("Warden");
    expect(getQuirk("keen-eye")?.name).toBe("Keen Eye");
    expect(getItem("last-leaf")?.name).toBe("Last Leaf");
  });

  it("carries the documented trait, quirk and item numbers", () => {
    expect(getTrait("warden")?.effects).toEqual([
      {
        kind: "start-stages",
        when: "defending",
        group: "warden",
        stages: [
          { stat: "guard", delta: 1 },
          { stat: "ward", delta: 1 },
        ],
      },
    ]);
    expect(getTrait("raider")?.effects).toEqual([
      { kind: "start-stage-higher", when: "attacking", stats: ["bite", "spark"], delta: 1 },
    ]);
    expect(getTrait("pack-leader")?.effects).toEqual([
      { kind: "aura", name: "pack-leader", scope: "partner", type: "feral", pct: 10 },
    ]);
    expect(getTrait("spiked-hide")?.effects).toEqual([
      { kind: "thorns", trigger: "physical", divisor: 16 },
    ]);
    expect(getTrait("thick-shell")?.effects).toEqual([
      { kind: "damage-taken", class: "physical", pct: -20 },
    ]);
    expect(getTrait("arcane-bark")?.effects).toEqual([
      { kind: "damage-taken", class: "special", pct: -20 },
    ]);
    expect(getTrait("static-coat")?.effects).toEqual([
      { kind: "thorns-status", trigger: "physical", status: "shocked", chance: 30 },
    ]);
    expect(getTrait("gills")?.effects).toEqual([
      { kind: "status-immunity", statuses: ["soaked"] },
      { kind: "weather-stage", weather: "drizzle", stat: "wits", delta: 1 },
    ]);
    expect(getTrait("hot-blooded")?.effects).toEqual([
      { kind: "status-immunity", statuses: ["chilled", "frozen"] },
      { kind: "hit-by-type-stage", type: "ember", stat: "bite", delta: 1 },
    ]);
    expect(getTrait("antifreeze")?.effects).toEqual([
      { kind: "status-immunity", statuses: ["chilled", "frozen"] },
      { kind: "damage-taken", type: "frost", pct: -25 },
    ]);
    expect(getTrait("lightweight")?.effects).toEqual([
      { kind: "priority-override", from: "quick", rank: 1 },
    ]);
    expect(getTrait("opportunist")?.effects).toEqual([
      { kind: "damage-dealt", condition: "target-has-negative-status", pct: 25 },
    ]);
    expect(getTrait("avenger")?.effects).toEqual([
      {
        kind: "partner-ko-stages",
        stages: [
          { stat: "bite", delta: 1 },
          { stat: "spark", delta: 1 },
          { stat: "wits", delta: 1 },
        ],
      },
    ]);
    expect(getTrait("benefactor")?.effects).toEqual([{ kind: "partner-hit-heal", pct: 6 }]);
    expect(getTrait("resilient")?.effects).toEqual([
      { kind: "status-duration", statusKind: "negative", delta: -1, min: 1 },
    ]);
    expect(getTrait("receptive")?.effects).toEqual([
      { kind: "status-duration", statusKind: "positive", delta: 1 },
    ]);
    expect(getTrait("adaptive")?.effects).toEqual([{ kind: "adaptive-type" }]);
    expect(getTrait("scavenger")?.effects).toEqual([{ kind: "foe-ko-heal", divisor: 8 }]);
    expect(getTrait("second-skin")?.effects).toEqual([{ kind: "ignore-first-negative" }]);
    expect(getTrait("conserver")?.effects).toEqual([{ kind: "cost-zero-max", max: 6 }]);
    expect(getTrait("sturdy-frame")?.effects).toEqual([{ kind: "survive-ko", fromFullHp: true }]);
    expect(getTrait("tactician")?.effects).toEqual([{ kind: "order-slots", bonus: 1 }]);
    expect(getTrait("hoarder")?.effects).toEqual([
      { kind: "item-boost", pct: 50 },
      { kind: "status-immunity", statuses: ["tarnished"] },
    ]);
    expect(getTrait("glowing-core")?.effects).toEqual([
      { kind: "start-status", status: "evading", turns: 1 },
    ]);
    for (const type of [
      "mire",
      "storm",
      "gilt",
      "ember",
      "crystal",
      "circuit",
      "tide",
      "mind",
      "verdant",
      "feral",
      "gale",
      "frost",
    ] as const) {
      expect(getTrait(`${type}-adept`)?.effects).toEqual([{ kind: "type-boost", type, pct: 15 }]);
    }
    expect(getQuirk("nocturnal")?.effects).toEqual([
      { kind: "phase-stage", phase: "night", stat: "wits", delta: 1 },
    ]);
    expect(getQuirk("diurnal")?.effects).toEqual([
      { kind: "phase-stage", phase: "day", stat: "wits", delta: 1 },
    ]);
    expect(getQuirk("stormborn")?.effects).toEqual([
      { kind: "type-boost", type: "storm", pct: 5 },
      { kind: "weather-stage", weather: "thunderhead", stat: "wits", delta: 1 },
    ]);
    expect(getQuirk("stubborn")?.effects).toEqual([{ kind: "ignore-first-stage-drop" }]);
    expect(getQuirk("gentle")?.effects).toEqual([{ kind: "healing-done", pct: 10 }]);
    expect(getQuirk("hardy-gut")?.effects).toEqual([
      { kind: "status-tick-mod", status: "poisoned", pct: -50 },
    ]);
    expect(getQuirk("keen-eye")?.effects).toEqual([{ kind: "crit-chance", oneIn: 12 }]);
    expect(getQuirk("light-sleeper")?.effects).toEqual([
      { kind: "status-duration", status: "asleep", set: 1 },
    ]);
    expect(getQuirk("thrifty")?.effects).toEqual([{ kind: "first-technique-free" }]);
    expect(getQuirk("cleansed")?.effects).toEqual([
      { kind: "status-immunity", statuses: ["blighted"] },
    ]);
    expect(getItem("mire-totem")?.effects).toEqual([{ kind: "type-boost", type: "mire", pct: 15 }]);
    expect(getItem("stamina-gourd")?.effects).toEqual([{ kind: "max-stamina", pct: 20 }]);
    expect(getItem("swift-feather")?.effects).toEqual([
      { kind: "stat-mod", stat: "wits", pct: 10 },
    ]);
    expect(getItem("iron-bark")?.effects).toEqual([
      { kind: "damage-taken", class: "physical", pct: -15 },
    ]);
    expect(getItem("silk-veil")?.effects).toEqual([
      { kind: "damage-taken", class: "special", pct: -15 },
    ]);
    expect(getItem("cleansing-charm")?.effects).toEqual([{ kind: "cleanse-first-negative" }]);
    expect(getItem("last-leaf")?.effects).toEqual([{ kind: "survive-ko", fromFullHp: true }]);
    expect(getItem("shell-bell")?.effects).toEqual([{ kind: "heal-from-damage", divisor: 8 }]);
    expect(getItem("storm-stone")?.effects).toEqual([
      { kind: "weather-turns", weather: "thunderhead", turns: 8 },
    ]);
    expect(getItem("heat-stone")?.effects).toEqual([
      { kind: "weather-turns", weather: "swelter", turns: 8 },
    ]);
    expect(getItem("rain-stone")?.effects).toEqual([
      { kind: "weather-turns", weather: "drizzle", turns: 8 },
    ]);
    expect(getItem("snow-stone")?.effects).toEqual([
      { kind: "weather-turns", weather: "snow", turns: 8 },
    ]);
    expect(getItem("mirror-shard")?.effects).toEqual([{ kind: "reflect-first-stage-drop" }]);
    expect(getItem("wardens-banner")?.effects).toEqual([
      {
        kind: "start-stages",
        when: "defending",
        group: "warden",
        stages: [
          { stat: "guard", delta: 1 },
          { stat: "ward", delta: 1 },
        ],
      },
    ]);
    expect(getItem("siege-horn")?.effects).toEqual([
      {
        kind: "start-stages",
        when: "attacking",
        stages: [
          { stat: "bite", delta: 1 },
          { stat: "spark", delta: 1 },
        ],
      },
    ]);
    expect(getItem("berry-pouch")?.effects).toEqual([
      { kind: "berry-pouch", thresholdPct: 50, healPct: 25 },
    ]);
    expect(getItem("training-weights")?.effects).toEqual([
      { kind: "stat-mod", stat: "wits", pct: -10 },
      { kind: "progression", tpPct: 100 },
    ]);
    expect(getItem("lucky-clover")?.effects).toEqual([{ kind: "progression", xpPct: 25 }]);
    expect(getItem("stillstone")?.effects).toEqual([
      { kind: "progression", blocksEvolution: true },
    ]);
    expect(getItem("bond-ribbon")?.effects).toEqual([{ kind: "progression", bondPct: 50 }]);
  });

  it("rejects malformed passive JSON naming the first problem", () => {
    const baseTraits = () =>
      JSON.parse(
        JSON.stringify({
          version: 1,
          traits: TRAITS.map((trait) => ({ ...trait, effects: [...trait.effects] })),
          quirks: QUIRKS.map((quirk) => ({ ...quirk, effects: [...quirk.effects] })),
        }),
      ) as {
        version: number;
        traits: Array<Record<string, unknown>>;
        quirks: Array<Record<string, unknown>>;
      };
    const baseItems = () =>
      JSON.parse(
        JSON.stringify({
          version: 1,
          items: ITEMS.map((item) => ({ ...item, effects: [...item.effects] })),
        }),
      ) as { version: number; items: Array<Record<string, unknown>> };

    expect(() => parseTraits({ version: 1 })).toThrow(/traits must be an array/);
    expect(() => parseTraits({ version: 0, traits: [], quirks: [] })).toThrow(/version/);
    const missingTrait = baseTraits();
    missingTrait.traits = missingTrait.traits.slice(1);
    expect(() => parseTraits(missingTrait)).toThrow(/trait warden is missing/);
    const missingQuirk = baseTraits();
    missingQuirk.quirks = missingQuirk.quirks.slice(1);
    expect(() => parseTraits(missingQuirk)).toThrow(/quirk nocturnal is missing/);
    const dup = baseTraits();
    dup.traits = [...dup.traits, dup.traits[0] as Record<string, unknown>];
    expect(() => parseTraits(dup)).toThrow(/duplicated/);
    const unknownId = baseTraits();
    unknownId.traits[0] = { ...unknownId.traits[0], id: "mystery" };
    expect(() => parseTraits(unknownId)).toThrow(/id is unknown/);
    const badKind = baseTraits();
    badKind.traits[0] = { ...badKind.traits[0], effects: [{ kind: "explode" }] };
    expect(() => parseTraits(badKind)).toThrow(/kind is unknown/);
    const badAura = baseTraits();
    badAura.traits[0] = {
      ...badAura.traits[0],
      effects: [{ kind: "aura", name: "pack", scope: "partner", pct: 10 }],
    };
    expect(() => parseTraits(badAura)).toThrow(/needs a type or a stat/);
    const badDuration = baseTraits();
    badDuration.quirks[0] = {
      ...badDuration.quirks[0],
      effects: [{ kind: "status-duration", statusKind: "negative" }],
    };
    expect(() => parseTraits(badDuration)).toThrow(/exactly one of delta or set/);
    const badSurvive = baseTraits();
    badSurvive.traits[0] = {
      ...badSurvive.traits[0],
      effects: [{ kind: "survive-ko", fromFullHp: false }],
    };
    expect(() => parseTraits(badSurvive)).toThrow(/fromFullHp must be true/);

    expect(() => parseItems({ version: 1 })).toThrow(/items must be an array/);
    expect(() => parseItems({ version: 0, items: [] })).toThrow(/version/);
    const missingItem = baseItems();
    missingItem.items = missingItem.items.slice(1);
    expect(() => parseItems(missingItem)).toThrow(/item mire-totem is missing/);
    const dupItem = baseItems();
    dupItem.items = [...dupItem.items, dupItem.items[0] as Record<string, unknown>];
    expect(() => parseItems(dupItem)).toThrow(/duplicated/);
    const unknownItem = baseItems();
    unknownItem.items[0] = { ...unknownItem.items[0], id: "mystery" };
    expect(() => parseItems(unknownItem)).toThrow(/id is unknown/);
    const badWeather = baseItems();
    badWeather.items[0] = {
      ...badWeather.items[0],
      effects: [{ kind: "weather-turns", weather: "clear", turns: 8 }],
    };
    expect(() => parseItems(badWeather)).toThrow(/not a battle weather id/);
    const badProgression = baseItems();
    badProgression.items[0] = { ...badProgression.items[0], effects: [{ kind: "progression" }] };
    expect(() => parseItems(badProgression)).toThrow(/needs xpPct/);
    expect(new PassivesDataError("x")).toBeInstanceOf(Error);
  });

  it("rejects unknown trait, quirk or item ids in a battle input", () => {
    const attacker = mon({ id: "a", trait: "mystery" });
    const defender = mon({ id: "d" });
    expect(() => simulateBattleV2(battle([attacker], [defender]), contentWith())).toThrow(
      /trait is unknown/,
    );
    expect(() =>
      simulateBattleV2(battle([mon({ id: "a", quirk: "mystery" })], [defender]), contentWith()),
    ).toThrow(/quirk is unknown/);
    expect(() =>
      simulateBattleV2(battle([mon({ id: "a", item: "mystery" })], [defender]), contentWith()),
    ).toThrow(/item is unknown/);
  });

  it("accepts focused passive overrides in a content bundle", () => {
    const customTrait: TraitDefinition = {
      id: "mire-adept",
      name: "Custom",
      group: "named",
      effects: [{ kind: "type-boost", type: "mire", pct: 30 }],
      description: "test",
    };
    const customQuirk: QuirkDefinition = {
      id: "nocturnal",
      name: "Custom",
      effects: [{ kind: "healing-done", pct: 5 }],
      description: "test",
    };
    const customItem: ItemDefinition = {
      id: "swift-feather",
      name: "Custom",
      effects: [{ kind: "stat-mod", stat: "wits", pct: 5 }],
      description: "test",
    };
    const bundle = contentWithTechniques([...TECHNIQUES], undefined, {
      traits: [customTrait],
      quirks: [customQuirk],
      items: [customItem],
    });
    expect(bundle.traits.get("mire-adept")?.effects[0]).toEqual({
      kind: "type-boost",
      type: "mire",
      pct: 30,
    });
    expect(bundle.quirks.get("nocturnal")?.effects[0]).toEqual({ kind: "healing-done", pct: 5 });
    expect(bundle.items.get("swift-feather")?.effects[0]).toEqual({
      kind: "stat-mod",
      stat: "wits",
      pct: 5,
    });
  });
});

describe("battle v2 traits (ADR-0116)", () => {
  it("applies Warden at den defence, Banner does not stack, and Siege Horn/Raider start stages", () => {
    const defender = mon({ id: "d", trait: "warden", item: "wardens-banner" });
    const attacker = mon({
      id: "a",
      trait: "raider",
      item: "siege-horn",
      stats: { ...STATS, bite: 180, spark: 120 },
    });
    const result = run([attacker], [defender]);
    const turn0 = stagesOf(result.events).filter((e) => e[0] === 0);
    // Warden + Banner is one Guard +1 / Ward +1 (strongest wins, trait logged).
    expect(turn0.filter((e) => e[2] === 1)).toEqual([
      [0, "stage", 1, "guard", 1, 1, 500],
      [0, "stage", 1, "ward", 1, 1, 500],
    ]);
    expect(
      result.events.some((e) => e[0] === 0 && e[1] === "trait" && e[2] === 1 && e[3] === "warden"),
    ).toBe(true);
    expect(result.events.some((e) => e[1] === "item" && e[3] === "wardens-banner")).toBe(false);
    // Raider picks the higher offensive stat (Bite) and Siege Horn adds both.
    expect(turn0.filter((e) => e[2] === 0)).toEqual([
      [0, "stage", 0, "bite", 1, 1, 500],
      [0, "stage", 0, "spark", 1, 1, 500],
      [0, "stage", 0, "bite", 1, 2, 500],
    ]);
    expect(
      result.events.some((e) => e[0] === 0 && e[1] === "trait" && e[2] === 0 && e[3] === "raider"),
    ).toBe(true);
    expect(
      result.events.some(
        (e) => e[0] === 0 && e[1] === "item" && e[2] === 0 && e[3] === "siege-horn",
      ),
    ).toBe(true);

    // Banner alone works for a defender without Warden; Warden does nothing when attacking.
    const bannerOnly = run(
      [mon({ id: "a", trait: "warden" })],
      [mon({ id: "d", item: "wardens-banner" })],
    );
    expect(stagesOf(bannerOnly.events).filter((e) => e[0] === 0 && e[2] === 1)).toEqual([
      [0, "stage", 1, "guard", 1, 1, 500],
      [0, "stage", 1, "ward", 1, 1, 500],
    ]);
    expect(bannerOnly.events.some((e) => e[0] === 0 && e[1] === "trait" && e[2] === 0)).toBe(false);
  });

  it("Raider picks Spark when Spark is the higher offensive stat", () => {
    const attacker = mon({
      id: "a",
      trait: "raider",
      stats: { ...STATS, bite: 100, spark: 160 },
    });
    const result = run([attacker], [mon({ id: "d" })]);
    expect(stagesOf(result.events).filter((e) => e[0] === 0)).toEqual([
      [0, "stage", 0, "spark", 1, 1, 500],
    ]);
  });

  it("Pack Leader boosts only the partner's Feral techniques", () => {
    const feralMove = move({
      id: "pack-bite",
      type: "feral",
      class: "physical",
      power: 80,
      stamina: 0,
    });
    const partner = mon({ id: "p", techniques: [feralMove.id], types: ["ember"] });
    const defender = mon({ id: "d", types: ["ember"] });
    const dummyLeader = mon({ id: "l", types: ["mire"] });
    const plain = simulateBattleV2(
      battle([dummyLeader, partner], [defender], { activeA: ["l", "p"] }),
      contentWith(feralMove),
    );
    const plainHit = hitsOf(plain.events).find((e) => e[2] === 1) as HitEvent;
    const plainDamage = plainHit[5];

    const leader = mon({ id: "l", trait: "pack-leader", types: ["mire"] });
    const boosted = simulateBattleV2(
      battle([leader, partner], [defender], { activeA: ["l", "p"] }),
      contentWith(feralMove),
    );
    const partnerHit = hitsOf(boosted.events).find((e) => e[2] === 1) as HitEvent;
    expect(partnerHit[5]).toBeGreaterThan(plainDamage);

    // The Pack Leader's own Feral technique is not boosted by its partner aura.
    const leaderAttacker = mon({
      id: "l",
      trait: "pack-leader",
      techniques: [feralMove.id],
      types: ["ember"],
    });
    const selfBattle = simulateBattleV2(
      battle([leaderAttacker], [mon({ id: "d", types: ["ember"] })]),
      contentWith(feralMove),
    );
    const selfPlain = simulateBattleV2(
      battle(
        [mon({ id: "l", techniques: [feralMove.id], types: ["ember"] })],
        [mon({ id: "d", types: ["ember"] })],
      ),
      contentWith(feralMove),
    );
    expect((hitsOf(selfBattle.events)[0] as HitEvent)[5]).toBe(
      (hitsOf(selfPlain.events)[0] as HitEvent)[5],
    );
  });

  it("Spiked Hide damages physical attackers 1/16 and can knock them out", () => {
    const physical = move({
      id: "jab",
      type: "plain",
      class: "physical",
      power: 40,
      stamina: 0,
    });
    const attacker = mon({ id: "a", techniques: [physical.id], stats: { ...STATS, vigor: 320 } });
    const defender = mon({ id: "d", trait: "spiked-hide", types: ["ember"] });
    const result = simulateBattleV2(battle([attacker], [defender]), contentWith(physical));
    const passive = eventsOf(result.events, "passive-hit");
    expect(passive[0]).toEqual([1, "passive-hit", 0, 1, 20, 300]);
    expect(
      result.events.some((e) => e[1] === "trait" && e[2] === 1 && e[3] === "spiked-hide"),
    ).toBe(true);

    const fragile = mon({
      id: "a",
      techniques: [physical.id],
      stats: { ...STATS, vigor: 1 },
    });
    const ko = simulateBattleV2(
      battle([fragile], [mon({ id: "d", trait: "spiked-hide", types: ["ember"] })]),
      contentWith(physical),
    );
    expect(ko.winner).toBe("defender");
    expect(ko.knockedOut).toContain("a");
  });

  it("Static Coat shocks physical attackers 30% of the time", () => {
    const physical = move({
      id: "jab",
      type: "plain",
      class: "physical",
      power: 600,
      stamina: 0,
      effects: [{ kind: "recoil", divisor: 2 }],
    });
    let shockedSeen = false;
    let resistedSeen = false;
    for (let i = 0; i < 60; i++) {
      const attacker = mon({
        id: "a",
        techniques: [physical.id],
        types: ["mire"],
        stats: { ...STATS, vigor: 10 },
      });
      const defender = mon({
        id: "d",
        trait: "static-coat",
        types: ["ember"],
        stats: { ...STATS, guard: 40, vigor: 500 },
      });
      const result = simulateBattleV2(
        battle([attacker], [defender], { seed: `coat-${i}` }),
        contentWith(physical),
      );
      const shocked = statusesOf(result.events).some((e) => e[2] === 0 && e[3] === "shocked");
      if (shocked) {
        shockedSeen = true;
        expect(
          result.events.some((e) => e[1] === "trait" && e[2] === 1 && e[3] === "static-coat"),
        ).toBe(true);
      } else {
        resistedSeen = true;
      }
      if (shockedSeen && resistedSeen) {
        break;
      }
    }
    expect(shockedSeen).toBe(true);
    expect(resistedSeen).toBe(true);
  });

  it("Thick Shell, Arcane Bark, Antifreeze, Iron Bark and Silk Veil reduce matching damage", () => {
    const physical = move({ id: "p", class: "physical", power: 80, stamina: 0 });
    const special = move({ id: "s", class: "special", power: 80, stamina: 0 });
    const frost = move({ id: "f", type: "frost", class: "special", power: 80, stamina: 0 });
    const basePhysical = damageOf({}, {}, physical);
    const baseSpecial = damageOf({}, {}, special);
    const baseFrost = damageOf({}, {}, frost);

    expect(damageOf({}, { trait: "thick-shell" }, physical)).toBeLessThan(basePhysical);
    expect(damageOf({}, { trait: "thick-shell" }, special)).toBe(baseSpecial);
    expect(damageOf({}, { trait: "arcane-bark" }, special)).toBeLessThan(baseSpecial);
    expect(damageOf({}, { trait: "arcane-bark" }, physical)).toBe(basePhysical);
    expect(damageOf({}, { item: "iron-bark" }, physical)).toBeLessThan(basePhysical);
    expect(damageOf({}, { item: "iron-bark" }, special)).toBe(baseSpecial);
    expect(damageOf({}, { item: "silk-veil" }, special)).toBeLessThan(baseSpecial);
    expect(damageOf({}, { item: "silk-veil" }, physical)).toBe(basePhysical);
    expect(damageOf({}, { trait: "antifreeze" }, frost)).toBeLessThan(baseFrost);
    expect(damageOf({}, { trait: "antifreeze" }, special)).toBe(baseSpecial);
    // Hoarder makes Iron Bark stronger.
    expect(damageOf({}, { trait: "hoarder", item: "iron-bark" }, physical)).toBeLessThan(
      damageOf({}, { item: "iron-bark" }, physical),
    );
  });

  it("Adept traits, type totems and Stormborn boost matching type damage", () => {
    const stormMove = move({ id: "zap", type: "storm", class: "special", power: 80, stamina: 0 });
    const plain = damageOf({}, {}, stormMove);
    expect(damageOf({ trait: "storm-adept" }, {}, stormMove)).toBeGreaterThan(plain);
    expect(damageOf({ trait: "mire-adept" }, {}, stormMove)).toBe(plain);
    expect(damageOf({ item: "storm-totem" }, {}, stormMove)).toBeGreaterThan(plain);
    expect(damageOf({ item: "mire-totem" }, {}, stormMove)).toBe(plain);
    expect(damageOf({ trait: "hoarder", item: "storm-totem" }, {}, stormMove)).toBeGreaterThan(
      damageOf({ item: "storm-totem" }, {}, stormMove),
    );
    expect(damageOf({ quirk: "stormborn" }, {}, stormMove)).toBeGreaterThan(plain);
  });

  it("Gills blocks Soaked and grants Wits +1 in Drizzle; Hot Blooded blocks Chilled and gains Bite on Ember", () => {
    const soak = move({
      id: "soak",
      type: "tide",
      class: "status",
      power: 0,
      stamina: 0,
      effects: [{ kind: "status", status: "soaked" }],
    });
    const gills = mon({ id: "d", trait: "gills", types: ["feral"] });
    const gillsBattle = simulateBattleV2(
      battle([mon({ id: "a", techniques: [soak.id] })], [gills], {
        field: { weather: "drizzle" },
      }),
      contentWith(soak),
    );
    expect(statusesOf(gillsBattle.events).some((e) => e[3] === "soaked")).toBe(false);
    expect(stagesOf(gillsBattle.events).filter((e) => e[0] === 0)).toEqual([
      [0, "stage", 1, "wits", 1, 1, 500],
    ]);
    expect(gillsBattle.events.some((e) => e[0] === 0 && e[1] === "trait" && e[3] === "gills")).toBe(
      true,
    );

    const emberChill = move({
      id: "ember-chill",
      type: "ember",
      class: "special",
      power: 30,
      stamina: 0,
      effects: [{ kind: "status", status: "chilled" }],
    });
    const hot = simulateBattleV2(
      battle(
        [mon({ id: "a", techniques: [emberChill.id] })],
        [mon({ id: "d", trait: "hot-blooded", types: ["feral"] })],
      ),
      contentWith(emberChill),
    );
    expect(statusesOf(hot.events).some((e) => e[3] === "chilled")).toBe(false);
    expect(stagesOf(hot.events).some((e) => e[2] === 1 && e[3] === "bite" && e[4] === 1)).toBe(
      true,
    );
    expect(hot.events.some((e) => e[1] === "trait" && e[3] === "hot-blooded")).toBe(true);

    // Antifreeze also blocks Chilled/Frozen.
    const cold = simulateBattleV2(
      battle(
        [mon({ id: "a", techniques: [emberChill.id] })],
        [mon({ id: "d", trait: "antifreeze", types: ["feral"] })],
      ),
      contentWith(emberChill),
    );
    expect(statusesOf(cold.events).some((e) => e[3] === "chilled")).toBe(false);
  });

  it("Lightweight Quick acts at rank 1: before other Quick, below real Swift", () => {
    const quick = move({ id: "quick", priority: "quick", power: 20, stamina: 0 });
    const swift = move({ id: "swift", priority: "swift", power: 20, stamina: 0 });
    const normal = move({ id: "normal", priority: "normal", power: 20, stamina: 0 });
    const light = mon({
      id: "a",
      trait: "lightweight",
      techniques: [quick.id],
      stats: { ...STATS, wits: 30 },
    });
    const fast = mon({
      id: "d",
      techniques: [quick.id],
      stats: { ...STATS, wits: 120 },
    });
    const result = simulateBattleV2(battle([light], [fast]), contentWith(quick, normal));
    const firstTech = eventsOf(result.events, "tech").find((e) => e[0] === 1);
    expect(firstTech?.[2]).toBe(0);

    // A real Swift still beats Lightweight Quick.
    const swiftFoe = mon({
      id: "d",
      techniques: [swift.id],
      stats: { ...STATS, wits: 10 },
    });
    const vsSwift = simulateBattleV2(battle([light], [swiftFoe]), contentWith(quick, swift));
    expect(eventsOf(vsSwift.events, "tech").find((e) => e[0] === 1)?.[2]).toBe(1);
  });

  it("Opportunist deals 25% more to a target with a negative status", () => {
    const jab = move({
      id: "toxic-jab",
      class: "physical",
      power: 40,
      stamina: 0,
      effects: [{ kind: "status", status: "poisoned" }],
    });
    const target = mon({ id: "d", types: ["feral"], stats: { ...STATS, vigor: 1000 } });
    const plain = simulateBattleV2(
      battle([mon({ id: "a", techniques: [jab.id] })], [target], { seed: "op-seed" }),
      contentWith(jab),
    );
    const opp = simulateBattleV2(
      battle([mon({ id: "a", trait: "opportunist", techniques: [jab.id] })], [target], {
        seed: "op-seed",
      }),
      contentWith(jab),
    );
    const plainHits = hitsOf(plain.events);
    const oppHits = hitsOf(opp.events);
    expect(plainHits[0]?.[5]).toBe(oppHits[0]?.[5]);
    const plainTurn2 = plainHits.find((h) => h[0] === 2) as HitEvent;
    const oppTurn2 = oppHits.find((h) => h[0] === 2) as HitEvent;
    expect(oppTurn2[5]).toBeGreaterThan(plainTurn2[5]);
    expect(oppTurn2[5]).toBeGreaterThanOrEqual(Math.floor(plainTurn2[5] * 1.25) - 2);
    expect(oppTurn2[5]).toBeLessThanOrEqual(Math.floor(plainTurn2[5] * 1.25) + 2);
  });

  it("Adaptive takes the incoming type before the first new-type hit, once per battle", () => {
    const stormMove = move({
      id: "storm-bolt",
      type: "storm",
      class: "special",
      power: 60,
      stamina: 0,
    });
    const target = mon({ id: "d", types: ["mire"], stats: { ...STATS, vigor: 1000 } });
    const plain = simulateBattleV2(
      battle([mon({ id: "a", techniques: [stormMove.id] })], [target], { seed: "adapt-seed" }),
      contentWith(stormMove),
    );
    const adapted = simulateBattleV2(
      battle(
        [mon({ id: "a", techniques: [stormMove.id] })],
        [mon({ id: "d", trait: "adaptive", types: ["mire"], stats: { ...STATS, vigor: 1000 } })],
        { seed: "adapt-seed" },
      ),
      contentWith(stormMove),
    );
    const plainHits = hitsOf(plain.events);
    const adaptedHits = hitsOf(adapted.events);
    expect(adaptedHits[0]?.[5]).toBeLessThan(plainHits[0]?.[5] as number);
    expect(adapted.events.filter((e) => e[1] === "trait" && e[3] === "adaptive")).toHaveLength(1);
    expect(adaptedHits[1]?.[5]).toBeLessThan(plainHits[1]?.[5] as number);
  });

  it("Scavenger heals 1/8 when a foe is knocked out", () => {
    const jab = move({ id: "jab", class: "physical", power: 80, stamina: 0 });
    const smash = move({ id: "smash", class: "special", power: 100, stamina: 0 });
    const fragile = mon({
      id: "a",
      techniques: [jab.id],
      types: ["ember"],
      stats: { ...STATS, vigor: 10, wits: 200 },
    });
    const scavenger = mon({
      id: "d",
      trait: "scavenger",
      types: ["ember"],
      techniques: [smash.id],
      stats: { ...STATS, vigor: 500, wits: 60 },
    });
    const result = simulateBattleV2(battle([fragile], [scavenger]), contentWith(jab, smash));
    expect(result.knockedOut).toContain("a");
    const hit = hitsOf(result.events).find((e) => e[2] === 0) as HitEvent;
    expect(eventsOf(result.events, "heal")).toEqual([[1, "heal", 1, 62, hit[6] + 62]]);
    expect(result.events.some((e) => e[1] === "trait" && e[2] === 1 && e[3] === "scavenger")).toBe(
      true,
    );
  });

  it("Avenger gains Bite, Spark and Wits when its partner is knocked out", () => {
    const spread = move({
      id: "quake",
      class: "special",
      power: 80,
      stamina: 0,
      target: "2F",
    });
    const avenger = mon({
      id: "v",
      trait: "avenger",
      stats: { ...STATS, vigor: 1000, wits: 10 },
    });
    const partner = mon({
      id: "p",
      stats: { ...STATS, vigor: 10, wits: 5 },
    });
    const killer = mon({
      id: "k",
      techniques: [spread.id],
      types: ["ember"],
      stats: { ...STATS, spark: 500, wits: 300 },
    });
    const result = simulateBattleV2(
      battle([avenger, partner], [killer], { activeA: ["v", "p"] }),
      contentWith(spread),
    );
    expect(result.knockedOut).toContain("p");
    const avengerStages = stagesOf(result.events).filter((e) => e[2] === 0);
    expect(avengerStages.map((e) => [e[0], e[2], e[3], e[4], e[5]])).toEqual([
      [1, 0, "bite", 1, 1],
      [1, 0, "spark", 1, 1],
      [1, 0, "wits", 1, 1],
    ]);
    expect(result.events.some((e) => e[1] === "trait" && e[3] === "avenger")).toBe(true);
  });

  it("Benefactor heals a hit partner for 6% of max HP", () => {
    const hit = move({ id: "tap", class: "special", power: 30, stamina: 0 });
    const benefactor = mon({
      id: "b",
      trait: "benefactor",
      types: ["ember"],
      stats: { ...STATS, vigor: 500, wits: 5 },
    });
    const partner = mon({
      id: "p",
      types: ["ember"],
      stats: { ...STATS, vigor: 300, wits: 5 },
    });
    const attacker = mon({
      id: "a",
      techniques: [hit.id],
      types: ["ember"],
      stats: { ...STATS, spark: 120, wits: 200 },
    });
    const result = simulateBattleV2(
      battle([attacker], [benefactor, partner], { activeD: ["b", "p"] }),
      contentWith(hit),
    );
    const partnerHit = hitsOf(result.events).find((h) => h[3] === 2) as HitEvent;
    expect(partnerHit).toBeDefined();
    const heal = eventsOf(result.events, "heal").find((e) => e[2] === 2);
    expect(heal).toEqual([1, "heal", 2, 18, partnerHit[6] + 18]);
    expect(result.events.some((e) => e[1] === "trait" && e[2] === 1 && e[3] === "benefactor")).toBe(
      true,
    );
  });

  it("Second Skin ignores the first negative status, then Cleansing Charm cures the next", () => {
    const rattle = move({
      id: "rattle",
      class: "status",
      power: 0,
      stamina: 0,
      effects: [{ kind: "status", status: "rattled" }],
    });
    const target = mon({
      id: "d",
      trait: "second-skin",
      item: "cleansing-charm",
      types: ["mire"],
      stats: { ...STATS, vigor: 1000 },
    });
    const result = simulateBattleV2(
      battle([mon({ id: "a", techniques: [rattle.id] })], [target], { seed: "skin-seed" }),
      contentWith(rattle),
    );
    const statusEvents = statusesOf(result.events).filter((e) => e[3] === "rattled" && e[0] <= 3);
    expect(statusEvents).toEqual([[3, "status", 1, "rattled", 2, 1000]]);
    const traitEvents = result.events.filter((e) => e[1] === "trait" && e[3] === "second-skin");
    expect(traitEvents).toHaveLength(1);
    const itemEvents = result.events.filter((e) => e[1] === "item" && e[3] === "cleansing-charm");
    expect(itemEvents).toHaveLength(1);
    expect(traitEvents[0]?.[0]).toBeLessThan(itemEvents[0]?.[0] as number);
  });

  it("Resilient, Receptive and Light Sleeper adjust status durations", () => {
    const poison = move({
      id: "poison",
      class: "status",
      power: 0,
      stamina: 0,
      effects: [{ kind: "status", status: "poisoned" }],
    });
    const plain = simulateBattleV2(
      battle([mon({ id: "a", techniques: [poison.id] })], [mon({ id: "d", types: ["feral"] })]),
      contentWith(poison),
    );
    expect(statusesOf(plain.events)[0]).toEqual([1, "status", 1, "poisoned", 3, 500]);
    const resilient = simulateBattleV2(
      battle(
        [mon({ id: "a", techniques: [poison.id] })],
        [mon({ id: "d", trait: "resilient", types: ["feral"] })],
      ),
      contentWith(poison),
    );
    expect(statusesOf(resilient.events)[0]).toEqual([1, "status", 1, "poisoned", 2, 500]);

    const ward = move({
      id: "ward",
      class: "status",
      power: 0,
      stamina: 0,
      target: "SELF",
      effects: [{ kind: "status", status: "warded" }],
    });
    const plainWard = simulateBattleV2(
      battle([mon({ id: "a", techniques: [ward.id] })], [mon({ id: "d" })]),
      contentWith(ward),
    );
    expect(statusesOf(plainWard.events)[0]).toEqual([1, "status", 0, "warded", 3, 500]);
    const receptive = simulateBattleV2(
      battle([mon({ id: "a", trait: "receptive", techniques: [ward.id] })], [mon({ id: "d" })]),
      contentWith(ward),
    );
    expect(statusesOf(receptive.events)[0]).toEqual([1, "status", 0, "warded", 4, 500]);

    const sleep = move({
      id: "lull",
      class: "status",
      power: 0,
      stamina: 0,
      effects: [{ kind: "status", status: "asleep" }],
    });
    const sleeper = simulateBattleV2(
      battle(
        [mon({ id: "a", techniques: [sleep.id] })],
        [mon({ id: "d", quirk: "light-sleeper", types: ["feral"] })],
        { field: { weather: "haze" } },
      ),
      contentWith(sleep),
    );
    expect(statusesOf(sleeper.events)[0]).toEqual([1, "status", 1, "asleep", 1, 500]);
  });

  it("Conserver zeroes techniques costing 6 or less and Thrifty zeroes the first technique", () => {
    const cheap = move({ id: "cheap", power: 100, stamina: 6 });
    const pricey = move({ id: "pricey", power: 100, stamina: 7 });
    const conserver = simulateBattleV2(
      battle(
        [mon({ id: "a", trait: "conserver", techniques: [cheap.id] })],
        [mon({ id: "d", stats: { ...STATS, vigor: 1000 } })],
      ),
      contentWith(cheap),
    );
    expect(eventsOf(conserver.events, "sta").filter((e) => e[0] === 1)).toEqual([]);
    const plain = simulateBattleV2(
      battle(
        [mon({ id: "a", techniques: [cheap.id] })],
        [mon({ id: "d", stats: { ...STATS, vigor: 1000 } })],
      ),
      contentWith(cheap),
    );
    expect(eventsOf(plain.events, "sta").find((e) => e[0] === 1)?.[3]).toBe(94);

    const priceyConserver = simulateBattleV2(
      battle(
        [mon({ id: "a", trait: "conserver", techniques: [pricey.id] })],
        [mon({ id: "d", stats: { ...STATS, vigor: 1000 } })],
      ),
      contentWith(pricey),
    );
    expect(eventsOf(priceyConserver.events, "sta").find((e) => e[0] === 1)?.[3]).toBe(93);

    const thrifty = simulateBattleV2(
      battle(
        [mon({ id: "a", quirk: "thrifty", techniques: [cheap.id] })],
        [mon({ id: "d", stats: { ...STATS, vigor: 1000 } })],
      ),
      contentWith(cheap),
    );
    expect(eventsOf(thrifty.events, "sta").filter((e) => e[0] === 1)).toEqual([]);
    expect(eventsOf(thrifty.events, "sta").find((e) => e[0] === 2)?.[3]).toBe(94);
    expect(thrifty.events.some((e) => e[1] === "quirk" && e[3] === "thrifty")).toBe(true);
  });

  it("Sturdy Frame and Last Leaf survive a full-HP KO hit at 1 HP once", () => {
    const big = move({ id: "big", class: "physical", power: 300, stamina: 0 });
    const attacker = mon({
      id: "a",
      techniques: [big.id],
      types: ["ember"],
      stats: { ...STATS, bite: 150 },
    });
    const sturdy = simulateBattleV2(
      battle(
        [attacker],
        [mon({ id: "d", trait: "sturdy-frame", stats: { ...STATS, guard: 20, vigor: 500 } })],
      ),
      contentWith(big),
    );
    const sturdyHits = hitsOf(sturdy.events);
    expect(sturdyHits[0]?.[6]).toBe(1);
    expect(sturdyHits[0]?.[5]).toBe(499);
    expect(sturdy.events.some((e) => e[1] === "trait" && e[3] === "sturdy-frame")).toBe(true);
    expect(sturdy.knockedOut).toContain("d");

    const leaf = simulateBattleV2(
      battle(
        [attacker],
        [mon({ id: "d", item: "last-leaf", stats: { ...STATS, guard: 20, vigor: 500 } })],
      ),
      contentWith(big),
    );
    expect(hitsOf(leaf.events)[0]?.[6]).toBe(1);
    expect(leaf.events.some((e) => e[1] === "item" && e[3] === "last-leaf")).toBe(true);
    expect(leaf.knockedOut).toContain("d");
  });

  it("Mirror Shard reflects the first stat drop; Stubborn ignores it", () => {
    const leer = move({
      id: "leer",
      class: "status",
      power: 0,
      stamina: 0,
      effects: [{ kind: "stage", stat: "bite", delta: -1 }],
    });
    const mirrored = simulateBattleV2(
      battle(
        [mon({ id: "a", techniques: [leer.id] })],
        [mon({ id: "d", item: "mirror-shard", types: ["feral"] })],
        { seed: "mirror-seed" },
      ),
      contentWith(leer),
    );
    const mirroredStages = stagesOf(mirrored.events);
    expect(mirroredStages[0]).toEqual([1, "stage", 0, "bite", -1, -1, 500]);
    expect(mirroredStages.some((e) => e[2] === 1 && e[0] === 1)).toBe(false);
    expect(mirrored.events.some((e) => e[1] === "item" && e[3] === "mirror-shard")).toBe(true);
    expect(mirroredStages.some((e) => e[2] === 1 && e[0] === 2)).toBe(true);

    const stubborn = simulateBattleV2(
      battle(
        [mon({ id: "a", techniques: [leer.id] })],
        [mon({ id: "d", quirk: "stubborn", types: ["feral"] })],
        { seed: "mirror-seed" },
      ),
      contentWith(leer),
    );
    const stubbornStages = stagesOf(stubborn.events);
    expect(stubbornStages.some((e) => e[2] === 1 && e[0] === 1)).toBe(false);
    expect(stubborn.events.some((e) => e[1] === "quirk" && e[3] === "stubborn")).toBe(true);
    expect(stubbornStages.some((e) => e[2] === 1 && e[0] === 2)).toBe(true);
  });

  it("Glowing Core starts with one turn of Evading", () => {
    const hit = move({ id: "hit", power: 20, stamina: 0 });
    const result = simulateBattleV2(
      battle(
        [mon({ id: "a", techniques: [hit.id] })],
        [mon({ id: "d", trait: "glowing-core", types: ["feral"] })],
      ),
      contentWith(hit),
    );
    expect(
      statusesOf(result.events).some((e) => e[0] === 0 && e[3] === "evading" && e[4] === 1),
    ).toBe(true);
    expect(eventsOf(result.events, "block").some((e) => e[5] === "evading")).toBe(true);
    expect(
      result.events.some((e) => e[0] === 0 && e[1] === "trait" && e[3] === "glowing-core"),
    ).toBe(true);
  });

  it("Nocturnal and Diurnal add Wits in their phase; Stormborn adds Wits in Thunderhead", () => {
    const night = run(
      [mon({ id: "a", quirk: "nocturnal" })],
      [mon({ id: "d", quirk: "diurnal" })],
      {
        field: { phase: "night" },
      },
    );
    expect(stagesOf(night.events).filter((e) => e[0] === 0)).toEqual([
      [0, "stage", 0, "wits", 1, 1, 500],
    ]);
    const day = run([mon({ id: "a", quirk: "nocturnal" })], [mon({ id: "d", quirk: "diurnal" })], {
      field: { phase: "day" },
    });
    expect(stagesOf(day.events).filter((e) => e[0] === 0)).toEqual([
      [0, "stage", 1, "wits", 1, 1, 500],
    ]);
    const storm = run([mon({ id: "a", quirk: "stormborn" })], [mon({ id: "d" })], {
      field: { weather: "thunderhead" },
    });
    expect(stagesOf(storm.events).filter((e) => e[0] === 0)).toEqual([
      [0, "stage", 0, "wits", 1, 1, 500],
    ]);
  });

  it("Gentle boosts healing done by 10%", () => {
    const heal = move({
      id: "mend",
      class: "status",
      power: 0,
      stamina: 0,
      target: "ALLY",
      effects: [{ kind: "heal", pct: 10, target: "target" }],
    });
    const tap = move({ id: "tap", class: "special", power: 50, stamina: 0 });
    const healer = mon({
      id: "h",
      quirk: "gentle",
      types: ["ember"],
      techniques: [heal.id],
      stats: { ...STATS, wits: 5 },
    });
    const partner = mon({
      id: "p",
      types: ["ember"],
      stats: { ...STATS, vigor: 300, wits: 5 },
    });
    const attacker = mon({
      id: "a",
      techniques: [tap.id],
      types: ["ember"],
      stats: { ...STATS, spark: 120, wits: 300 },
    });
    const result = simulateBattleV2(
      battle([attacker], [healer, partner], { activeD: ["h", "p"] }),
      contentWith(heal, tap),
    );
    const healEvent = eventsOf(result.events, "heal").find((e) => e[2] === 2);
    expect(healEvent?.[3]).toBe(33);
  });

  it("Hardy Gut halves Poisoned tick damage", () => {
    const poison = move({
      id: "poison",
      class: "status",
      power: 0,
      stamina: 0,
      effects: [{ kind: "status", status: "poisoned" }],
    });
    const plain = simulateBattleV2(
      battle(
        [mon({ id: "a", techniques: [poison.id] })],
        [mon({ id: "d", types: ["feral"], stats: { ...STATS, vigor: 500 } })],
      ),
      contentWith(poison),
    );
    const hardy = simulateBattleV2(
      battle(
        [mon({ id: "a", techniques: [poison.id] })],
        [mon({ id: "d", quirk: "hardy-gut", types: ["feral"], stats: { ...STATS, vigor: 500 } })],
      ),
      contentWith(poison),
    );
    expect(eventsOf(plain.events, "tick").find((e) => e[3] === "poisoned")?.[4]).toBe(-50);
    expect(eventsOf(hardy.events, "tick").find((e) => e[3] === "poisoned")?.[4]).toBe(-25);
  });

  it("Keen Eye uses a 1/12 crit chance", () => {
    const hit = move({ id: "hit", power: 20, stamina: 0 });
    let found = false;
    for (let i = 0; i < 500 && !found; i++) {
      const seed = `keen-${i}`;
      const plain = simulateBattleV2(
        battle(
          [mon({ id: "a", techniques: [hit.id] })],
          [mon({ id: "d", stats: { ...STATS, vigor: 2000 } })],
          {
            seed,
          },
        ),
        contentWith(hit),
      );
      const keen = simulateBattleV2(
        battle(
          [mon({ id: "a", quirk: "keen-eye", techniques: [hit.id] })],
          [mon({ id: "d", stats: { ...STATS, vigor: 2000 } })],
          { seed },
        ),
        contentWith(hit),
      );
      const plainHit = hitsOf(plain.events)[0] as HitEvent;
      const keenHit = hitsOf(keen.events)[0] as HitEvent;
      if (plainHit[7] & 2) {
        continue;
      }
      if (keenHit[7] & 2) {
        found = true;
      }
    }
    expect(found).toBe(true);
  });
});

describe("battle v2 held items (ADR-0116)", () => {
  it("Stamina Gourd raises max stamina by 20%, and Hoarder makes it 30%", () => {
    const input = battle(
      [mon({ id: "a", item: "stamina-gourd" })],
      [mon({ id: "d", item: "stamina-gourd", trait: "hoarder" })],
    );
    const result = simulateBattleV2(input, contentWith());
    const log = toBattleLogV2(input, result);
    expect(log.combatants[0]?.maxStamina).toBe(120);
    expect(log.combatants[1]?.maxStamina).toBe(130);
    expect(log.combatants[0]?.item).toBe("stamina-gourd");
    expect(
      result.events.some((e) => e[0] === 0 && e[1] === "item" && e[3] === "stamina-gourd"),
    ).toBe(true);
  });

  it("Swift Feather raises Wits and Training Weights lowers it for turn order", () => {
    const hit = move({ id: "hit", power: 10, stamina: 0 });
    const feather = simulateBattleV2(
      battle(
        [
          mon({
            id: "a",
            item: "swift-feather",
            techniques: [hit.id],
            stats: { ...STATS, wits: 60 },
          }),
        ],
        [mon({ id: "d", types: ["ember"], techniques: [hit.id], stats: { ...STATS, wits: 62 } })],
      ),
      contentWith(hit),
    );
    expect(eventsOf(feather.events, "tech").find((e) => e[0] === 1)?.[2]).toBe(0);

    const weights = simulateBattleV2(
      battle(
        [
          mon({
            id: "a",
            item: "training-weights",
            techniques: [hit.id],
            stats: { ...STATS, wits: 60 },
          }),
        ],
        [mon({ id: "d", types: ["ember"], techniques: [hit.id], stats: { ...STATS, wits: 55 } })],
      ),
      contentWith(hit),
    );
    expect(eventsOf(weights.events, "tech").find((e) => e[0] === 1)?.[2]).toBe(1);
    expect(getItem("training-weights")?.effects).toContainEqual({
      kind: "progression",
      tpPct: 100,
    });
  });

  it("Weather Stones extend only the holder's matching weather to 8 turns (12 with Hoarder)", () => {
    const call = move({
      id: "storm-call",
      class: "status",
      power: 0,
      stamina: 0,
      target: "FLD",
      effects: [{ kind: "weather", set: "thunderhead", turns: 5 }],
    });
    const stone = simulateBattleV2(
      battle([mon({ id: "a", item: "storm-stone", techniques: [call.id] })], [mon({ id: "d" })]),
      contentWith(call),
    );
    expect(eventsOf(stone.events, "weather").find((e) => e[0] === 1)?.[3]).toBe(8);
    const hoarder = simulateBattleV2(
      battle(
        [mon({ id: "a", trait: "hoarder", item: "storm-stone", techniques: [call.id] })],
        [mon({ id: "d" })],
      ),
      contentWith(call),
    );
    expect(eventsOf(hoarder.events, "weather").find((e) => e[0] === 1)?.[3]).toBe(12);
    const wrong = simulateBattleV2(
      battle([mon({ id: "a", item: "rain-stone", techniques: [call.id] })], [mon({ id: "d" })]),
      contentWith(call),
    );
    expect(eventsOf(wrong.events, "weather").find((e) => e[0] === 1)?.[3]).toBe(5);
  });

  it("Shell Bell heals 1/8 of damage dealt, 3/16 with Hoarder", () => {
    const hit = move({ id: "hit", class: "physical", power: 60, stamina: 0 });
    const make = (trait?: string) =>
      simulateBattleV2(
        battle(
          [
            mon({
              id: "a",
              item: "shell-bell",
              ...(trait ? { trait } : {}),
              techniques: [hit.id],
              stats: { ...STATS, wits: 10 },
            }),
          ],
          [
            mon({
              id: "d",
              types: ["ember"],
              techniques: [hit.id],
              stats: { ...STATS, wits: 200 },
            }),
          ],
          { seed: "bell-seed" },
        ),
        contentWith(hit),
      );
    const plain = make();
    const attackerHit = hitsOf(plain.events).find((h) => h[2] === 0) as HitEvent;
    const heal = eventsOf(plain.events, "heal").find((e) => e[2] === 0);
    expect(heal?.[3]).toBe(Math.max(1, Math.floor((attackerHit[5] * 1250) / 10000)));
    const hoarder = make("hoarder");
    const hoarderHit = hitsOf(hoarder.events).find((h) => h[2] === 0) as HitEvent;
    const hoarderHeal = eventsOf(hoarder.events, "heal").find((e) => e[2] === 0);
    expect(hoarderHeal?.[3]).toBe(Math.max(1, Math.floor((hoarderHit[5] * 1875) / 10000)));
  });

  it("Berry Pouch heals 25% below half HP once", () => {
    const hit = move({ id: "smash", class: "physical", power: 280, stamina: 0 });
    const result = simulateBattleV2(
      battle(
        [mon({ id: "a", techniques: [hit.id], types: ["ember"], stats: { ...STATS, bite: 150 } })],
        [
          mon({
            id: "d",
            item: "berry-pouch",
            types: ["ember"],
            stats: { ...STATS, guard: 40, vigor: 500 },
          }),
        ],
      ),
      contentWith(hit),
    );
    const berryHeals = eventsOf(result.events, "heal").filter((e) => e[2] === 1);
    expect(berryHeals).toHaveLength(1);
    expect(berryHeals[0]?.[3]).toBe(125);
    expect(result.events.some((e) => e[1] === "item" && e[3] === "berry-pouch")).toBe(true);
  });

  it("Tarnished disables held items, while Hoarder cannot be Tarnished", () => {
    const corrupt = move({
      id: "corrupt",
      type: "storm",
      class: "physical",
      power: 350,
      stamina: 0,
      effects: [{ kind: "status", status: "tarnished", target: "self" }],
    });
    const controlMove = move({
      id: "corrupt-control",
      type: "storm",
      class: "physical",
      power: 350,
      stamina: 0,
    });
    const target = mon({ id: "d", types: ["ember"], stats: { ...STATS, vigor: 2000 } });
    const battleFor = (trait: string | undefined, moveId: string) =>
      simulateBattleV2(
        battle(
          [
            mon({
              id: "a",
              item: "storm-totem",
              ...(trait ? { trait } : {}),
              techniques: [moveId],
            }),
          ],
          [target],
          { seed: "tarnish-seed" },
        ),
        contentWith(corrupt, controlMove),
      );
    const control = hitsOf(battleFor(undefined, controlMove.id).events);
    const plain = battleFor(undefined, corrupt.id);
    const plainHits = hitsOf(plain.events);
    expect(statusesOf(plain.events).some((e) => e[3] === "tarnished")).toBe(true);
    expect(plainHits[0]?.[5]).toBe(control[0]?.[5]);
    expect(plainHits[1]?.[5]).toBeLessThan(control[1]?.[5] as number);

    const hoarderControl = hitsOf(battleFor("hoarder", controlMove.id).events);
    const hoarder = battleFor("hoarder", corrupt.id);
    const hoarderHits = hitsOf(hoarder.events);
    expect(statusesOf(hoarder.events).some((e) => e[3] === "tarnished")).toBe(false);
    expect(hoarderHits[0]?.[5]).toBe(hoarderControl[0]?.[5]);
    expect(hoarderHits[1]?.[5]).toBe(hoarderControl[1]?.[5]);
    expect(hoarderHits[0]?.[5]).toBeGreaterThan(control[0]?.[5] as number);
  });

  it("logs quirks and the effective max stamina in replay metadata", () => {
    const input = battle(
      [mon({ id: "a", trait: "warden", quirk: "keen-eye", item: "stamina-gourd" })],
      [mon({ id: "d" })],
    );
    const result = simulateBattleV2(input, contentWith());
    const log = toBattleLogV2(input, result, contentWith());
    expect(log.combatants[0]).toMatchObject({
      id: "a",
      trait: "warden",
      quirk: "keen-eye",
      item: "stamina-gourd",
      maxStamina: 120,
    });
  });
});
