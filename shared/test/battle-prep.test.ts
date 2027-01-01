import { describe, expect, it } from "vitest";
import {
  autoPresetId,
  buildBattlePrep,
  CREATURE_SPECIES,
  defaultLoadout,
  effectiveLoadout,
  maxOrderSlots,
  ORDERS_DATA,
  ordersForPreset,
  PREP_SQUAD_MAX,
  type PrepCreatureInput,
  parseLoadout,
  parseOrders,
  prepPresetOrders,
} from "../src/index";

const SPECIES = [...CREATURE_SPECIES.keys()];
const CREATURE = SPECIES[0] as string;
const OTHER = SPECIES[1] as string;

function creature(overrides: Partial<PrepCreatureInput> = {}): PrepCreatureInput {
  return { id: "c1", speciesId: CREATURE, xp: 0, ...overrides };
}

describe("buildBattlePrep", () => {
  it("lists the order presets first, in catalogue order, resolved for the creature", () => {
    const plan = buildBattlePrep({ squad: [creature()] });
    const c = plan.creatures[0]!;
    expect(c.orders.presets.map((p) => p.id)).toEqual(ORDERS_DATA.presets.map((p) => p.id));
    for (const preset of c.orders.presets) {
      expect(preset.name.length).toBeGreaterThan(0);
      expect(preset.description.length).toBeGreaterThan(0);
      const resolved = ordersForPreset(preset.id, c.loadout, {
        maxRules: maxOrderSlots({ level: c.level, bond: 0 }),
      });
      expect(preset.orders).toEqual(resolved);
      expect(preset.ruleCount).toBe(resolved.rules.length);
    }
    expect(c.orders.presets.filter((p) => p.recommended)).toHaveLength(1);
    expect(c.orders.presets.find((p) => p.recommended)?.id).toBe(autoPresetId(c.loadout));
  });

  it("gives the technique picker type info and marks the equipped techniques", () => {
    const loadout = defaultLoadout(CREATURE);
    const plan = buildBattlePrep({
      squad: [creature({ loadout, level: 12 })],
    });
    const c = plan.creatures[0]!;
    expect(c.loadout).toEqual(loadout);
    expect(c.techniques.length).toBeGreaterThan(loadout.length);
    expect(
      c.techniques
        .filter((t) => t.equipped)
        .map((t) => t.id)
        .sort(),
    ).toEqual([...loadout].sort());
    for (const option of c.techniques) {
      expect(option.typeName.length).toBeGreaterThan(0);
      expect(option.typeColour).toMatch(/^#[0-9a-f]{6}$/i);
      expect(option.line).toContain(option.name);
      expect(option.line).toContain(option.typeName);
    }
    const sameType = c.techniques.filter((t) => t.sameType);
    expect(sameType.length).toBeGreaterThan(0);
    const firstOther = c.techniques.findIndex((t) => !t.equipped && !t.sameType);
    const lastSame = c.techniques.reduce(
      (index, option, at) => (!option.equipped && option.sameType ? at : index),
      -1,
    );
    expect(firstOther).toBeGreaterThan(lastSame);
    expect(c.line).toContain(`L12`);
  });

  it("offers only owned items in the item slot and flags the held one", () => {
    const plan = buildBattlePrep({
      squad: [creature({ heldItem: "berry-pouch" })],
      owned: [
        { itemId: "berry-pouch", quantity: 1 },
        { itemId: "storm-totem", quantity: 2 },
        { itemId: "mire-totem", quantity: 0 },
      ],
    });
    const item = plan.creatures[0]!.item;
    expect(item.equipped).toBe("berry-pouch");
    expect(item.options.map((o) => o.id).sort()).toEqual(["berry-pouch", "storm-totem"]);
    expect(item.options.find((o) => o.id === "berry-pouch")).toMatchObject({
      equipped: true,
      owned: true,
      quantity: 1,
    });
    expect(item.options.find((o) => o.id === "storm-totem")).toMatchObject({
      equipped: false,
      quantity: 2,
    });
    expect(item.note).toBeNull();
  });

  it("keeps a held item the player does not own visible with a note", () => {
    const plan = buildBattlePrep({
      squad: [creature({ heldItem: "storm-totem" })],
      owned: [{ itemId: "berry-pouch", quantity: 1 }],
    });
    const item = plan.creatures[0]!.item;
    expect(item.options[0]).toMatchObject({
      id: "storm-totem",
      equipped: true,
      owned: false,
      quantity: 0,
    });
    expect(item.note).not.toBeNull();
  });

  it("keeps custom orders behind Advanced and flags saved presets as automatic", () => {
    const loadout = defaultLoadout(CREATURE);
    const custom = { rules: [{ do: "brace" as const }] };
    const withCustom = buildBattlePrep({
      squad: [creature({ loadout, level: 20, orders: custom })],
    }).creatures[0]!;
    expect(withCustom.orders.advanced.slots).toBe(maxOrderSlots({ level: 20, bond: 0 }));
    expect(withCustom.orders.advanced.automatic).toBe(false);
    expect(withCustom.orders.advanced.orders.rules).toEqual(custom.rules);
    expect(withCustom.orders.currentPresetId).toBe(autoPresetId(loadout));

    const presetId = autoPresetId(loadout);
    const saved = prepPresetOrders(withCustom, presetId);
    expect(saved).not.toBeNull();
    const withPreset = buildBattlePrep({
      squad: [creature({ loadout, level: 20, orders: saved })],
    }).creatures[0]!;
    expect(withPreset.orders.advanced.automatic).toBe(true);
    expect(withPreset.orders.currentPresetId).toBe(presetId);
  });

  it("derives the level from xp and clamps an explicit level", () => {
    const low = buildBattlePrep({ squad: [creature({ xp: 0 })] }).creatures[0]!;
    expect(low.level).toBe(1);
    const explicit = buildBattlePrep({ squad: [creature({ xp: 0, level: 99 })] }).creatures[0]!;
    expect(explicit.level).toBe(50);
    // The default loadout follows the creature's own level, never the level-10 one.
    expect(low.loadout).toEqual(defaultLoadout(CREATURE, undefined, 1));
    expect(low.loadout).not.toEqual(defaultLoadout(CREATURE));
    const loadout = effectiveLoadout(low.loadout, CREATURE, low.known);
    const plan = buildBattlePrep({ squad: [creature({ loadout })] });
    expect(plan.creatures[0]!.loadout).toEqual(low.loadout);
  });

  it("shows a level-1 creature only moves it knows (loadout is a subset of known)", () => {
    const low = buildBattlePrep({ squad: [creature({ xp: 0 })] }).creatures[0]!;
    expect(low.loadout.length).toBeGreaterThan(0);
    for (const id of low.loadout) {
      expect(low.known).toContain(id);
    }
    // A saved loadout with an unlearned id loses it, never fights with it.
    const stale = buildBattlePrep({
      squad: [creature({ xp: 0, loadout: [defaultLoadout(CREATURE)[0] as string] })],
    }).creatures[0]!;
    for (const id of stale.loadout) {
      expect(stale.known).toContain(id);
    }
  });

  it("suggests up to three available creatures, strongest first, with an active pair", () => {
    const plan = buildBattlePrep({
      squad: [
        creature({ id: "a", speciesId: SPECIES[0]!, level: 5 }),
        creature({ id: "b", speciesId: SPECIES[1]!, level: 30 }),
        creature({ id: "c", speciesId: SPECIES[2]!, level: 12 }),
        creature({
          id: "d",
          speciesId: SPECIES[3]!,
          level: 8,
          available: false,
          unavailableReason: "ko",
        }),
        creature({ id: "e", speciesId: SPECIES[4]!, level: 20 }),
      ],
    });
    expect(plan.suggestedSquad.creatureIds).toHaveLength(PREP_SQUAD_MAX);
    expect(plan.suggestedSquad.creatureIds).toEqual(["b", "e", "c"]);
    expect(plan.suggestedSquad.active).toEqual(["b", "e"]);
    expect(plan.note).toBeNull();
    const resting = plan.creatures.find((c) => c.creatureId === "d")!;
    expect(resting.available).toBe(false);
    expect(resting.unavailableReason).toBe("ko");
  });

  it("explains what to do when no creature can fight", () => {
    const plan = buildBattlePrep({
      squad: [creature({ id: "a", available: false, unavailableReason: "ko" })],
    });
    expect(plan.suggestedSquad.creatureIds).toEqual([]);
    expect(plan.note).toContain("No creature can fight");
  });

  it("carries the defenders' types from their species", () => {
    const plan = buildBattlePrep({
      squad: [creature()],
      defenders: [{ speciesId: SPECIES[1]! }, { speciesId: "unknown-species" }],
    });
    expect(plan.defenders[0]!.types.map((t) => t.id)).toEqual([
      ...(CREATURE_SPECIES.get(SPECIES[1]!)?.types ?? []),
    ]);
    expect(plan.defenders[1]!.types).toEqual([]);
    void OTHER;
  });

  it("accepts the chosen loadout through the existing parser", () => {
    const ids = defaultLoadout(CREATURE).slice(0, 2);
    expect(parseLoadout(ids)).toEqual({ ok: true, loadout: ids });
    expect(parseLoadout([...ids, ...ids])).toEqual({ ok: false });
    expect(parseOrders({ rules: [] }).ok).toBe(true);
  });
});
