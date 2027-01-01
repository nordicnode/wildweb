import { describe, expect, it } from "vitest";
import {
  AMBIENT_WEATHER_MAP,
  ambientWeatherFor,
  BATTLE_CONTENT,
  BATTLE_CONTENT_VERSION,
  BATTLE_V2,
  type BattleEventV2,
  type BattleFieldV2,
  type BattleInputV2,
  BIOME_TERRAIN,
  type CombatantV2,
  clampStage,
  contentWithTechniques,
  getStatus,
  getTechnique,
  HIT_FLAGS,
  isStatusId,
  LAUNCH_TECHNIQUE_ORDER,
  LIGHTWEIGHT_QUICK_RANK,
  POWER_CONDITIONS,
  PRIORITY_RANK,
  parseStatuses,
  STAGE_BP,
  STATUS_IDS,
  STATUS_MAP,
  STATUSES,
  StatusDataError,
  simulateBattleV2,
  stageBp,
  TECHNIQUES,
  TERRAIN_EFFECTS,
  TERRAIN_RULES,
  type Technique,
  TYPE_CHART,
  TYPE_IDS,
  terrainDamageBp,
  toBattleLogV2,
  WEATHER_PCT,
  WEATHER_RULES,
  weatherDamageBp,
} from "../src/index";

function at<T>(items: readonly T[], index: number): T {
  const item = items[index];
  if (item === undefined) throw new Error(`expected an item at ${index}`);
  return item;
}

function first<T extends { id?: string }>(items: readonly T[], id: string): T {
  const item = items.find((candidate) => candidate.id === id);
  if (item === undefined) throw new Error(`expected ${id}`);
  return item;
}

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
    seed: options.seed ?? "effects-seed",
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

function hitsOf(events: readonly BattleEventV2[]): HitEvent[] {
  return events.filter((event) => event[1] === "hit") as HitEvent[];
}

function eventsOf(events: readonly BattleEventV2[], kind: string): BattleEventV2[] {
  return events.filter((event) => event[1] === kind);
}

describe("battle v2 status data (ADR-0115)", () => {
  it("bundles all 21 statuses in design order with the documented numbers", () => {
    expect(STATUSES.map((s) => s.id)).toEqual([...STATUS_IDS]);
    expect(STATUSES).toHaveLength(21);
    expect(STATUS_MAP.size).toBe(21);
    expect(getStatus("poisoned")?.tick).toEqual({ kind: "damage", divisor: 10 });
    expect(getStatus("poisoned")?.duration).toBe(3);
    expect(getStatus("poisoned")?.immuneTypes).toEqual(["mire"]);
    expect(getStatus("shocked")?.statMods).toEqual([{ stat: "wits", pct: -25 }]);
    expect(getStatus("shocked")?.flags).toContain("actsLast");
    expect(getStatus("scorched")?.damageTakenMods).toBeUndefined();
    expect(getStatus("scorched")?.statMods).toEqual([{ stat: "bite", pct: -30 }]);
    expect(getStatus("scorched")?.tick).toEqual({ kind: "damage", divisor: 16 });
    expect(getStatus("scorched")?.curedByWeather).toEqual(["drizzle"]);
    expect(getStatus("scorched")?.blockedByWeather).toEqual(["drizzle"]);
    expect(getStatus("scorched")?.extendedByWeather).toEqual(["swelter"]);
    expect(getStatus("fractured")?.damageTakenMods).toEqual([{ class: "physical", pct: 15 }]);
    expect(getStatus("fractured")?.flags).toContain("blockStatRise");
    expect(getStatus("fractured")?.extendedByWeather).toEqual(["shimmer"]);
    expect(getStatus("soaked")?.damageTakenMods).toEqual([{ type: "storm", pct: 30 }]);
    expect(getStatus("soaked")?.cures).toEqual(["scorched"]);
    expect(getStatus("asleep")?.maxDuration).toBe(2);
    expect(getStatus("asleep")?.blockedByStatus).toEqual(["alert"]);
    expect(getStatus("asleep")?.extendedByWeather).toEqual(["haze"]);
    expect(getStatus("snared")?.tickStage).toEqual({ stat: "wits", delta: -1 });
    expect(getStatus("rattled")?.statMods).toEqual([{ stat: "guard", pct: -15 }]);
    expect(getStatus("rattled")?.flags).toContain("forbidPriority");
    expect(getStatus("buffeted")?.tickStage).toEqual({ stat: "wits", delta: -1 });
    expect(getStatus("buffeted")?.flags).toContain("forbidEvading");
    expect(getStatus("chilled")?.immuneTypes).toEqual(["frost"]);
    expect(getStatus("chilled")?.curedByWeather).toEqual(["swelter"]);
    expect(getStatus("frozen")?.maxDuration).toBe(2);
    expect(getStatus("frozen")?.curedByWeather).toEqual(["swelter"]);
    expect(getStatus("winded")?.duration).toBe(1);
    expect(getStatus("winded")?.flags).toEqual(["restOnly"]);
    expect(getStatus("blighted")?.flags).toEqual(["healingHalved", "randomStageDrop"]);
    expect(getStatus("blighted")?.immuneQuirks).toEqual(["cleansed"]);
    expect(getStatus("regenerating")?.tick).toEqual({ kind: "heal", divisor: 10 });
    expect(getStatus("invigorated")?.flags).toEqual(["staminaCostDown"]);
    expect(getStatus("evading")?.blockedByStatus).toEqual(["buffeted"]);
    expect(getStatus("evading")?.extendedByWeather).toEqual(["gusts"]);
    expect(getStatus("warded")?.flags).toEqual(["blockNegativeStatus"]);
    expect(getStatus("focused")?.untilUsed).toBe(true);
    expect(getStatus("focused")?.duration).toBe(0);
    expect(getStatus("alert")?.flags).toEqual(["blockAsleep"]);
  });

  it("matches ADR-0035 signature status immunities on the type chart", () => {
    for (const type of TYPE_IDS) {
      const signature = TYPE_CHART.types[type].signatureStatus;
      expect(getStatus(signature)?.immuneTypes, signature).toContain(type);
    }
    expect(getStatus("frozen")?.immuneTypes).toContain("frost");
    expect(isStatusId("poisoned")).toBe(true);
    expect(isStatusId("nope")).toBe(false);
  });

  it("rejects malformed status JSON naming the first problem", () => {
    const baseJson = () =>
      JSON.parse(
        JSON.stringify({ version: 1, statuses: STATUSES.map((status) => ({ ...status })) }),
      ) as { version: number; statuses: Array<Record<string, unknown>> };
    expect(() => parseStatuses({ version: 1 })).toThrow(/statuses must be an array/);
    expect(() => parseStatuses({ version: 0, statuses: [] })).toThrow(/version/);
    const missing = baseJson();
    missing.statuses = missing.statuses.slice(1);
    expect(() => parseStatuses(missing)).toThrow(/status poisoned is missing/);
    const duplicate = baseJson();
    duplicate.statuses = [...duplicate.statuses, at(duplicate.statuses, 0)];
    expect(() => parseStatuses(duplicate)).toThrow(/duplicated/);
    const unknownFlag = baseJson();
    unknownFlag.statuses[0] = { ...unknownFlag.statuses[0], flags: ["explode"] };
    expect(() => parseStatuses(unknownFlag)).toThrow(/flags\[0\] is unknown/);
    const untilUsed = baseJson();
    first(untilUsed.statuses, "focused").duration = 2;
    expect(() => parseStatuses(untilUsed)).toThrow(/untilUsed and must have duration 0/);
    const badMax = baseJson();
    first(badMax.statuses, "asleep").maxDuration = 4;
    expect(() => parseStatuses(badMax)).toThrow(/maxDuration must not exceed duration/);
    const selfBlocked = baseJson();
    selfBlocked.statuses[0] = { ...selfBlocked.statuses[0], blockedByStatus: ["poisoned"] };
    expect(() => parseStatuses(selfBlocked)).toThrow(/lists itself/);
    const selfCure = baseJson();
    selfCure.statuses[0] = { ...selfCure.statuses[0], cures: ["poisoned"] };
    expect(() => parseStatuses(selfCure)).toThrow(/lists itself/);
    const badWeather = baseJson();
    badWeather.statuses[0] = { ...badWeather.statuses[0], curedByWeather: ["sunny"] };
    expect(() => parseStatuses(badWeather)).toThrow(/not a battle weather id/);
    const badMod = baseJson();
    badMod.statuses[0] = { ...badMod.statuses[0], damageTakenMods: [{ pct: 10 }] };
    expect(() => parseStatuses(badMod)).toThrow(/needs class or type/);
    expect(new StatusDataError("x")).toBeInstanceOf(Error);
  });

  it("bundles all 80 technique effects and the documented field moves", () => {
    expect(TECHNIQUES).toHaveLength(80);
    expect(BATTLE_CONTENT.techniques.size).toBe(80);
    expect(BATTLE_CONTENT.statuses.size).toBe(21);
    expect(TECHNIQUES.map((t) => t.id)).toEqual([...LAUNCH_TECHNIQUE_ORDER]);
    expect(POWER_CONDITIONS).toEqual([
      "target-has-negative-status",
      "user-hit-this-turn",
      "ally-hit-target-this-turn",
    ]);
    const byId = new Map(TECHNIQUES.map((t) => [t.id, t]));
    expect(byId.get("charge-up")?.effects).toEqual([
      { kind: "stage", stat: "spark", delta: 1 },
      { kind: "buff", name: "charged", pct: 50, turns: 2, type: "storm", consumeOnUse: true },
    ]);
    expect(byId.get("chain-lightning")?.effects).toEqual([
      { kind: "status", status: "shocked", ifTargetHasStatus: "soaked" },
    ]);
    expect(byId.get("golden-ram")?.effects).toEqual([{ kind: "recoil", divisor: 8 }]);
    expect(byId.get("haggle")?.effects).toEqual([{ kind: "steal-stage" }]);
    expect(byId.get("overclock")?.effects).toEqual([
      { kind: "stage", stat: "wits", delta: 2 },
      { kind: "stage", stat: "spark", delta: 1 },
      { kind: "status", status: "glitched", turns: 1 },
    ]);
    expect(byId.get("firewall")?.effects).toEqual([{ kind: "veil", name: "firewall", turns: 3 }]);
    expect(byId.get("tailwind")?.effects).toEqual([{ kind: "veil", name: "tailwind", turns: 3 }]);
    expect(byId.get("facet-wall")?.effects).toEqual([
      { kind: "veil", name: "facet-wall", turns: 4 },
    ]);
    expect(byId.get("shardfield")?.effects).toEqual([{ kind: "hazard", name: "shardfield" }]);
    expect(byId.get("lull")?.effects).toEqual([{ kind: "status", status: "asleep", turns: 2 }]);
    expect(byId.get("psyche-crush")?.effects).toEqual([
      { kind: "conditional-power", pct: 30, if: "target-has-negative-status" },
    ]);
    expect(byId.get("avalanche")?.effects).toEqual([
      { kind: "conditional-power", pct: 100, if: "user-hit-this-turn" },
    ]);
    expect(byId.get("thorn-barrage")?.effects).toEqual([{ kind: "multi-hit", hits: 3 }]);
    expect(byId.get("maul")?.effects).toEqual([
      { kind: "stage", stat: "guard", delta: -1, target: "self" },
    ]);
    expect(byId.get("howl")?.effects).toEqual([
      { kind: "stage", stat: "bite", delta: 1, target: "allies" },
    ]);
    expect(byId.get("spore-cloud")?.effects).toEqual([
      { kind: "stage", stat: "bite", delta: -1 },
      { kind: "stage", stat: "spark", delta: -1 },
    ]);
    expect(byId.get("menace")?.effects).toEqual([
      { kind: "stage", stat: "bite", delta: -1 },
      { kind: "status", status: "rattled", chance: 30 },
    ]);
    expect(byId.get("insight")?.effects).toEqual([{ kind: "status", status: "focused" }]);
    expect(byId.get("patch")?.effects).toEqual([
      { kind: "heal", pct: 30 },
      { kind: "cleanse", count: 1 },
    ]);
    expect(byId.get("tidal-mend")?.effects).toEqual([
      { kind: "heal", pct: 35 },
      { kind: "status", status: "regenerating", turns: 2 },
    ]);
    expect(byId.get("second-wind")?.effects).toEqual([{ kind: "restore-stamina", pct: 40 }]);
    expect(byId.get("still-air")?.effects).toEqual([{ kind: "reset-field" }]);
    expect(byId.get("feint-strike")?.effects).toEqual([
      { kind: "break", removes: ["brace", "evading"] },
    ]);
    expect(byId.get("brace")?.effects).toEqual([{ kind: "brace" }]);
    expect(byId.get("cover")?.effects).toEqual([{ kind: "cover" }]);
    expect(byId.get("taunt")?.effects).toEqual([{ kind: "taunt", turns: 2 }]);
    expect(byId.get("purify")?.effects).toEqual([{ kind: "cleanse", all: true }]);
    expect(byId.get("updraft")?.effects).toEqual([{ kind: "status", status: "evading", turns: 1 }]);
    expect(byId.get("leech-mire")?.effects).toEqual([{ kind: "drain", pct: 50 }]);
    expect(byId.get("psyche-crush")?.type).toBe("mind");
    expect(getTechnique("still-air")?.name).toBe("Still Air");
    expect(TECHNIQUES.filter((t) => t.target === "2F")).toHaveLength(12);
    expect(
      TECHNIQUES.filter((t) =>
        t.effects.some((effect) => effect.kind === "weather" || effect.kind === "terrain"),
      ),
    ).toHaveLength(6);
    expect(TECHNIQUES.filter((t) => t.synergy !== null)).toHaveLength(12);
  });
});

describe("battle v2 field rules (ADR-0115)", () => {
  it("maps world weather to battle weather, including Gold Rain -> Shimmer (Gilt)", () => {
    expect(Object.keys(AMBIENT_WEATHER_MAP).length).toBeGreaterThanOrEqual(21);
    expect(ambientWeatherFor("downpour")).toEqual({ id: "drizzle" });
    expect(ambientWeatherFor("swell")).toEqual({ id: "drizzle" });
    expect(ambientWeatherFor("canopy-storm")).toEqual({ id: "thunderhead" });
    expect(ambientWeatherFor("bustle")).toEqual({ id: "swelter" });
    expect(ambientWeatherFor("snow")).toEqual({ id: "snow" });
    expect(ambientWeatherFor("riptide")).toEqual({ id: "gusts" });
    expect(ambientWeatherFor("echo")).toEqual({ id: "haze" });
    expect(ambientWeatherFor("aurora")).toEqual({ id: "shimmer" });
    expect(ambientWeatherFor("gold-rain")).toEqual({ id: "shimmer", boostType: "gilt" });
    expect(ambientWeatherFor("glowfall")).toEqual({ id: "shimmer" });
    expect(ambientWeatherFor("bloom")).toEqual({ id: "clear" });
    expect(ambientWeatherFor("no-such-weather")).toEqual({ id: "clear" });
  });

  it("applies weather damage at +-10% ambient and +-30% technique, with Gold Rain override", () => {
    expect(WEATHER_PCT).toEqual({ ambient: 10, technique: 30 });
    expect(weatherDamageBp("drizzle", undefined, "tide", "ambient")).toBe(11_000);
    expect(weatherDamageBp("drizzle", undefined, "tide", "technique")).toBe(13_000);
    expect(weatherDamageBp("drizzle", undefined, "ember", "ambient")).toBe(9_000);
    expect(weatherDamageBp("drizzle", undefined, "ember", "technique")).toBe(7_000);
    expect(weatherDamageBp("swelter", undefined, "frost", "technique")).toBe(7_000);
    expect(weatherDamageBp("shimmer", undefined, "crystal", "technique")).toBe(13_000);
    expect(weatherDamageBp("shimmer", "gilt", "gilt", "technique")).toBe(13_000);
    expect(weatherDamageBp("shimmer", "gilt", "crystal", "technique")).toBe(10_000);
    expect(weatherDamageBp("clear", undefined, "tide", "technique")).toBe(10_000);
    expect(WEATHER_RULES.drizzle).toEqual({ boostType: "tide", weakType: "ember" });
    expect(WEATHER_RULES.snow).toEqual({ boostType: "frost" });
  });

  it("maps each biome to its homeground terrain and applies homeground vs technique boosts", () => {
    expect(BIOME_TERRAIN).toEqual({
      swamp: "mirefield",
      bazaar: "gilded-floor",
      caverns: "glowcave",
      reef: "tidepool",
      jungle: "overgrowth",
      highlands: "windswept",
    });
    expect(TERRAIN_RULES.glowcave).toEqual({
      boostTypes: ["crystal", "circuit"],
      techniquePct: 20,
      ambientPct: 10,
    });
    expect(terrainDamageBp("mirefield", "mire", true)).toBe(11_000);
    expect(terrainDamageBp("mirefield", "mire", false)).toBe(13_000);
    expect(terrainDamageBp("mirefield", "feral", false)).toBe(10_000);
    expect(terrainDamageBp("glowcave", "circuit", false)).toBe(12_000);
    expect(terrainDamageBp("glowcave", "circuit", true)).toBe(11_000);
    expect(TERRAIN_EFFECTS).toEqual({
      glowcaveAccuracyBp: 11_000,
      overgrowthHealDivisor: 16,
      tidepoolHealDivisor: 16,
      mirefieldEntryStage: { stat: "wits", delta: -1 },
      mirefieldEntryImmunityType: "mire",
      windsweptStatusImmunity: { type: "frost", status: "buffeted" },
      gildedFloorBlockedStatus: "tarnished",
    });
  });

  it("exposes the stage table, caps and priority ranks", () => {
    expect(STAGE_BP).toEqual([5_000, 5_700, 6_700, 8_000, 10_000, 12_500, 15_000, 17_500, 20_000]);
    expect(stageBp(0)).toBe(10_000);
    expect(stageBp(1)).toBe(12_500);
    expect(stageBp(-1)).toBe(8_000);
    expect(stageBp(9)).toBe(20_000);
    expect(stageBp(-9)).toBe(5_000);
    expect(clampStage(7)).toBe(4);
    expect(clampStage(-7)).toBe(-4);
    expect(BATTLE_V2.maxNegativeStatuses).toBe(2);
    expect(BATTLE_V2.maxPositiveStatuses).toBe(2);
    expect(BATTLE_V2.maxVeilsPerSide).toBe(2);
    expect(BATTLE_V2.maxHazardsPerSide).toBe(1);
    expect(BATTLE_V2.crowdControlMaxTurns).toBe(2);
    expect(BATTLE_V2.facetWallBp).toBe(7_000);
    expect(BATTLE_V2.tailwindBp).toBe(15_000);
    expect(BATTLE_V2.buffCapLowBp).toBe(5_000);
    expect(BATTLE_V2.buffCapHighBp).toBe(20_000);
    expect(PRIORITY_RANK).toEqual({ swift: 0, quick: 2, normal: 3, slow: 4 });
    expect(LIGHTWEIGHT_QUICK_RANK).toBe(1);
  });
});

describe("battle v2 stages (ADR-0115)", () => {
  it("raises stages to +4 and stops there (Kindle +2 twice)", () => {
    const attacker = mon({ id: "a", techniques: ["kindle"] });
    const defender = mon({ id: "d", types: ["feral"], stats: { ...STATS, vigor: 5000, wits: 1 } });
    const result = simulateBattleV2(battle([attacker], [defender], { seed: "kindle-cap" }));
    const stages = eventsOf(result.events, "stage");
    expect(stages).toEqual([
      [1, "stage", 0, "spark", 2, 2, 500],
      [2, "stage", 0, "spark", 2, 4, 500],
    ]);
  });

  it("blocks Guard and Ward rises while Fractured", () => {
    const content = contentWith(
      move({
        id: "t-fracture",
        class: "status",
        power: 0,
        effects: [{ kind: "status", status: "fractured" }],
      }),
    );
    const attacker = mon({
      id: "a",
      techniques: ["hoarfrost-armor"],
      stats: { ...STATS, wits: 20 },
    });
    const defender = mon({
      id: "d",
      types: ["feral"],
      techniques: ["t-fracture"],
      stats: { ...STATS, vigor: 5000, wits: 100 },
    });
    const result = simulateBattleV2(
      battle([attacker], [defender], { seed: "fracture-block" }),
      content,
    );
    expect(result.events.some((e) => e[1] === "status" && e[3] === "fractured")).toBe(true);
    expect(eventsOf(result.events, "stage")).toEqual([]);
  });

  it("lets a Focused crit ignore the defender's positive Guard stages", () => {
    const content = contentWith(move({ id: "t-phys", class: "physical" }));
    const attacker = mon({
      id: "a",
      techniques: ["insight", "t-phys"],
      stats: { ...STATS, wits: 60 },
    });
    const armored = mon({
      id: "d",
      types: ["feral"],
      techniques: ["hoarfrost-armor"],
      stats: { ...STATS, vigor: 5000, wits: 20 },
    });
    const plain = mon({
      id: "d",
      types: ["feral"],
      stats: { ...STATS, vigor: 5000, wits: 20 },
    });
    const armoredResult = simulateBattleV2(
      battle([attacker], [armored], { seed: "crit-stages" }),
      content,
    );
    const plainResult = simulateBattleV2(
      battle([attacker], [plain], { seed: "crit-stages" }),
      content,
    );
    expect(armoredResult.events.some((e) => e[1] === "stage" && e[3] === "guard")).toBe(true);
    const armoredHit = hitsOf(armoredResult.events)[0] as HitEvent;
    const plainHit = hitsOf(plainResult.events)[0] as HitEvent;
    expect(armoredHit[5]).toBe(plainHit[5]);
    expect(armoredHit[7] & HIT_FLAGS.crit).toBe(HIT_FLAGS.crit);
    expect(armoredHit[5]).toBeGreaterThanOrEqual(144);
    expect(armoredHit[5]).toBeLessThanOrEqual(160);
  });
});

describe("battle v2 statuses (ADR-0115)", () => {
  it("ticks Poisoned 3 times and removes it on the fourth turn end", () => {
    const attacker = mon({ id: "a", types: ["feral"], techniques: ["miasma"] });
    const defender = mon({ id: "d", types: ["feral"], stats: { ...STATS, vigor: 200, wits: 1 } });
    const result = simulateBattleV2(battle([attacker], [defender], { seed: "poison-ticks" }));
    const added = result.events.find((e) => e[1] === "status" && e[3] === "poisoned" && e[4] === 3);
    expect(added).toEqual([1, "status", 1, "poisoned", 3, 200]);
    const ticks = result.events.filter(
      (e) => e[1] === "tick" && e[3] === "poisoned" && e[0] <= 4,
    ) as Array<[number, "tick", number, string, number, number]>;
    expect(ticks).toEqual([
      [2, "tick", 1, "poisoned", -20, 180],
      [3, "tick", 1, "poisoned", -20, 160],
      [4, "tick", 1, "poisoned", -20, 140],
    ]);
    expect(
      result.events.some(
        (e) => e[0] === 4 && e[1] === "status" && e[3] === "poisoned" && e[4] === 0,
      ),
    ).toBe(true);
    // Re-applying an existing status does nothing: only one Poisoned add.
    expect(
      result.events.filter(
        (e) => e[0] === 1 && e[1] === "status" && e[3] === "poisoned" && e[4] === 3,
      ),
    ).toHaveLength(1);
  });

  it("does not apply statuses to immune types (Poisoned vs Mire)", () => {
    const content = contentWith(
      move({
        id: "t-poison-hit",
        power: 10,
        effects: [{ kind: "status", status: "poisoned" }],
      }),
    );
    const attacker = mon({ id: "a", types: ["feral"], techniques: ["t-poison-hit"] });
    const mire = mon({ id: "d", types: ["mire"], stats: { ...STATS, vigor: 5000, wits: 1 } });
    const result = simulateBattleV2(battle([attacker], [mire], { seed: "immune" }), content);
    expect(result.events.some((e) => e[1] === "status" && e[3] === "poisoned")).toBe(false);
  });

  it("caps at 2 negative statuses, replacing the oldest", () => {
    const content = contentWith(
      move({
        id: "t-triple",
        class: "status",
        power: 0,
        effects: [
          { kind: "status", status: "glitched" },
          { kind: "status", status: "snared" },
          { kind: "status", status: "tarnished" },
        ],
      }),
    );
    const attacker = mon({ id: "a", techniques: ["t-triple"] });
    const defender = mon({ id: "d", types: ["feral"], stats: { ...STATS, vigor: 5000, wits: 1 } });
    const result = simulateBattleV2(battle([attacker], [defender], { seed: "neg-cap" }), content);
    const statusEvents = eventsOf(result.events, "status").filter((e) => e[2] === 1 && e[0] === 1);
    expect(statusEvents).toEqual([
      [1, "status", 1, "glitched", 3, 5000],
      [1, "status", 1, "snared", 3, 5000],
      [1, "status", 1, "glitched", 0, 5000],
      [1, "status", 1, "tarnished", 3, 5000],
    ]);
  });

  it("caps at 2 positive statuses, replacing the oldest", () => {
    const content = contentWith(
      move({
        id: "t-triple-plus",
        class: "status",
        power: 0,
        target: "SELF",
        effects: [
          { kind: "status", status: "evading" },
          { kind: "status", status: "warded" },
          { kind: "status", status: "alert" },
        ],
      }),
    );
    const attacker = mon({ id: "a", techniques: ["t-triple-plus"] });
    const defender = mon({ id: "d", types: ["feral"], stats: { ...STATS, vigor: 5000, wits: 1 } });
    const result = simulateBattleV2(battle([attacker], [defender], { seed: "pos-cap" }), content);
    const statusEvents = eventsOf(result.events, "status").filter((e) => e[2] === 0);
    expect(statusEvents.slice(0, 4)).toEqual([
      [1, "status", 0, "evading", 1, 500],
      [1, "status", 0, "warded", 3, 500],
      [1, "status", 0, "evading", 0, 500],
      [1, "status", 0, "alert", 1, 500],
    ]);
  });

  it("upgrades a second Chilled to Frozen, and Soaked or Snow freezes at once", () => {
    const content = contentWith(
      move({
        id: "t-chill-hit",
        class: "status",
        power: 0,
        effects: [{ kind: "status", status: "chilled" }],
      }),
      move({
        id: "t-soak-chill",
        class: "status",
        power: 0,
        effects: [
          { kind: "status", status: "soaked" },
          { kind: "status", status: "chilled" },
        ],
      }),
    );
    const attacker = mon({ id: "a", types: ["feral"], techniques: ["t-chill-hit"] });
    const defender = mon({ id: "d", types: ["feral"], stats: { ...STATS, vigor: 5000, wits: 1 } });
    const twice = simulateBattleV2(
      battle([attacker], [defender], { seed: "chill-twice" }),
      content,
    );
    expect(twice.events.filter((e) => e[1] === "status" && e[2] === 1 && e[0] <= 2)).toEqual([
      [1, "status", 1, "chilled", 3, 5000],
      [2, "status", 1, "chilled", 0, 5000],
      [2, "status", 1, "frozen", 2, 5000],
    ]);

    const snow = simulateBattleV2(
      battle([attacker], [defender], { seed: "chill-snow", field: { weather: "snow" } }),
      content,
    );
    expect(snow.events.some((e) => e[1] === "status" && e[3] === "frozen" && e[4] === 2)).toBe(
      true,
    );
    expect(snow.events.some((e) => e[1] === "status" && e[3] === "chilled")).toBe(false);

    const soakChill = mon({
      id: "a",
      types: ["feral"],
      techniques: ["t-soak-chill"],
    });
    const soaked = simulateBattleV2(
      battle([soakChill], [defender], { seed: "chill-soak" }),
      content,
    );
    const statuses = soaked.events.filter((e) => e[1] === "status" && e[2] === 1 && e[0] === 1);
    expect(statuses).toEqual([
      [1, "status", 1, "soaked", 3, 5000],
      [1, "status", 1, "frozen", 2, 5000],
    ]);
  });

  it("blocks and cures Scorched in Drizzle, and Chilled in Swelter", () => {
    const content = contentWith(
      move({
        id: "t-scorch-hit",
        class: "status",
        power: 0,
        effects: [{ kind: "status", status: "scorched" }],
      }),
      move({
        id: "t-chill-hit",
        class: "status",
        power: 0,
        effects: [{ kind: "status", status: "chilled" }],
      }),
    );
    const scorcher = mon({ id: "a", types: ["feral"], techniques: ["t-scorch-hit"] });
    const rain = mon({
      id: "d",
      types: ["feral"],
      techniques: ["drizzle-call"],
      stats: { ...STATS, vigor: 5000, wits: 20 },
    });
    const drizzle = simulateBattleV2(
      battle([scorcher], [rain], { seed: "drizzle-scorch" }),
      content,
    );
    const scorched = drizzle.events.filter(
      (e) => e[1] === "status" && e[3] === "scorched" && e[0] <= 1,
    );
    expect(scorched).toEqual([
      [1, "status", 1, "scorched", 3, 5000],
      [1, "status", 1, "scorched", 0, 5000],
    ]);

    const chiller = mon({ id: "a", types: ["feral"], techniques: ["t-chill-hit"] });
    const heat = mon({
      id: "d",
      types: ["feral"],
      techniques: ["heatwave"],
      stats: { ...STATS, vigor: 5000, wits: 20 },
    });
    const swelter = simulateBattleV2(battle([chiller], [heat], { seed: "swelter-chill" }), content);
    const chilled = swelter.events.filter(
      (e) => e[1] === "status" && e[3] === "chilled" && e[0] <= 1,
    );
    expect(chilled).toEqual([
      [1, "status", 1, "chilled", 3, 5000],
      [1, "status", 1, "chilled", 0, 5000],
    ]);
    expect(swelter.events.some((e) => e[1] === "status" && e[3] === "frozen")).toBe(false);
  });

  it("extends durations in matching weather (Soaked in Drizzle, Evading in Gusts)", () => {
    const content = contentWith(
      move({
        id: "t-soak-hit",
        power: 10,
        effects: [{ kind: "status", status: "soaked" }],
      }),
      move({
        id: "t-evade",
        class: "status",
        power: 0,
        target: "SELF",
        effects: [{ kind: "status", status: "evading", turns: 1 }],
      }),
    );
    const soaker = mon({ id: "a", types: ["feral"], techniques: ["t-soak-hit"] });
    const defender = mon({ id: "d", types: ["feral"], stats: { ...STATS, vigor: 5000, wits: 1 } });
    const soaked = simulateBattleV2(
      battle([soaker], [defender], { seed: "soak-drizzle", field: { weather: "drizzle" } }),
      content,
    );
    expect(soaked.events.some((e) => e[1] === "status" && e[3] === "soaked" && e[4] === 4)).toBe(
      true,
    );

    const evader = mon({ id: "a", types: ["feral"], techniques: ["t-evade"] });
    const gusts = simulateBattleV2(
      battle([evader], [defender], { seed: "evade-gusts", field: { weather: "gale" } }),
      content,
    );
    expect(gusts.events.some((e) => e[1] === "status" && e[3] === "evading" && e[4] === 2)).toBe(
      true,
    );
  });

  it("cures Scorched when Soaked lands, and blocks Asleep with Alert", () => {
    const content = contentWith(
      move({
        id: "t-scorch-soak",
        class: "status",
        power: 0,
        effects: [
          { kind: "status", status: "scorched" },
          { kind: "status", status: "soaked" },
        ],
      }),
      move({
        id: "t-alert",
        class: "status",
        power: 0,
        target: "SELF",
        cooldown: 2,
        effects: [{ kind: "status", status: "alert" }],
      }),
      move({
        id: "t-sleep-hit",
        class: "status",
        power: 0,
        effects: [{ kind: "status", status: "asleep" }],
      }),
    );
    const attacker = mon({ id: "a", types: ["feral"], techniques: ["t-scorch-soak"] });
    const defender = mon({ id: "d", types: ["feral"], stats: { ...STATS, vigor: 5000, wits: 1 } });
    const cure = simulateBattleV2(battle([attacker], [defender], { seed: "soak-cures" }), content);
    expect(cure.events.filter((e) => e[1] === "status" && e[2] === 1 && e[0] === 1)).toEqual([
      [1, "status", 1, "scorched", 3, 5000],
      [1, "status", 1, "scorched", 0, 5000],
      [1, "status", 1, "soaked", 3, 5000],
    ]);

    const alertDefender = mon({
      id: "d",
      types: ["feral"],
      techniques: ["t-alert"],
      stats: { ...STATS, vigor: 5000, wits: 100 },
    });
    const sleeper = mon({
      id: "a",
      types: ["feral"],
      techniques: ["t-sleep-hit"],
      stats: { ...STATS, wits: 20 },
    });
    const alert = simulateBattleV2(
      battle([sleeper], [alertDefender], { seed: "alert-blocks" }),
      content,
    );
    const sleepEvents = alert.events.filter((e) => e[1] === "status" && e[3] === "asleep");
    expect(
      alert.events.some(
        (e) => (e[0] === 1 || e[0] === 2) && e[1] === "status" && e[3] === "asleep",
      ),
    ).toBe(false);
    expect(sleepEvents[0]).toEqual([3, "status", 1, "asleep", 2, 5000]);
  });

  it("wakes an Asleep target on damage, applies Alert, and caps crowd control at 2 turns", () => {
    const content = contentWith(
      move({
        id: "t-nap",
        class: "status",
        power: 0,
        effects: [{ kind: "status", status: "asleep", turns: 2 }],
      }),
      move({ id: "t-tap", power: 10 }),
      move({
        id: "t-long-sleep",
        class: "status",
        power: 0,
        effects: [{ kind: "status", status: "asleep", turns: 5 }],
      }),
    );
    const napper = mon({ id: "a", types: ["feral"], techniques: ["t-nap", "t-tap"] });
    const defender = mon({
      id: "d",
      types: ["feral"],
      techniques: ["t-tap"],
      stats: { ...STATS, vigor: 5000, wits: 1 },
    });
    const result = simulateBattleV2(battle([napper], [defender], { seed: "wake" }), content);
    expect(result.events.some((e) => e[0] === 1 && e[1] === "status" && e[3] === "asleep")).toBe(
      true,
    );
    // Turn 2: the defender is asleep so it does not act; t-tap wakes it into Alert.
    expect(result.events.some((e) => e[0] === 2 && e[1] === "tech" && e[2] === 1)).toBe(false);
    expect(
      result.events.some((e) => e[0] === 2 && e[1] === "status" && e[3] === "asleep" && e[4] === 0),
    ).toBe(true);
    expect(result.events.some((e) => e[0] === 2 && e[1] === "status" && e[3] === "alert")).toBe(
      true,
    );

    const long = mon({ id: "a", types: ["feral"], techniques: ["t-long-sleep"] });
    const capped = simulateBattleV2(battle([long], [defender], { seed: "cc-cap" }), content);
    expect(capped.events.some((e) => e[1] === "status" && e[3] === "asleep" && e[4] === 2)).toBe(
      true,
    );
  });

  it("applies damage taken modifiers (Fractured physical +15%, Soaked Storm +30%)", () => {
    const content = contentWith(
      move({
        id: "t-fracture-hit",
        class: "physical",
        power: 100,
        effects: [{ kind: "status", status: "fractured" }],
      }),
      move({
        id: "t-soak-storm",
        type: "storm",
        power: 100,
        effects: [{ kind: "status", status: "soaked" }],
      }),
    );
    const fracturedAttacker = mon({
      id: "a",
      types: ["mire"],
      techniques: ["t-fracture-hit"],
      stats: { ...STATS, vigor: 500, wits: 60 },
    });
    const defender = mon({
      id: "d",
      types: ["feral"],
      stats: { ...STATS, vigor: 5000, wits: 1 },
    });
    const fractured = simulateBattleV2(
      battle([fracturedAttacker], [defender], { seed: "fractured-0" }),
      content,
    );
    const fHits = hitsOf(fractured.events);
    expect(at(fHits, 0)[5]).toBeGreaterThanOrEqual(96);
    expect(at(fHits, 0)[5]).toBeLessThanOrEqual(107);
    expect(at(fHits, 1)[5]).toBeGreaterThanOrEqual(110);
    expect(at(fHits, 1)[5]).toBeLessThanOrEqual(123);

    const soakedAttacker = mon({
      id: "a",
      types: ["mire"],
      techniques: ["t-soak-storm"],
      stats: { ...STATS, wits: 60 },
    });
    const soaked = simulateBattleV2(
      battle([soakedAttacker], [defender], { seed: "soaked-0" }),
      content,
    );
    const sHits = hitsOf(soaked.events);
    expect(at(sHits, 0)[5]).toBeGreaterThanOrEqual(96);
    expect(at(sHits, 0)[5]).toBeLessThanOrEqual(107);
    expect(at(sHits, 1)[5]).toBeGreaterThanOrEqual(125);
    expect(at(sHits, 1)[5]).toBeLessThanOrEqual(139);
  });

  it("applies stat modifiers and status-driven behaviour (Scorched, Rattled, Shocked, Buffeted, Snared, Blighted)", () => {
    const content = contentWith(
      move({ id: "t-phys", class: "physical", power: 100 }),
      move({ id: "t-spec", power: 100 }),
      move({
        id: "t-scorch",
        class: "status",
        power: 0,
        effects: [{ kind: "status", status: "scorched" }],
      }),
      move({
        id: "t-rattle",
        class: "status",
        power: 0,
        effects: [{ kind: "status", status: "rattled" }],
      }),
      move({
        id: "t-shock",
        class: "status",
        power: 0,
        effects: [{ kind: "status", status: "shocked" }],
      }),
      move({
        id: "t-buffet-hit",
        power: 10,
        effects: [{ kind: "status", status: "buffeted" }],
      }),
      move({
        id: "t-snare-hit",
        power: 10,
        effects: [{ kind: "status", status: "snared" }],
      }),
      move({
        id: "t-blight-hit",
        power: 100,
        effects: [{ kind: "status", status: "blighted" }],
      }),
      move({
        id: "t-heal",
        class: "status",
        power: 0,
        target: "SELF",
        effects: [{ kind: "heal", pct: 50 }],
      }),
    );
    const defender = mon({
      id: "d",
      types: ["feral"],
      stats: { ...STATS, vigor: 5000, wits: 1 },
    });

    const scorchedAttacker = mon({
      id: "a",
      techniques: ["t-phys"],
      stats: { ...STATS, wits: 60 },
    });
    const scorcher = mon({
      id: "d",
      types: ["feral"],
      techniques: ["t-scorch"],
      stats: { ...STATS, vigor: 5000, wits: 40 },
    });
    const scorched = simulateBattleV2(
      battle([scorchedAttacker], [scorcher], { seed: "scorched-0" }),
      content,
    );
    const scHits = hitsOf(scorched.events);
    expect(at(scHits, 0)[5]).toBeGreaterThanOrEqual(96);
    expect(at(scHits, 0)[5]).toBeLessThanOrEqual(107);
    expect(at(scHits, 1)[5]).toBeGreaterThanOrEqual(67);
    expect(at(scHits, 1)[5]).toBeLessThanOrEqual(75);

    const rattleAttacker = mon({
      id: "a",
      techniques: ["t-rattle", "t-phys"],
      stats: { ...STATS, wits: 60 },
    });
    const rattleDefender = mon({
      id: "d",
      types: ["mire"],
      stats: { ...STATS, vigor: 5000, wits: 1 },
    });
    const rattled = simulateBattleV2(
      battle([rattleAttacker], [rattleDefender], { seed: "rattled-0" }),
      content,
    );
    const rHits = hitsOf(rattled.events);
    expect(at(rHits, 0)[5]).toBeGreaterThanOrEqual(112);
    expect(at(rHits, 0)[5]).toBeLessThanOrEqual(125);

    const quickAttacker = mon({
      id: "a",
      techniques: ["t-quick"],
      stats: { ...STATS, wits: 60 },
    });
    const quickContent = contentWith(
      move({ id: "t-quick", priority: "quick", power: 40 }),
      move({
        id: "t-rattle",
        class: "status",
        power: 0,
        effects: [{ kind: "status", status: "rattled" }],
      }),
    );
    const quickDefender = mon({
      id: "d",
      types: ["feral"],
      techniques: ["t-rattle"],
      stats: { ...STATS, vigor: 5000, wits: 100 },
    });
    const quickRun = simulateBattleV2(
      battle([quickAttacker], [quickDefender], { seed: "rattled-quick" }),
      quickContent,
    );
    expect(quickRun.events.some((e) => e[0] === 2 && e[1] === "tech" && e[2] === 0)).toBe(false);
    expect(quickRun.events.some((e) => e[0] === 2 && e[1] === "rest" && e[2] === 0)).toBe(true);

    const buffeter = mon({
      id: "a",
      types: ["feral"],
      techniques: ["t-buffet-hit"],
      stats: { ...STATS, wits: 60 },
    });
    const buffeted = simulateBattleV2(
      battle([buffeter], [defender], { seed: "buffeted-drops" }),
      content,
    );
    const buffetedStageEvents = buffeted.events.filter(
      (e) => e[1] === "stage" && e[3] === "wits" && e[4] === -1 && e[0] <= 3,
    );
    expect(buffetedStageEvents).toHaveLength(2);
    expect(
      buffeted.events.some((e) => e[1] === "status" && e[3] === "buffeted" && e[4] === 2),
    ).toBe(true);

    const snarer = mon({
      id: "a",
      types: ["feral"],
      techniques: ["t-snare-hit"],
      stats: { ...STATS, wits: 60 },
    });
    const snared = simulateBattleV2(
      battle([snarer], [defender], { seed: "snared-drops" }),
      content,
    );
    expect(
      snared.events.filter((e) => e[1] === "stage" && e[3] === "wits" && e[4] === -1 && e[0] <= 4),
    ).toHaveLength(3);

    const blighter = mon({
      id: "a",
      types: ["feral"],
      techniques: ["t-blight-hit"],
      stats: { ...STATS, wits: 60 },
    });
    const healer = mon({
      id: "d",
      types: ["feral"],
      techniques: ["t-heal"],
      stats: { ...STATS, vigor: 300, wits: 1 },
    });
    const blighted = simulateBattleV2(
      battle([blighter], [healer], { seed: "blighted-heal" }),
      content,
    );
    const blightHit = hitsOf(blighted.events)[0] as HitEvent;
    const healEvent = blighted.events.find((e) => e[1] === "heal" && e[2] === 1) as
      | [number, "heal", number, number, number]
      | undefined;
    expect(healEvent?.[0]).toBe(2);
    // 50% of 300 = 150, halved by Blighted to 75 (capped at missing HP).
    const missing = 300 - blightHit[6];
    expect(healEvent?.[3]).toBe(Math.min(75, missing));
    expect(
      blighted.events.filter((e) => e[1] === "stage" && e[0] <= 4).length,
    ).toBeGreaterThanOrEqual(3);
  });

  it("applies Shocked (acts last in its tier), Regenerating, Invigorated and Glitched cost rules", () => {
    const content = contentWith(
      move({ id: "t-phys", class: "physical", power: 100 }),
      move({
        id: "t-shock",
        class: "status",
        power: 0,
        effects: [{ kind: "status", status: "shocked" }],
      }),
      move({
        id: "t-invig",
        class: "status",
        power: 0,
        target: "SELF",
        effects: [{ kind: "status", status: "invigorated" }],
      }),
      move({ id: "t-cost", power: 10, stamina: 10 }),
      move({
        id: "t-glitch",
        class: "status",
        power: 0,
        effects: [{ kind: "status", status: "glitched" }],
      }),
      move({
        id: "t-regen-hit",
        power: 10,
        effects: [{ kind: "status", status: "regenerating", turns: 2, target: "self" }],
      }),
    );
    const a = mon({
      id: "a",
      techniques: ["t-phys"],
      stats: { ...STATS, vigor: 5000, wits: 50 },
    });
    const b = mon({
      id: "b",
      types: ["feral"],
      techniques: ["t-shock"],
      stats: { ...STATS, vigor: 5000, wits: 100 },
    });
    const d = mon({
      id: "d",
      types: ["feral"],
      techniques: ["t-phys"],
      stats: { ...STATS, vigor: 5000, wits: 200 },
    });
    const shocked = simulateBattleV2(
      battle([a, b], [d], { seed: "shocked-order", activeA: ["a", "b"] }),
      content,
    );
    const turnTwoHits = shocked.events.filter((e) => e[0] === 2 && e[1] === "hit") as HitEvent[];
    expect(turnTwoHits.map((e) => e[2])).toEqual([0, 2]);

    const regenAttacker = mon({
      id: "a",
      types: ["feral"],
      techniques: ["t-regen-hit"],
      stats: { ...STATS, vigor: 300, wits: 20 },
    });
    const hitter = mon({
      id: "d",
      types: ["feral"],
      techniques: ["t-phys"],
      stats: { ...STATS, vigor: 5000, wits: 100 },
    });
    const regen = simulateBattleV2(
      battle([regenAttacker], [hitter], { seed: "regen-ticks" }),
      content,
    );
    const regenTicks = regen.events.filter(
      (e) => e[1] === "tick" && e[3] === "regenerating" && e[0] <= 3,
    ) as Array<[number, "tick", number, string, number, number]>;
    expect(regenTicks).toHaveLength(2);
    expect(at(regenTicks, 0)[0]).toBe(2);
    expect(at(regenTicks, 1)[0]).toBe(3);
    expect(at(regenTicks, 0)[4]).toBe(30);

    const invigSupporter = mon({
      id: "a1",
      types: ["circuit"],
      techniques: ["t-invig-allies"],
      stats: { ...STATS, wits: 90 },
    });
    const invigAttacker = mon({
      id: "a2",
      types: ["mire"],
      techniques: ["t-cost"],
      stats: { ...STATS, vigor: 5000, wits: 60 },
    });
    const invigTarget = mon({
      id: "d",
      types: ["feral"],
      stats: { ...STATS, vigor: 300, wits: 1 },
    });
    const invigContent = contentWith(
      move({
        id: "t-invig-allies",
        class: "status",
        power: 0,
        target: "SIDE",
        effects: [{ kind: "status", status: "invigorated", target: "allies" }],
      }),
      move({ id: "t-cost", power: 100, stamina: 10 }),
    );
    const invigRun = simulateBattleV2(
      battle([invigSupporter, invigAttacker], [invigTarget], {
        seed: "invig",
        activeA: ["a1", "a2"],
      }),
      invigContent,
    );
    const invigSta = invigRun.events.filter((e) => e[1] === "sta" && e[2] === 1) as Array<
      [number, "sta", number, number, number]
    >;
    expect(invigSta[0]?.[3]).toBe(95);

    const glitchAttacker = mon({
      id: "a",
      types: ["mire"],
      techniques: ["t-cost"],
      stats: { ...STATS, vigor: 5000, wits: 20 },
    });
    const glitcher = mon({
      id: "d",
      types: ["feral"],
      techniques: ["t-glitch"],
      stats: { ...STATS, vigor: 300, wits: 100 },
    });
    const glitchContent = contentWith(
      move({ id: "t-cost", power: 100, stamina: 10 }),
      move({
        id: "t-invig-allies",
        class: "status",
        power: 0,
        target: "SIDE",
        effects: [{ kind: "status", status: "invigorated", target: "allies" }],
      }),
      move({
        id: "t-glitch",
        class: "status",
        power: 0,
        effects: [{ kind: "status", status: "glitched" }],
      }),
    );
    const glitchedRun = simulateBattleV2(
      battle([glitchAttacker], [glitcher], { seed: "glitched-cost" }),
      glitchContent,
    );
    const glitchSta = glitchedRun.events.find((e) => e[1] === "sta" && e[2] === 0);
    expect(glitchSta).toEqual([1, "sta", 0, 85, 5000]);

    const cancelSupporter = mon({
      id: "a1",
      types: ["circuit"],
      techniques: ["t-invig-allies"],
      stats: { ...STATS, wits: 90 },
    });
    const cancelAttacker = mon({
      id: "a2",
      types: ["mire"],
      techniques: ["t-cost"],
      stats: { ...STATS, vigor: 5000, wits: 60 },
    });
    const cancelGlitcher = mon({
      id: "d",
      types: ["feral"],
      techniques: ["t-glitch"],
      stats: { ...STATS, vigor: 300, wits: 80 },
    });
    const cancelRun = simulateBattleV2(
      battle([cancelSupporter, cancelAttacker], [cancelGlitcher], {
        seed: "cancel-cost",
        activeA: ["a1", "a2"],
      }),
      glitchContent,
    );
    const cancelSta = cancelRun.events.filter((e) => e[1] === "sta" && e[2] === 1) as Array<
      [number, "sta", number, number, number]
    >;
    expect(cancelSta[0]?.[3]).toBe(90);
  });
});

describe("battle v2 field effects in the engine (ADR-0115)", () => {
  it("starts in the biome's homeground terrain and applies Mirefield entry Wits -1", () => {
    const attacker = mon({ id: "a", types: ["feral"] });
    const defender = mon({ id: "d", types: ["mire"], stats: { ...STATS, vigor: 5000, wits: 1 } });
    const result = simulateBattleV2(
      battle([attacker], [defender], { seed: "mire-entry", field: { biome: "swamp" } }),
    );
    expect(result.events[0]).toEqual([0, "terrain", "mirefield", 0]);
    expect(result.events).toContainEqual([0, "stage", 0, "wits", -1, -1, 500]);
    expect(result.events.some((e) => e[1] === "stage" && e[2] === 1)).toBe(false);
  });

  it("boosts matching techniques +10% on homeground and +30% when a technique sets the terrain", () => {
    const mireMove = move({ id: "t-mire-spec", type: "mire", power: 100 });
    const attacker = mon({ id: "a", types: ["feral"], techniques: ["t-mire-spec"] });
    const defender = mon({
      id: "d",
      types: ["feral"],
      stats: { ...STATS, vigor: 5000, wits: 1 },
    });
    const content = contentWith(mireMove);
    const home = simulateBattleV2(
      battle([attacker], [defender], { seed: "terrainhome-1", field: { biome: "swamp" } }),
      content,
    );
    const away = simulateBattleV2(
      battle([attacker], [defender], { seed: "terrainhome-1", field: { biome: "highlands" } }),
      content,
    );
    const homeHit = hitsOf(home.events)[0] as HitEvent;
    const awayHit = hitsOf(away.events)[0] as HitEvent;
    expect(homeHit[5]).toBeGreaterThan(awayHit[5]);
    expect(homeHit[5]).toBeGreaterThanOrEqual(105);
    expect(homeHit[5]).toBeLessThanOrEqual(117);
    expect(awayHit[5]).toBeGreaterThanOrEqual(96);
    expect(awayHit[5]).toBeLessThanOrEqual(107);

    const setter = mon({
      id: "a",
      types: ["feral"],
      techniques: ["mirefield", "t-mire-spec"],
    });
    const set = simulateBattleV2(
      battle([setter], [defender], { seed: "terrainset-0", field: { biome: "highlands" } }),
      content,
    );
    expect(set.events).toContainEqual([1, "terrain", "mirefield", 5]);
    const setHits = hitsOf(set.events);
    expect(at(setHits, 0)[0]).toBe(2);
    expect(at(setHits, 0)[5]).toBeGreaterThanOrEqual(125);
    expect(at(setHits, 0)[5]).toBeLessThanOrEqual(139);
  });

  it("applies Mirefield entry Wits -1 to a reserve creature entering mid-battle", () => {
    const content = contentWith(move({ id: "t-nuke", power: 400 }));
    const a1 = mon({ id: "a1", techniques: ["mirefield"], stats: { ...STATS, wits: 80 } });
    const a2 = mon({ id: "a2", techniques: ["t-nuke"], stats: { ...STATS, wits: 70 } });
    const d1 = mon({ id: "d1", types: ["feral"], stats: { ...STATS, vigor: 1, wits: 1 } });
    const d2 = mon({ id: "d2", types: ["feral"], stats: { ...STATS, vigor: 5000, wits: 1 } });
    const result = simulateBattleV2(
      battle([a1, a2], [d1, d2], {
        seed: "mire-reserve",
        activeA: ["a1", "a2"],
        activeD: ["d1"],
        field: { biome: "highlands" },
      }),
      content,
    );
    expect(result.events).toContainEqual([1, "terrain", "mirefield", 5]);
    expect(result.events.some((e) => e[1] === "enter" && e[2] === 3)).toBe(true);
    expect(result.events).toContainEqual([1, "stage", 3, "wits", -1, -1, 5000]);
  });

  it("heals 1/16 per turn on Overgrowth and reverts to homeground after 5 turns", () => {
    const attacker = mon({
      id: "a",
      types: ["feral"],
      techniques: ["overgrowth"],
      stats: { ...STATS, vigor: 320, guard: 40, wits: 60 },
    });
    const defender = mon({
      id: "d",
      types: ["feral"],
      techniques: ["t-phys"],
      stats: { ...STATS, vigor: 5000, bite: 300, wits: 1 },
    });
    const content = contentWith(move({ id: "t-phys", class: "physical", power: 40 }));
    const result = simulateBattleV2(
      battle([attacker], [defender], { seed: "overgrowth", field: { biome: "highlands" } }),
      content,
    );
    expect(result.events).toContainEqual([1, "terrain", "overgrowth", 5]);
    expect(
      result.events.some((e) => e[0] === 1 && e[1] === "heal" && e[2] === 0 && e[3] === 20),
    ).toBe(true);
    expect(result.events).toContainEqual([5, "terrain", "windswept", 0]);
  });

  it("heals Soaked creatures 1/16 on Tidepool and blocks Tarnished on Gilded Floor", () => {
    const content = contentWith(
      move({
        id: "t-soak-hit",
        power: 100,
        effects: [{ kind: "status", status: "soaked" }],
      }),
      move({
        id: "t-tarnish-hit",
        power: 10,
        effects: [{ kind: "status", status: "tarnished" }],
      }),
    );
    const soaker = mon({
      id: "a",
      types: ["feral"],
      techniques: ["t-soak-hit"],
      stats: { ...STATS, wits: 60 },
    });
    const defender = mon({
      id: "d",
      types: ["feral"],
      stats: { ...STATS, vigor: 200, wits: 1 },
    });
    const tidepool = simulateBattleV2(
      battle([soaker], [defender], { seed: "tidepool", field: { biome: "reef" } }),
      content,
    );
    expect(tidepool.events).toContainEqual([0, "terrain", "tidepool", 0]);
    expect(
      tidepool.events.some((e) => e[0] === 1 && e[1] === "heal" && e[2] === 1 && e[3] === 12),
    ).toBe(true);

    const tarnisher = mon({
      id: "a",
      types: ["feral"],
      techniques: ["t-tarnish-hit"],
      stats: { ...STATS, wits: 60 },
    });
    const bazaar = simulateBattleV2(
      battle([tarnisher], [defender], { seed: "tarnish", field: { biome: "bazaar" } }),
      content,
    );
    expect(bazaar.events.some((e) => e[1] === "status" && e[3] === "tarnished")).toBe(false);
    const highlands = simulateBattleV2(
      battle([tarnisher], [defender], { seed: "tarnish", field: { biome: "highlands" } }),
      content,
    );
    expect(highlands.events.some((e) => e[1] === "status" && e[3] === "tarnished")).toBe(true);
  });

  it("blocks Buffeted on Frost types on Windswept, and applies weather accuracy/guard rules", () => {
    const content = contentWith(
      move({
        id: "t-buffet-hit",
        power: 10,
        effects: [{ kind: "status", status: "buffeted" }],
      }),
      move({ id: "t-acc", power: 10 }),
      move({ id: "t-mind-acc", type: "mind", power: 10 }),
      move({ id: "t-storm", type: "storm", power: 10, accuracy: 50 }),
      move({ id: "t-phys", class: "physical", power: 100 }),
    );
    const buffeter = mon({
      id: "a",
      types: ["feral"],
      techniques: ["t-buffet-hit"],
      stats: { ...STATS, wits: 60 },
    });
    const frost = mon({
      id: "d",
      types: ["frost"],
      stats: { ...STATS, vigor: 5000, wits: 1 },
    });
    const mire = mon({ id: "d", types: ["mire"], stats: { ...STATS, vigor: 5000, wits: 1 } });
    const onFrost = simulateBattleV2(
      battle([buffeter], [frost], { seed: "windswept-frost", field: { biome: "highlands" } }),
      content,
    );
    expect(onFrost.events.some((e) => e[1] === "status" && e[3] === "buffeted")).toBe(false);
    const onMire = simulateBattleV2(
      battle([buffeter], [mire], { seed: "windswept-mire", field: { biome: "highlands" } }),
      content,
    );
    expect(onMire.events.some((e) => e[1] === "status" && e[3] === "buffeted")).toBe(true);

    const accAttacker = mon({ id: "a", types: ["feral"], techniques: ["t-acc"] });
    const accDefender = mon({
      id: "d",
      types: ["feral"],
      stats: { ...STATS, vigor: 5000, wits: 1 },
    });
    let hazeMisses = 0;
    for (let i = 0; i < 100; i++) {
      const run = simulateBattleV2(
        battle([accAttacker], [accDefender], {
          seed: `haze-${i}`,
          field: { weather: "haze" },
        }),
        content,
      );
      if (run.events.some((e) => e[0] === 1 && e[1] === "miss")) {
        hazeMisses += 1;
      }
    }
    expect(hazeMisses).toBeGreaterThan(0);
    const mindAttacker = mon({ id: "a", types: ["mind"], techniques: ["t-mind-acc"] });
    let mindHazeMisses = 0;
    for (let i = 0; i < 100; i++) {
      const run = simulateBattleV2(
        battle([mindAttacker], [accDefender], {
          seed: `haze-${i}`,
          field: { weather: "haze" },
        }),
        content,
      );
      if (run.events.some((e) => e[0] === 1 && e[1] === "miss")) {
        mindHazeMisses += 1;
      }
    }
    expect(mindHazeMisses).toBe(0);

    const stormAttacker = mon({ id: "a", types: ["feral"], techniques: ["t-storm"] });
    let thunderMisses = 0;
    let clearMisses = 0;
    for (let i = 0; i < 40; i++) {
      const thunder = simulateBattleV2(
        battle([stormAttacker], [accDefender], {
          seed: `thunder-${i}`,
          field: { weather: "thunderhead" },
        }),
        content,
      );
      if (thunder.events.some((e) => e[0] === 1 && e[1] === "miss")) {
        thunderMisses += 1;
      }
      const clear = simulateBattleV2(
        battle([stormAttacker], [accDefender], {
          seed: `thunder-${i}`,
          field: { weather: "clear" },
        }),
        content,
      );
      if (clear.events.some((e) => e[0] === 1 && e[1] === "miss")) {
        clearMisses += 1;
      }
    }
    expect(thunderMisses).toBe(0);
    expect(clearMisses).toBeGreaterThan(0);

    const snowPhys = mon({ id: "a", types: ["mire"], techniques: ["t-phys"] });
    const snowDefender = mon({
      id: "d",
      types: ["frost"],
      stats: { ...STATS, vigor: 5000, wits: 1 },
    });
    const snow = simulateBattleV2(
      battle([snowPhys], [snowDefender], { seed: "snowguard-0", field: { weather: "snow" } }),
      content,
    );
    const clear = simulateBattleV2(
      battle([snowPhys], [snowDefender], { seed: "snowguard-0", field: { weather: "clear" } }),
      content,
    );
    expect(at(hitsOf(snow.events), 0)[5]).toBeGreaterThanOrEqual(80);
    expect(at(hitsOf(snow.events), 0)[5]).toBeLessThanOrEqual(89);
    expect(at(hitsOf(clear.events), 0)[5]).toBeGreaterThanOrEqual(96);
    expect(at(hitsOf(clear.events), 0)[5]).toBeLessThanOrEqual(107);
  });

  it("sets technique weather for 5 turns, boosts it +30%, and returns to ambient weather", () => {
    const content = contentWith(move({ id: "t-tide-spec", type: "tide", power: 100 }));
    const setter = mon({
      id: "a",
      types: ["feral"],
      techniques: ["drizzle-call", "t-tide-spec"],
      stats: { ...STATS, wits: 60 },
    });
    const defender = mon({
      id: "d",
      types: ["feral"],
      stats: { ...STATS, vigor: 5000, wits: 1 },
    });
    const result = simulateBattleV2(
      battle([setter], [defender], { seed: "weatherstrong-0", field: { weather: "clear" } }),
      content,
    );
    expect(result.events).toContainEqual([1, "weather", "drizzle", 5]);
    const hits = hitsOf(result.events);
    expect(at(hits, 0)[0]).toBe(2);
    expect(at(hits, 0)[5]).toBeGreaterThanOrEqual(125);
    expect(at(hits, 0)[5]).toBeLessThanOrEqual(139);
    expect(result.events).toContainEqual([5, "weather", "clear", 0]);

    const storm = mon({
      id: "a",
      types: ["feral"],
      techniques: ["storm-call"],
      stats: { ...STATS, wits: 60 },
    });
    const rainAmbient = simulateBattleV2(
      battle([storm], [defender], { seed: "weather-ambient", field: { weather: "drizzle" } }),
    );
    expect(rainAmbient.events).toContainEqual([0, "weather", "drizzle", 0]);
    expect(rainAmbient.events).toContainEqual([1, "weather", "thunderhead", 5]);
    expect(rainAmbient.events).toContainEqual([5, "weather", "drizzle", 0]);

    const terrainSetter = mon({
      id: "a",
      types: ["feral"],
      techniques: ["mirefield"],
      stats: { ...STATS, wits: 60 },
    });
    const terrain = simulateBattleV2(
      battle([terrainSetter], [defender], {
        seed: "terrain-expire",
        field: { biome: "highlands" },
      }),
    );
    expect(terrain.events).toContainEqual([1, "terrain", "mirefield", 5]);
    expect(terrain.events).toContainEqual([5, "terrain", "windswept", 0]);
  });
});

describe("battle v2 buffs, veils, hazards and actions (ADR-0115)", () => {
  it("applies Charge Up (Spark +1, next Storm technique x1.5, consumed once)", () => {
    const content = contentWith(move({ id: "t-storm-spec", type: "storm", power: 100 }));
    const attacker = mon({
      id: "a",
      types: ["mire"],
      techniques: ["charge-up", "t-storm-spec"],
      stats: { ...STATS, wits: 60 },
    });
    const defender = mon({
      id: "d",
      types: ["feral"],
      stats: { ...STATS, vigor: 5000, wits: 1 },
    });
    const result = simulateBattleV2(battle([attacker], [defender], { seed: "charge-0" }), content);
    expect(result.events).toContainEqual([1, "stage", 0, "spark", 1, 1, 500]);
    expect(result.events).toContainEqual([1, "buff", 0, "charged", 50, 2]);
    const hits = hitsOf(result.events);
    expect(at(hits, 0)[0]).toBe(2);
    expect(at(hits, 0)[5]).toBeGreaterThanOrEqual(178);
    expect(at(hits, 0)[5]).toBeLessThanOrEqual(198);
    expect(result.events).toContainEqual([2, "buff", 0, "charged", 0, 0]);
  });

  it("applies Tailwind Wits x1.5 for 3 turns and expires", () => {
    const content = contentWith(move({ id: "t-phys", class: "physical", power: 40 }));
    const attacker = mon({
      id: "a",
      techniques: ["tailwind", "t-phys"],
      stats: { ...STATS, wits: 60 },
    });
    const defender = mon({
      id: "d",
      types: ["feral"],
      techniques: ["t-phys"],
      stats: { ...STATS, vigor: 5000, wits: 80 },
    });
    const result = simulateBattleV2(battle([attacker], [defender], { seed: "tailwind" }), content);
    expect(result.events).toContainEqual([1, "veil", 0, "tailwind", 3]);
    const turnOneHits = result.events.filter((e) => e[0] === 1 && e[1] === "hit") as HitEvent[];
    expect(turnOneHits.map((e) => e[2])).toEqual([1]);
    const turnTwoHits = result.events.filter((e) => e[0] === 2 && e[1] === "hit") as HitEvent[];
    expect(turnTwoHits.map((e) => e[2])).toEqual([0, 1]);
    expect(result.events).toContainEqual([3, "veil", 0, "tailwind", 0]);
  });

  it("applies Facet Wall (-30% physical), caps at 2 veils per side, and expires", () => {
    const content = contentWith(
      move({ id: "t-phys", class: "physical", power: 100 }),
      move({
        id: "t-veil-a",
        class: "status",
        power: 0,
        target: "SIDE",
        effects: [{ kind: "veil", name: "facet-wall", turns: 4 }],
      }),
      move({
        id: "t-veil-b",
        class: "status",
        power: 0,
        target: "SIDE",
        effects: [{ kind: "veil", name: "firewall", turns: 3 }],
      }),
      move({
        id: "t-veil-c",
        class: "status",
        power: 0,
        target: "SIDE",
        effects: [{ kind: "veil", name: "tailwind", turns: 3 }],
      }),
    );
    const attacker = mon({ id: "a", techniques: ["t-phys"], stats: { ...STATS, wits: 20 } });
    const walled = mon({
      id: "d",
      types: ["feral"],
      techniques: ["facet-wall"],
      stats: { ...STATS, vigor: 5000, wits: 100 },
    });
    const wall = simulateBattleV2(battle([attacker], [walled], { seed: "facetwall-0" }), content);
    expect(wall.events).toContainEqual([1, "veil", 1, "facet-wall", 4]);
    const wallHits = hitsOf(wall.events);
    expect(at(wallHits, 0)[5]).toBeGreaterThanOrEqual(66);
    expect(at(wallHits, 0)[5]).toBeLessThanOrEqual(74);
    expect(at(wallHits, 1)[5]).toBeGreaterThanOrEqual(66);
    expect(at(wallHits, 1)[5]).toBeLessThanOrEqual(74);
    expect(wall.events).toContainEqual([4, "veil", 1, "facet-wall", 0]);

    const capUser = mon({
      id: "a",
      techniques: ["t-veil-a", "t-veil-b", "t-veil-c"],
      stats: { ...STATS, wits: 60 },
    });
    const dummy = mon({
      id: "d",
      types: ["feral"],
      stats: { ...STATS, vigor: 5000, wits: 1 },
    });
    const capped = simulateBattleV2(battle([capUser], [dummy], { seed: "veil-cap" }), content);
    const veilEvents = eventsOf(capped.events, "veil").filter((e) => e[0] <= 3);
    expect(veilEvents.filter((e) => (e[4] as number) > 0)).toHaveLength(3);
    expect(veilEvents.filter((e) => e[4] === 0)).toHaveLength(1);
    expect(at(veilEvents, veilEvents.length - 2)[4]).toBe(0);
  });

  it("places Shardfield on the foe side and damages entering reserves 1/8 max HP", () => {
    const content = contentWith(move({ id: "t-nuke", power: 400 }));
    const a1 = mon({ id: "a1", techniques: ["shardfield"], stats: { ...STATS, wits: 80 } });
    const a2 = mon({ id: "a2", techniques: ["t-nuke"], stats: { ...STATS, wits: 70 } });
    const d1 = mon({ id: "d1", types: ["feral"], stats: { ...STATS, vigor: 1, wits: 1 } });
    const d2 = mon({ id: "d2", types: ["feral"], stats: { ...STATS, vigor: 200, wits: 1 } });
    const result = simulateBattleV2(
      battle([a1, a2], [d1, d2], {
        seed: "shardfield",
        activeA: ["a1", "a2"],
        activeD: ["d1"],
      }),
      content,
    );
    expect(result.events).toContainEqual([1, "hazard", 1, "shardfield", 1]);
    expect(result.events).toContainEqual([1, "enter", 3, 200, 100]);
    expect(result.events).toContainEqual([1, "hazard-hit", 3, "shardfield", 25, 175]);
  });

  it("breaks Brace and Evading with Feint Strike, and blocks attacks with Brace and Evading", () => {
    const content = contentWith(
      move({ id: "t-phys", class: "physical", power: 100 }),
      move({
        id: "t-evade",
        class: "status",
        power: 0,
        target: "SELF",
        cooldown: 2,
        effects: [{ kind: "status", status: "evading", turns: 1 }],
      }),
    );
    const attacker = mon({
      id: "a",
      techniques: ["t-phys"],
      stats: { ...STATS, wits: 20 },
    });
    const bracer = mon({
      id: "d",
      types: ["feral"],
      techniques: ["brace"],
      stats: { ...STATS, vigor: 500, wits: 100 },
    });
    const brace = simulateBattleV2(battle([attacker], [bracer], { seed: "brace" }), content);
    expect(brace.events).toContainEqual([1, "block", 0, 1, 0, "brace"]);
    expect(at(hitsOf(brace.events), 0)[0]).toBe(2);

    const feinter = mon({
      id: "a",
      techniques: ["feint-strike"],
      stats: { ...STATS, wits: 20 },
    });
    const feint = simulateBattleV2(battle([feinter], [bracer], { seed: "feint-1" }), content);
    expect(feint.events.some((e) => e[1] === "block")).toBe(false);
    const feintHit = hitsOf(feint.events)[0] as HitEvent;
    expect(feintHit[0]).toBe(1);
    expect(feintHit[5]).toBeGreaterThanOrEqual(25);
    expect(feintHit[5]).toBeLessThanOrEqual(28);

    const evader = mon({
      id: "d",
      types: ["feral"],
      techniques: ["t-evade"],
      stats: { ...STATS, vigor: 5000, wits: 100 },
    });
    const evade = simulateBattleV2(battle([attacker], [evader], { seed: "evade" }), content);
    expect(evade.events).toContainEqual([1, "block", 0, 1, 0, "evading"]);
    expect(evade.events).toContainEqual([1, "status", 1, "evading", 0, 5000]);
    expect(at(hitsOf(evade.events), 0)[0]).toBe(2);
  });

  it("redirects a single-target attack to a Covering ally", () => {
    const content = contentWith(move({ id: "t-phys", class: "physical", power: 100 }));
    const attacker = mon({
      id: "a",
      techniques: ["t-phys"],
      stats: { ...STATS, wits: 60 },
    });
    const d1 = mon({
      id: "d1",
      types: ["feral"],
      stats: { ...STATS, vigor: 100, guard: 40, wits: 1 },
    });
    const d2 = mon({
      id: "d2",
      types: ["feral"],
      techniques: ["cover"],
      stats: { ...STATS, vigor: 5000, guard: 40, wits: 80 },
    });
    const result = simulateBattleV2(
      battle([attacker], [d1, d2], {
        seed: "cover-redirect",
        activeD: ["d1", "d2"],
      }),
      content,
    );
    expect(result.events).toContainEqual([1, "cover", 2, 1, 0]);
    const hit = hitsOf(result.events)[0] as HitEvent;
    expect(hit[3]).toBe(2);
    expect(hit[4]).toBe(0);
  });

  it("applies Taunt for 2 turns and stops status techniques while active", () => {
    const content = contentWith(
      move({ id: "t-phys", class: "physical", power: 20 }),
      move({
        id: "t-buff",
        class: "status",
        power: 0,
        target: "SELF",
        effects: [{ kind: "stage", stat: "spark", delta: 1 }],
      }),
    );
    const taunter = mon({
      id: "a",
      techniques: ["taunt"],
      stats: { ...STATS, wits: 100 },
    });
    const target = mon({
      id: "d",
      types: ["feral"],
      techniques: ["t-buff", "t-phys"],
      stats: { ...STATS, vigor: 5000, wits: 20 },
    });
    const result = simulateBattleV2(battle([taunter], [target], { seed: "taunt" }), content);
    expect(result.events).toContainEqual([1, "taunt", 1, 2, 5000]);
    const stageEvents = result.events.filter((e) => e[1] === "stage" && e[2] === 1);
    expect(stageEvents).toEqual([]);
    expect(result.events.some((e) => e[0] === 2 && e[1] === "tech" && e[2] === 1)).toBe(true);
    expect(result.events.some((e) => e[0] === 3 && e[1] === "tech" && e[2] === 1)).toBe(true);
  });

  it("cleanses with Purify and Patch, and restores stamina with Second Wind", () => {
    const content = contentWith(
      move({
        id: "t-double-debuff",
        class: "status",
        power: 0,
        effects: [
          { kind: "status", status: "glitched" },
          { kind: "status", status: "snared" },
        ],
      }),
      move({
        id: "t-double-hit",
        power: 40,
        effects: [
          { kind: "status", status: "glitched" },
          { kind: "status", status: "snared" },
        ],
      }),
    );
    const attacker = mon({
      id: "a",
      types: ["feral"],
      techniques: ["t-double-debuff"],
      stats: { ...STATS, wits: 60 },
    });
    const purifier = mon({
      id: "d",
      types: ["feral"],
      techniques: ["purify"],
      stats: { ...STATS, vigor: 5000, wits: 20 },
    });
    const purify = simulateBattleV2(battle([attacker], [purifier], { seed: "purify" }), content);
    expect(purify.events.filter((e) => e[1] === "status" && e[4] === 0 && e[0] <= 2)).toEqual([
      [2, "status", 1, "glitched", 0, 5000],
      [2, "status", 1, "snared", 0, 5000],
    ]);

    const patcher = mon({
      id: "d",
      types: ["feral"],
      techniques: ["patch"],
      stats: { ...STATS, vigor: 300, wits: 20 },
    });
    const patchAttacker = mon({
      id: "a",
      types: ["feral"],
      techniques: ["t-double-hit"],
      stats: { ...STATS, wits: 60 },
    });
    const patch = simulateBattleV2(battle([patchAttacker], [patcher], { seed: "patch" }), content);
    expect(patch.events.some((e) => e[0] === 2 && e[1] === "heal" && e[2] === 1)).toBe(true);
    expect(patch.events.filter((e) => e[1] === "status" && e[4] === 0 && e[0] === 2)).toEqual([
      [2, "status", 1, "glitched", 0, 300],
    ]);

    const spender = mon({
      id: "a",
      types: ["feral"],
      techniques: ["second-wind", "t-spend"],
      stats: { ...STATS, stamina: 50, wits: 60 },
    });
    const dummy = mon({ id: "d", types: ["feral"], stats: { ...STATS, vigor: 500, wits: 1 } });
    const secondWindContent = contentWith(
      move({ id: "t-spend", power: 150, stamina: 20 }),
      move({
        id: "t-double-debuff",
        class: "status",
        power: 0,
        effects: [
          { kind: "status", status: "glitched" },
          { kind: "status", status: "snared" },
        ],
      }),
      move({
        id: "t-double-hit",
        power: 40,
        effects: [
          { kind: "status", status: "glitched" },
          { kind: "status", status: "snared" },
        ],
      }),
    );
    const secondWind = simulateBattleV2(
      battle([spender], [dummy], { seed: "second-wind" }),
      secondWindContent,
    );
    const sta = secondWind.events.filter((e) => e[1] === "sta" && e[2] === 0) as Array<
      [number, "sta", number, number, number]
    >;
    expect(sta[0]).toEqual([1, "sta", 0, 30, 500]);
    expect(sta.some((e) => e[0] === 2 && e[3] === 50)).toBe(true);
  });

  it("resets stages, weather, terrain, veils and hazards with Still Air", () => {
    const content = contentWith(move({ id: "t-phys", class: "physical", power: 40 }));
    const fieldSetter = mon({
      id: "a",
      types: ["feral"],
      techniques: ["storm-call"],
      stats: { ...STATS, wits: 20 },
    });
    const cleaner = mon({
      id: "d",
      types: ["feral"],
      techniques: ["still-air"],
      stats: { ...STATS, vigor: 5000, wits: 100 },
    });
    const weather = simulateBattleV2(
      battle([fieldSetter], [cleaner], { seed: "still-air-weather" }),
      content,
    );
    expect(weather.events).toContainEqual([1, "weather", "thunderhead", 5]);
    expect(weather.events).toContainEqual([2, "weather", "clear", 0]);
    expect(weather.events).toContainEqual([2, "terrain", "none", 0]);
    expect(weather.events).toContainEqual([2, "reset"]);

    const veiler = mon({
      id: "a",
      types: ["feral"],
      techniques: ["facet-wall"],
      stats: { ...STATS, wits: 20 },
    });
    const veil = simulateBattleV2(battle([veiler], [cleaner], { seed: "still-air-veil" }), content);
    expect(veil.events).toContainEqual([1, "veil", 0, "facet-wall", 4]);
    expect(veil.events).toContainEqual([2, "veil", 0, "facet-wall", 0]);
    expect(veil.events).toContainEqual([2, "reset"]);

    const hazarder = mon({
      id: "a",
      types: ["feral"],
      techniques: ["shardfield"],
      stats: { ...STATS, wits: 20 },
    });
    const hazard = simulateBattleV2(
      battle([hazarder], [cleaner], { seed: "still-air-hazard" }),
      content,
    );
    expect(hazard.events).toContainEqual([1, "hazard", 1, "shardfield", 1]);
    expect(hazard.events).toContainEqual([2, "hazard", 1, "shardfield", 0]);

    const kindler = mon({
      id: "a",
      types: ["feral"],
      techniques: ["kindle"],
      stats: { ...STATS, wits: 20 },
    });
    const stages = simulateBattleV2(
      battle([kindler], [cleaner], { seed: "still-air-stages" }),
      content,
    );
    expect(stages.events).toContainEqual([1, "stage", 0, "spark", 2, 2, 500]);
    expect(stages.events).toContainEqual([2, "stage", 0, "spark", 2, 2, 500]);
    expect(stages.events).toContainEqual([2, "reset"]);
  });

  it("handles multi-hit, drain, recoil, steal-stage and conditional power", () => {
    const content = contentWith(
      move({ id: "t-phys", class: "physical", power: 100 }),
      move({
        id: "t-steal-setup",
        class: "status",
        power: 0,
        target: "SELF",
        effects: [{ kind: "stage", stat: "guard", delta: 2 }],
      }),
      move({
        id: "t-glitch-hit",
        power: 10,
        effects: [{ kind: "status", status: "glitched" }],
      }),
    );
    const thorn = mon({
      id: "a",
      types: ["mire"],
      techniques: ["thorn-barrage"],
      stats: { ...STATS, wits: 60 },
    });
    const barrageDefender = mon({
      id: "d",
      types: ["feral"],
      stats: { ...STATS, vigor: 300, wits: 1 },
    });
    const barrage = simulateBattleV2(
      battle([thorn], [barrageDefender], { seed: "multihit-0" }),
      content,
    );
    const turnOneHits = barrage.events.filter((e) => e[0] === 1 && e[1] === "hit") as HitEvent[];
    expect(turnOneHits).toHaveLength(3);
    for (const hit of turnOneHits) {
      expect(hit[4]).toBe(0);
      expect(hit[7] & HIT_FLAGS.crit).toBe(0);
      expect(hit[5]).toBeGreaterThanOrEqual(15);
      expect(hit[5]).toBeLessThanOrEqual(17);
    }

    const leecher = mon({
      id: "a",
      types: ["mire"],
      techniques: ["leech-mire"],
      stats: { ...STATS, vigor: 500, wits: 60 },
    });
    const hitter = mon({
      id: "d",
      types: ["feral"],
      techniques: ["t-phys"],
      stats: { ...STATS, vigor: 1000, wits: 1 },
    });
    const drain = simulateBattleV2(battle([leecher], [hitter], { seed: "drain-1" }), content);
    const turnOneDefenderHit = drain.events.find(
      (e) => e[0] === 1 && e[1] === "hit" && e[2] === 1 && e[3] === 0,
    ) as HitEvent;
    const leechHit = hitsOf(drain.events).find((e) => e[0] === 2 && e[2] === 0) as HitEvent;
    const healAmount = Math.floor(leechHit[5] / 2);
    expect(drain.events).toContainEqual([
      2,
      "heal",
      0,
      healAmount,
      turnOneDefenderHit[6] + healAmount,
    ]);

    const ram = mon({
      id: "a",
      types: ["mire"],
      techniques: ["golden-ram"],
      stats: { ...STATS, wits: 60 },
    });
    const ramDefender = mon({
      id: "d",
      types: ["feral"],
      stats: { ...STATS, vigor: 500, wits: 1 },
    });
    const recoil = simulateBattleV2(battle([ram], [ramDefender], { seed: "recoil-0" }), content);
    const ramHit = hitsOf(recoil.events)[0] as HitEvent;
    const recoilEvent = recoil.events.find((e) => e[1] === "recoil") as
      | [number, "recoil", number, number, number]
      | undefined;
    expect(recoilEvent?.[3]).toBe(Math.floor(ramHit[5] / 8));
    expect(recoilEvent?.[4]).toBe(500 - (recoilEvent?.[3] as number));

    const haggle = mon({
      id: "a",
      types: ["feral"],
      techniques: ["haggle"],
      stats: { ...STATS, wits: 20 },
    });
    const staged = mon({
      id: "d",
      types: ["feral"],
      techniques: ["t-steal-setup"],
      stats: { ...STATS, vigor: 5000, wits: 100 },
    });
    const steal = simulateBattleV2(battle([haggle], [staged], { seed: "haggle" }), content);
    expect(steal.events).toContainEqual([2, "stage", 1, "guard", -1, 3, 5000]);
    expect(steal.events).toContainEqual([2, "stage", 0, "guard", 1, 1, 500]);

    const conditioned = mon({
      id: "a",
      types: ["mire"],
      techniques: ["t-glitch-hit", "psyche-crush"],
      stats: { ...STATS, wits: 60 },
    });
    const debuffed = mon({
      id: "d",
      types: ["verdant"],
      stats: { ...STATS, vigor: 400, wits: 1 },
    });
    const psyche = simulateBattleV2(
      battle([conditioned], [debuffed], { seed: "psyche-0" }),
      content,
    );
    const psycheHit = hitsOf(psyche.events).find((e) => e[4] === 1) as HitEvent;
    // Turn 1: t-glitch-hit applies Glitched; turn 2: Psyche Crush +30%.
    expect(psycheHit[0]).toBe(2);
    expect(psycheHit[5]).toBeGreaterThanOrEqual(92);
    expect(psycheHit[5]).toBeLessThanOrEqual(103);
  });

  it("keeps replay logs deterministic and includes the new event kinds", () => {
    const content = contentWith(move({ id: "t-phys", class: "physical", power: 40 }));
    const attacker = mon({
      id: "a",
      techniques: ["mudslap", "t-phys"],
      stats: { ...STATS, vigor: 5000, wits: 60 },
    });
    const defender = mon({
      id: "d",
      types: ["feral"],
      techniques: ["bug-out", "t-phys"],
      stats: { ...STATS, vigor: 5000, wits: 40 },
    });
    const input = battle([attacker], [defender], { seed: "determinism" });
    const first = simulateBattleV2(input, content);
    const second = simulateBattleV2(input, content);
    expect(second).toEqual(first);
    const kinds = new Set(first.events.map((event) => event[1]));
    expect(kinds.has("stage")).toBe(true);
    expect(kinds.has("status")).toBe(true);
    const log = toBattleLogV2(input, first);
    expect(log.v).toBe(2);
    expect(log.events).toEqual(first.events);
    expect(log.combatants[0]?.techniques).toEqual(["mudslap", "t-phys"]);
  });
});

describe("battle v2 edge interactions (ADR-0115)", () => {
  it("shocks Soaked targets with Chain Lightning and doubles Storm shock chances in Thunderhead", () => {
    const soak = move({
      id: "t-soak",
      class: "status",
      power: 0,
      effects: [{ kind: "status", status: "soaked" }],
    });
    const clAttacker = mon({
      id: "a",
      types: ["mire"],
      techniques: ["t-soak", "chain-lightning"],
      stats: { ...STATS, wits: 60 },
    });
    const clDefender = mon({
      id: "d",
      types: ["feral"],
      stats: { ...STATS, vigor: 300, wits: 1 },
    });
    const soaked = simulateBattleV2(
      battle([clAttacker], [clDefender], { seed: "chain-0" }),
      contentWith(soak),
    );
    const clHit = hitsOf(soaked.events).find((e) => e[4] === 1) as HitEvent;
    expect(clHit[0]).toBe(2);
    expect(clHit[5]).toBeGreaterThanOrEqual(68);
    expect(clHit[5]).toBeLessThanOrEqual(76);
    expect(soaked.events).toContainEqual([2, "status", 1, "shocked", 2, clHit[6]]);

    const plainAttacker = mon({
      id: "a",
      types: ["mire"],
      techniques: ["chain-lightning"],
      stats: { ...STATS, wits: 60 },
    });
    const plain = simulateBattleV2(
      battle([plainAttacker], [clDefender], { seed: "chain-1" }),
      contentWith(),
    );
    expect(plain.events.some((e) => e[1] === "status" && e[3] === "shocked")).toBe(false);

    const staticMove = move({
      id: "t-static",
      type: "storm",
      power: 10,
      effects: [{ kind: "status", status: "shocked", chance: 50 }],
    });
    const staticAttacker = mon({
      id: "a",
      types: ["feral"],
      techniques: ["t-static"],
      stats: { ...STATS, wits: 60 },
    });
    const bigDefender = mon({
      id: "d",
      types: ["feral"],
      stats: { ...STATS, vigor: 5000, wits: 1 },
    });
    const thunder = simulateBattleV2(
      battle([staticAttacker], [bigDefender], {
        seed: "thunder-shock",
        field: { weather: "thunderhead" },
      }),
      contentWith(staticMove),
    );
    expect(thunder.events.some((e) => e[0] === 1 && e[1] === "status" && e[3] === "shocked")).toBe(
      true,
    );
    let clearShocks = 0;
    for (let i = 0; i < 20; i++) {
      const run = simulateBattleV2(
        battle([staticAttacker], [bigDefender], {
          seed: `thunder-shock-${i}`,
          field: { weather: "clear" },
        }),
        contentWith(staticMove),
      );
      if (run.events.some((e) => e[0] === 1 && e[1] === "status" && e[3] === "shocked")) {
        clearShocks += 1;
      }
    }
    expect(clearShocks).toBeGreaterThan(0);
    expect(clearShocks).toBeLessThan(20);
  });

  it("doubles Avalanche's power when the user was hit earlier in the turn", () => {
    const content = contentWith(move({ id: "t-phys", class: "physical", power: 10 }));
    const attacker = mon({
      id: "a",
      types: ["mire"],
      techniques: ["avalanche"],
      stats: { ...STATS, wits: 20 },
    });
    const defender = mon({
      id: "d",
      types: ["feral"],
      techniques: ["t-phys"],
      stats: { ...STATS, vigor: 500, wits: 100 },
    });
    const result = simulateBattleV2(
      battle([attacker], [defender], { seed: "avalanche-0" }),
      content,
    );
    const avalancheHit = hitsOf(result.events).find((e) => e[2] === 0) as HitEvent;
    expect(avalancheHit[0]).toBe(1);
    expect(avalancheHit[5]).toBeGreaterThanOrEqual(172);
    expect(avalancheHit[5]).toBeLessThanOrEqual(191);
  });

  it("blocks negative statuses with Firewall and Warded", () => {
    const content = contentWith(
      move({
        id: "t-glitch",
        class: "status",
        power: 0,
        effects: [{ kind: "status", status: "glitched" }],
      }),
      move({
        id: "t-ward",
        class: "status",
        power: 0,
        target: "SELF",
        effects: [{ kind: "status", status: "warded" }],
      }),
    );
    const firewallUser = mon({
      id: "a",
      techniques: ["firewall"],
      stats: { ...STATS, wits: 100 },
    });
    const glitcher = mon({
      id: "d",
      types: ["feral"],
      techniques: ["t-glitch"],
      stats: { ...STATS, vigor: 5000, wits: 20 },
    });
    const wall = simulateBattleV2(
      battle([firewallUser], [glitcher], { seed: "firewall" }),
      content,
    );
    expect(wall.events).toContainEqual([1, "veil", 0, "firewall", 3]);
    expect(wall.events.some((e) => e[0] <= 3 && e[1] === "status" && e[3] === "glitched")).toBe(
      false,
    );

    const warded = mon({
      id: "d",
      types: ["feral"],
      techniques: ["t-ward"],
      stats: { ...STATS, vigor: 5000, wits: 100 },
    });
    const attacker = mon({
      id: "a",
      types: ["feral"],
      techniques: ["t-glitch"],
      stats: { ...STATS, wits: 20 },
    });
    const ward = simulateBattleV2(battle([attacker], [warded], { seed: "warded" }), content);
    expect(ward.events).toContainEqual([1, "status", 1, "warded", 3, 5000]);
    expect(ward.events.some((e) => e[1] === "status" && e[3] === "glitched")).toBe(false);
  });

  it("adds +10% accuracy on Glowcave terrain", () => {
    const content = contentWith(move({ id: "t-acc90", power: 10, accuracy: 90 }));
    const attacker = mon({ id: "a", types: ["feral"], techniques: ["t-acc90"] });
    const defender = mon({
      id: "d",
      types: ["feral"],
      stats: { ...STATS, vigor: 5000, wits: 1 },
    });
    let glowMisses = 0;
    let highMisses = 0;
    for (let i = 0; i < 100; i++) {
      const glow = simulateBattleV2(
        battle([attacker], [defender], { seed: `gc-${i}`, field: { biome: "caverns" } }),
        content,
      );
      if (glow.events.some((e) => e[0] === 1 && e[1] === "miss")) {
        glowMisses += 1;
      }
      const high = simulateBattleV2(
        battle([attacker], [defender], { seed: `gc-${i}`, field: { biome: "highlands" } }),
        content,
      );
      if (high.events.some((e) => e[0] === 1 && e[1] === "miss")) {
        highMisses += 1;
      }
    }
    expect(glowMisses).toBeLessThan(highMisses);
    expect(highMisses).toBeGreaterThan(0);
  });

  it("breaks Evading with Feint Strike and expires a timed buff after its turns", () => {
    const swiftEvade = contentWith(
      move({ id: "t-phys", class: "physical", power: 100 }),
      move({
        id: "t-evade",
        class: "status",
        power: 0,
        target: "SELF",
        priority: "swift",
        cooldown: 2,
        effects: [{ kind: "status", status: "evading", turns: 1 }],
      }),
    );
    const feinter = mon({ id: "a", techniques: ["feint-strike"], stats: { ...STATS, wits: 20 } });
    const evader = mon({
      id: "d",
      types: ["feral"],
      techniques: ["t-evade"],
      stats: { ...STATS, vigor: 500, wits: 100 },
    });
    const breakEvade = simulateBattleV2(
      battle([feinter], [evader], { seed: "feint-evade" }),
      swiftEvade,
    );
    expect(breakEvade.events.some((e) => e[1] === "block")).toBe(false);
    expect(breakEvade.events).toContainEqual([1, "status", 1, "evading", 0, 500]);
    expect(hitsOf(breakEvade.events)[0]?.[0]).toBe(1);

    const buffContent = contentWith(
      move({
        id: "t-focus",
        class: "status",
        power: 0,
        target: "SELF",
        effects: [{ kind: "buff", name: "focus", pct: 50, turns: 1, stat: "spark" }],
      }),
      move({ id: "t-hit", power: 100 }),
    );
    const buffer = mon({
      id: "a",
      types: ["feral"],
      techniques: ["t-focus", "t-hit"],
      stats: { ...STATS, wits: 60 },
    });
    const dummy = mon({
      id: "d",
      types: ["feral"],
      stats: { ...STATS, vigor: 5000, wits: 1 },
    });
    const buff = simulateBattleV2(battle([buffer], [dummy], { seed: "buff-expire" }), buffContent);
    expect(buff.events).toContainEqual([1, "buff", 0, "focus", 50, 1]);
    expect(buff.events).toContainEqual([2, "buff", 0, "focus", 0, 0]);
    expect(hitsOf(buff.events)[0]?.[0]).toBe(2);
  });

  it("consumes Focused when the next technique is used, even if it misses", () => {
    const content = contentWith(move({ id: "t-miss", power: 10, accuracy: 50 }));
    const attacker = mon({
      id: "a",
      techniques: ["insight", "t-miss"],
      stats: { ...STATS, wits: 60 },
    });
    const defender = mon({
      id: "d",
      types: ["feral"],
      stats: { ...STATS, vigor: 5000, wits: 1 },
    });
    let found = false;
    for (let i = 0; i < 30 && !found; i++) {
      const run = simulateBattleV2(
        battle([attacker], [defender], { seed: `focus-miss-${i}` }),
        content,
      );
      if (run.events.some((e) => e[0] === 2 && e[1] === "miss")) {
        expect(run.events).toContainEqual([2, "status", 0, "focused", 0, 500]);
        found = true;
      }
    }
    expect(found).toBe(true);
  });
});
