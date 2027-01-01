import { computeStats, displayStatsFor, readProgress, xpForLevel } from "@wildweb/shared";
import { describe, expect, it } from "vitest";
import { statPanelModel } from "../src/stat-panel";

describe("stat panel model (ADR-0040)", () => {
  const creature = {
    speciesId: "canopy-howler",
    genes: "0f83ca1",
    temperament: "fierce",
    xp: xpForLevel(12) + 5,
    tp: { bite: 6 },
    tpUnspent: 3,
  };

  it("shows level, XP into the level, temperament and unspent points", () => {
    const model = statPanelModel(creature);
    expect(model).toMatchObject({
      level: 12,
      xpInto: 5,
      temperament: "Fierce",
      temperamentNote: "+Bite −Spark",
      tpUnspent: 3,
    });
    expect(model?.xpNeeded).toBeGreaterThan(0);
  });

  it("lists the seven stats with shared-formula values, gene grades and mood", () => {
    const model = statPanelModel(creature);
    const stats = computeStats({ speciesId: "canopy-howler", ...readProgress(creature) });
    expect(model?.rows.map((r) => r.key)).toEqual([
      "vigor",
      "stamina",
      "bite",
      "guard",
      "spark",
      "ward",
      "wits",
    ]);
    for (const row of model?.rows ?? []) {
      expect(row.value).toBe(stats?.[row.key]);
      expect(row.pct).toBeGreaterThan(0);
      expect(row.pct).toBeLessThanOrEqual(100);
    }
    const byKey = Object.fromEntries((model?.rows ?? []).map((r) => [r.key, r]));
    expect(byKey.vigor).toMatchObject({ gene: 0, grade: "D" });
    expect(byKey.stamina).toMatchObject({ gene: 15, grade: "S" });
    expect(byKey.spark).toMatchObject({ gene: 12, grade: "A", mood: -1 });
    expect(byKey.bite).toMatchObject({ gene: 8, grade: "B", tp: 6, mood: 1 });
  });

  it("reads rows from before migration 0014 as average level-1 creatures, and skips unknown species", () => {
    const model = statPanelModel({ speciesId: "bognewt" });
    expect(model).toMatchObject({ level: 1, temperament: "Steady", temperamentNote: "no lean" });
    expect(model?.rows.every((r) => r.grade === "B")).toBe(true);
    expect(statPanelModel({ speciesId: "from-a-newer-server" })).toBeNull();
  });

  it("is the same view model the hatch card reads (issue #210)", () => {
    // The Hub renders statPanelModel; the hatch card renders displayStatsFor.
    // One source: every displayed field of the two is identical.
    const creatureWithTp = { ...creature, tpUnspent: 4 };
    const hub = statPanelModel(creatureWithTp);
    const hatch = displayStatsFor(creatureWithTp);
    expect(hub).not.toBeNull();
    expect(hub).toEqual(hatch);
    expect(hub?.rows.map((r) => r.value)).toEqual(hatch?.rows.map((r) => r.value));
    expect(hub?.line).toBe(hatch?.line);
    expect(statPanelModel({ speciesId: "not-a-species" })).toEqual(
      displayStatsFor({ speciesId: "not-a-species" }),
    );
  });

  it("shows max level without an XP target at level 50", () => {
    expect(statPanelModel({ ...creature, xp: 10 ** 9 })).toMatchObject({
      level: 50,
      xpNeeded: 0,
    });
  });

  it("leans Vigor/Wits by the genome's size gene, as the server does", () => {
    // At level 50 a 3-point base lean shows in every stat it touches.
    const grown = { ...creature, xp: xpForLevel(50) };
    const plain = statPanelModel(grown);
    const big = statPanelModel({ ...grown, genome: { size: 3 } });
    const value = (m: typeof plain, key: string) => m?.rows.find((r) => r.key === key)?.value ?? 0;
    expect(value(big, "vigor")).toBeGreaterThan(value(plain, "vigor"));
    expect(value(big, "wits")).toBeLessThan(value(plain, "wits"));
    expect(value(big, "bite")).toBe(value(plain, "bite"));
    expect(statPanelModel({ ...grown, genome: { size: 2 } })?.rows).toEqual(plain?.rows);
    expect(statPanelModel({ ...grown, genome: "junk" })?.rows).toEqual(plain?.rows);
  });
});
