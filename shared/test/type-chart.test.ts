import { describe, expect, it } from "vitest";
import typesJson from "../../data/types.json";
import { simulateBattle } from "../src/battle";
import { BIOMES } from "../src/constants";
import { SPECIES, SPECIES_IDS } from "../src/species";
import {
  type AttackTypeId,
  BP,
  effectiveness,
  effectivenessBp,
  isImmuneToStatus,
  parseTypeChart,
  TYPE_CHART,
  TYPE_IDS,
  type TypeId,
  typeCellBp,
  typeDisplay,
} from "../src/type-chart";

const clone = (): Record<string, unknown> => structuredClone(typesJson) as Record<string, unknown>;
const typeEntry = (raw: Record<string, unknown>, id: TypeId) =>
  (raw.types as Array<Record<string, unknown>>).find((t) => t.id === id) as Record<string, unknown>;

// The chart exactly as printed in the design (rows attack, columns defend):
// 2 = x2, h = x0.5, . = x1. Column order is TYPE_IDS.
const DESIGN_TABLE: Record<TypeId, string> = {
  mire: "h2h....22..h",
  storm: "hh2.h.2...2.",
  gilt: "..hh.h.2.2.2",
  ember: "..2hh.h.2..2",
  crystal: ".2.2h.h..h2.",
  circuit: ".22..h.2hh..",
  tide: "...222hhh...",
  mind: "2hh..2.h.2..",
  verdant: "2...2h2.h.h.",
  feral: "....22.h.hh2",
  gale: "2h.2.....2hh",
  frost: "h..h..2.2.2h",
};

describe("bundled type chart", () => {
  it("has the twelve types, two per biome, in the documented order", () => {
    expect(Object.keys(TYPE_CHART.types).sort()).toEqual([...TYPE_IDS].sort());
    for (const biome of Object.keys(BIOMES)) {
      const ids = TYPE_IDS.filter((id) => TYPE_CHART.types[id].biome === biome);
      expect(ids, biome).toHaveLength(2);
    }
    expect(TYPE_CHART.types.mire.biome).toBe("swamp");
    expect(TYPE_CHART.types.frost.biome).toBe("highlands");
  });

  it("matches the design chart cell for cell", () => {
    const symbols: Record<string, number> = { "2": 2 * BP, h: BP / 2, ".": BP };
    for (const atk of TYPE_IDS) {
      TYPE_IDS.forEach((def, i) => {
        const expected = symbols[DESIGN_TABLE[atk][i] as string];
        expect(typeCellBp(atk, def), `${atk} -> ${def}`).toBe(expected);
      });
    }
  });

  it("is perfectly even: every type is strong vs 3, resisted by 3, weak to 3, resists 3", () => {
    for (const t of TYPE_IDS) {
      const row = TYPE_IDS.map((def) => effectiveness(t, [def]));
      const column = TYPE_IDS.map((atk) => effectiveness(atk, [t]));
      expect(
        row.filter((m) => m === 2),
        `${t} strong vs`,
      ).toHaveLength(3);
      expect(
        row.filter((m) => m === 0.5),
        `${t} resisted by`,
      ).toHaveLength(3);
      expect(
        column.filter((m) => m === 2),
        `${t} weak to`,
      ).toHaveLength(3);
      expect(
        column.filter((m) => m === 0.5),
        `${t} resists`,
      ).toHaveLength(3);
      expect(effectiveness(t, [t]), `${t} resists itself`).toBe(0.5);
    }
  });

  it("has no immunities anywhere", () => {
    const attacks: AttackTypeId[] = [...TYPE_IDS, "plain", "blight"];
    for (const atk of attacks) {
      for (const a of TYPE_IDS) {
        for (const b of [undefined, ...TYPE_IDS]) {
          if (b === a) continue;
          const defenders = b ? [a, b] : [a];
          expect(effectivenessBp(atk, defenders)).toBeGreaterThan(0);
        }
      }
    }
  });

  it("gives every type a distinct signature status it is immune to", () => {
    const signatures = TYPE_IDS.map((t) => TYPE_CHART.types[t].signatureStatus);
    expect(new Set(signatures).size).toBe(12);
    for (const t of TYPE_IDS) {
      expect(isImmuneToStatus([t], TYPE_CHART.types[t].signatureStatus)).toBe(true);
    }
    expect(TYPE_CHART.types.frost.signatureStatus).toBe("chilled");
    expect(isImmuneToStatus(["frost"], "frozen")).toBe(true);
    expect(isImmuneToStatus(["mire"], "shocked")).toBe(false);
    expect(isImmuneToStatus(["mire", "storm"], "shocked")).toBe(true);
  });

  it("gives every type, Plain and Blight a distinct colour and a name", () => {
    const all = [...TYPE_IDS, "plain", "blight"] as const;
    const colours = all.map((id) => typeDisplay(id).colour);
    expect(new Set(colours).size).toBe(all.length);
    expect(typeDisplay("gale")).toEqual({ id: "gale", name: "Gale", colour: expect.any(String) });
    expect(typeDisplay("blight").name).toBe("Blight");
  });
});

describe("effectiveness", () => {
  it("returns single-type multipliers", () => {
    expect(effectiveness("tide", ["ember"])).toBe(2);
    expect(effectiveness("ember", ["tide"])).toBe(0.5);
    expect(effectiveness("storm", ["frost"])).toBe(1);
  });

  it("multiplies dual types and cancels strong + resisted to x1", () => {
    // Tide hits Ember x2 but Verdant resists Tide.
    expect(effectiveness("tide", ["ember", "verdant"])).toBe(1);
    expect(effectiveness("gilt", ["feral", "storm"])).toBe(2);
    expect(effectiveness("tide", ["mind", "storm"])).toBe(0.5);
  });

  it("caps a double weakness at x3", () => {
    // Mire is strong vs both Storm and Mind (2 x 2 = 4, capped).
    expect(effectiveness("mire", ["storm", "mind"])).toBe(3);
    expect(effectivenessBp("mire", ["storm", "mind"])).toBe(30_000);
    expect(effectiveness("tide", ["crystal", "circuit"])).toBe(3);
  });

  it("floors a double resistance at x0.33", () => {
    // Mire and Frost both resist Mire (0.5 x 0.5 = 0.25, floored).
    expect(effectiveness("mire", ["mire", "frost"])).toBe(0.33);
    expect(effectivenessBp("mire", ["mire", "frost"])).toBe(3_300);
  });

  it("is the same for either order of a dual type", () => {
    for (const atk of TYPE_IDS) {
      for (const a of TYPE_IDS) {
        for (const b of TYPE_IDS) {
          if (a === b) continue;
          expect(effectivenessBp(atk, [a, b])).toBe(effectivenessBp(atk, [b, a]));
        }
      }
    }
  });

  it("keeps every result within [x0.33, x3]", () => {
    for (const atk of TYPE_IDS) {
      for (const a of TYPE_IDS) {
        for (const b of TYPE_IDS) {
          if (a === b) continue;
          const m = effectiveness(atk, [a, b]);
          expect(m).toBeGreaterThanOrEqual(0.33);
          expect(m).toBeLessThanOrEqual(3);
        }
      }
    }
  });

  it("treats Plain as typeless and Blight as x1.25 both ways", () => {
    for (const t of TYPE_IDS) {
      expect(effectiveness("plain", [t])).toBe(1);
      expect(effectiveness("blight", [t])).toBe(1.25);
      expect(effectiveness(t, ["blight"])).toBe(1.25);
    }
    expect(effectiveness("plain", ["blight"])).toBe(1.25);
    expect(effectiveness("blight", ["blight"])).toBe(1.25);
    // A titan's corrupted phase keeps its own type plus Blight.
    expect(effectiveness("tide", ["ember", "blight"])).toBe(2.5);
    expect(effectiveness("ember", ["tide", "blight"])).toBe(0.625);
  });

  it("rejects malformed defender lists", () => {
    expect(() => effectiveness("mire", [])).toThrow(RangeError);
    expect(() => effectiveness("mire", ["storm", "storm"])).toThrow(RangeError);
    expect(() =>
      effectiveness("mire", ["storm", "tide", "gale"] as unknown as ["storm", "tide"]),
    ).toThrow(RangeError);
  });
});

describe("parseTypeChart validation", () => {
  it("accepts the bundled file", () => {
    expect(parseTypeChart(clone()).types.tide.strong).toEqual(TYPE_CHART.types.tide.strong);
  });

  const cases: Array<[string, (raw: Record<string, unknown>) => void, RegExp]> = [
    ["non-object root", () => {}, /root/],
    [
      "missing type",
      (raw) => {
        raw.types = (raw.types as Array<{ id: string }>).filter((t) => t.id !== "frost");
      },
      /frost is missing/,
    ],
    [
      "unknown type id",
      (raw) => {
        typeEntry(raw, "mire").id = "sludge";
      },
      /not a known type id/,
    ],
    [
      "duplicate type",
      (raw) => {
        typeEntry(raw, "storm").id = "mire";
      },
      /duplicated/,
    ],
    [
      "strong list of two",
      (raw) => {
        typeEntry(raw, "mire").strong = ["storm", "mind"];
      },
      /exactly 3/,
    ],
    [
      "strong and resisted overlap",
      (raw) => {
        typeEntry(raw, "mire").resisted = ["mire", "storm", "frost"];
      },
      /both strong and resisted/,
    ],
    [
      "type that does not resist itself",
      (raw) => {
        typeEntry(raw, "mire").resisted = ["gilt", "frost", "tide"];
      },
      /resist itself/,
    ],
    [
      "broken symmetry",
      (raw) => {
        // Mire now hits Gale instead of Mind: Mind is weak to 2, Gale to 4.
        typeEntry(raw, "mire").strong = ["verdant", "storm", "gale"];
      },
      /weak to/,
    ],
    [
      "unknown biome",
      (raw) => {
        typeEntry(raw, "gale").biome = "tundra";
      },
      /biome/,
    ],
    [
      "three types in one biome",
      (raw) => {
        typeEntry(raw, "gale").biome = "swamp";
      },
      /exactly 2 types/,
    ],
    [
      "bad colour",
      (raw) => {
        typeEntry(raw, "tide").colour = "blue";
      },
      /colour/,
    ],
    [
      "shared colour",
      (raw) => {
        typeEntry(raw, "tide").colour = typeEntry(raw, "mind").colour;
      },
      /used by another type/,
    ],
    [
      "unknown status",
      (raw) => {
        typeEntry(raw, "tide").signatureStatus = "damp";
      },
      /signatureStatus is unknown/,
    ],
    [
      "not immune to own signature status",
      (raw) => {
        typeEntry(raw, "tide").statusImmunities = ["poisoned"];
      },
      /immune to its signature status/,
    ],
    [
      "shared signature status",
      (raw) => {
        const tide = typeEntry(raw, "tide");
        tide.signatureStatus = "poisoned";
        tide.statusImmunities = ["poisoned"];
      },
      /own signature status/,
    ],
    [
      "x3 cap above a double weakness",
      (raw) => {
        (raw.multipliers as Record<string, number>).dualCapHigh = 5;
      },
      /dual caps/,
    ],
    [
      "neutral other than 1",
      (raw) => {
        (raw.multipliers as Record<string, number>).neutral = 1.1;
      },
      /neutral must be 1/,
    ],
    [
      "missing blight",
      (raw) => {
        delete raw.blight;
      },
      /blight/,
    ],
  ];

  for (const [name, mutate, message] of cases) {
    it(`rejects ${name}`, () => {
      if (name === "non-object root") {
        expect(() => parseTypeChart([])).toThrow(message);
        return;
      }
      const raw = clone();
      mutate(raw);
      expect(() => parseTypeChart(raw)).toThrow(message);
    });
  }
});

describe("species typing", () => {
  it("gives every species one or two distinct types with the primary from its native biome", () => {
    for (const id of SPECIES_IDS) {
      const { types, nativeBiome } = SPECIES[id];
      expect(types.length === 1 || types.length === 2, id).toBe(true);
      expect(new Set(types).size, id).toBe(types.length);
      expect(TYPE_CHART.types[types[0]].biome, `${id} primary type`).toBe(nativeBiome);
    }
  });

  it("uses the curated launch typings from the design", () => {
    expect(SPECIES.bognewt.types).toEqual(["mire"]);
    expect(SPECIES["gilded-magpie"].types).toEqual(["gilt", "gale"]);
    expect(SPECIES.glowmoth.types).toEqual(["crystal"]);
    expect(SPECIES["reef-puffer"].types).toEqual(["tide"]);
    expect(SPECIES["canopy-howler"].types).toEqual(["feral", "verdant"]);
    expect(SPECIES["highland-ibex"].types).toEqual(["frost"]);
  });

  it("leaves the v1 battle sim untouched: species with equal stats fight identically whatever their types", () => {
    // Reef Puffer (Tide) and Glowmoth (Crystal) differ only in species and type here.
    const stats = { vigor: 5, bite: 5, guard: 5, wits: 5 };
    const run = (attacker: "reef-puffer" | "glowmoth") =>
      simulateBattle({
        seed: "types-frozen-v1",
        denBiome: "swamp",
        attackers: [{ creatureId: "a", speciesId: attacker, stats }],
        defenders: [{ creatureId: "d", speciesId: "gilded-magpie", stats }],
      });
    expect(run("reef-puffer")).toEqual(run("glowmoth"));
  });
});
