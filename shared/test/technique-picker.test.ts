import { describe, expect, it } from "vitest";
import {
  buildTechniquePicker,
  TECHNIQUES,
  TYPE_CHART,
  TYPE_IDS,
  type TypeId,
  techniquePickerCounts,
} from "../src/index";

function strongAgainst(defender: TypeId): TypeId {
  const found = TYPE_IDS.find((type) => TYPE_CHART.types[type].strong.includes(defender));
  if (!found) {
    throw new Error(`no type is strong against ${defender}`);
  }
  return found;
}

function resistedBy(defender: TypeId): TypeId {
  const found = TYPE_IDS.find((type) => TYPE_CHART.types[type].resisted.includes(defender));
  if (!found) {
    throw new Error(`nothing resists ${defender}`);
  }
  return found;
}

describe("buildTechniquePicker (ADR-0400)", () => {
  it("has exactly one row per launch technique, with type, cost and power", () => {
    const rows = buildTechniquePicker();
    expect(rows).toHaveLength(TECHNIQUES.length);
    expect(new Set(rows.map((row) => row.id)).size).toBe(TECHNIQUES.length);
    for (const row of rows) {
      const tech = TECHNIQUES.find((t) => t.id === row.id);
      expect(tech).toBeDefined();
      expect(row.stamina).toBe(tech?.stamina);
      expect(row.power).toBe(tech?.power);
      expect(row.typeName.length).toBeGreaterThan(0);
      expect(row.typeColour).toMatch(/^#[0-9a-f]{6}$/i);
      expect(row.line).toContain(row.name);
      expect(row.line).toContain(`${row.stamina} STA`);
      expect(row.equipped).toBe(false);
      expect(row.vsTarget).toBeNull();
    }
  });

  it("marks same-type techniques and puts the equipped ones first", () => {
    const rows = buildTechniquePicker({ types: ["mire"], loadout: ["mudslap"] });
    expect(rows[0]?.id).toBe("mudslap");
    expect(rows[0]?.equipped).toBe(true);
    expect(rows[0]?.sameType).toBe(true);
    expect(rows[0]?.whyGood.join(" ")).toContain("Same type");
    const plain = rows.find((row) => row.typeId === "plain");
    expect(plain?.sameType).toBe(false);
  });

  it("rates effectiveness against a known target and says why", () => {
    const strong = strongAgainst("crystal");
    const weak = resistedBy("crystal");
    const rows = buildTechniquePicker({ targetTypes: ["crystal"] });
    const strongRow = rows.find((row) => row.typeId === strong);
    expect(strongRow?.vsTarget).toBe("strong");
    expect(strongRow?.vsTargetBp).toBeGreaterThan(10_000);
    expect(strongRow?.whyGood.join(" ")).toContain("Super effective");
    const weakRow = rows.find((row) => row.typeId === weak);
    expect(weakRow?.vsTarget).toBe("weak");
    expect(weakRow?.whyBad.join(" ")).toContain("They resist it");
  });

  it("explains a status move: useful, no damage", () => {
    const statusRow = buildTechniquePicker().find((row) => row.klass === "status");
    expect(statusRow).toBeDefined();
    expect(statusRow?.whyBad).toContain("Deals no damage.");
    expect(statusRow?.whyGood.length).toBeGreaterThan(0);
    expect(statusRow?.verdict).not.toBe("poor");
  });

  it("flags slow-to-reuse, expensive and recoil techniques", () => {
    const rows = buildTechniquePicker();
    const cooldown = rows.find((row) => row.cooldown > 0);
    expect(cooldown?.whyBad.join(" ")).toContain("between uses");
    const expensive = rows.find((row) => row.stamina >= 12);
    expect(expensive?.whyBad.join(" ")).toContain("Costs a lot of stamina");
    const recoil = rows.find((row) => row.whyBad.includes("Hurts the user too (recoil)."));
    expect(recoil).toBeDefined();
  });

  it("orders good picks before mixed and poor ones, and counts them", () => {
    const rows = buildTechniquePicker({ types: ["mire"], targetTypes: ["gilt"] });
    const rank = { good: 0, mixed: 1, poor: 2 } as const;
    for (let i = 1; i < rows.length; i++) {
      const prev = rows[i - 1];
      const current = rows[i];
      if (!prev || !current || prev.equipped !== current.equipped) {
        continue;
      }
      expect(rank[prev.verdict]).toBeLessThanOrEqual(rank[current.verdict]);
    }
    const counts = techniquePickerCounts(rows);
    expect(counts.good + counts.mixed + counts.poor).toBe(rows.length);
    expect(counts.poor).toBeGreaterThan(0);
  });
});
