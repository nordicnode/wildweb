import { computeStats, readProgress, xpForLevel } from "@wildweb/shared";
import { describe, expect, it } from "vitest";
import type { Creature } from "../src/api";
import { revealStatsList } from "../src/hatch-stats";
import { renderStatPanel, statPanelModel } from "../src/stat-panel";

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

  it("draws the same seven rows in the Hub panel and the hatch card (issue #210)", () => {
    // Both screens are rendered for the same creature: the Hub's stat panel and
    // the hatch reveal list. On main before this change the reveal showed the
    // legacy four stats while the panel showed the seven battle-v2 ones.
    const fakeDoc = fakeDocument();
    const original = globalThis.document;
    (globalThis as unknown as { document: unknown }).document = fakeDoc;
    try {
      const model = statPanelModel(creature);
      expect(model).not.toBeNull();
      const panel = renderStatPanel(model as NonNullable<typeof model>) as unknown as FakeNode;
      const rows = childByClass(panel, "stat-rows").children.map((li) => ({
        name: childByClass(li, "stat-name").textContent,
        value: Number(childByClass(li, "stat-value").textContent),
      }));
      const hatchRows = (
        revealStatsList(creature as unknown as Creature) as unknown as FakeNode
      ).children.map((li) => {
        const [name, value] = li.textContent.split(": ");
        return { name, value: Number(value) };
      });
      expect(rows).toHaveLength(7);
      expect(rows.map((r) => r.name)).toEqual([
        "Vigor",
        "Stamina",
        "Bite",
        "Guard",
        "Spark",
        "Ward",
        "Wits",
      ]);
      expect(hatchRows).toEqual(rows);
    } finally {
      (globalThis as unknown as { document: unknown }).document = original;
    }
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

// A minimal stand-in for the DOM, since the extension tests run without jsdom:
// both renderers only create elements, set text and append children.
interface FakeNode {
  className: string;
  textContent: string;
  dataset: Record<string, string>;
  style: Record<string, string>;
  children: FakeNode[];
  title: string;
  type: string;
  disabled: boolean;
  append(...nodes: FakeNode[]): void;
  setAttribute(name: string, value: string): void;
  addEventListener(): void;
}

function fakeDocument(): { createElement: (tag: string) => FakeNode } {
  return {
    createElement: () => {
      const node: FakeNode = {
        className: "",
        textContent: "",
        dataset: {},
        style: {},
        children: [],
        title: "",
        type: "",
        disabled: false,
        append(...nodes: FakeNode[]) {
          node.children.push(...nodes);
        },
        setAttribute() {},
        addEventListener() {},
      };
      return node;
    },
  };
}

function childByClass(parent: FakeNode, className: string): FakeNode {
  const found = parent.children.find((child) => child.className === className);
  if (!found) {
    throw new Error(`no child with class ${className}`);
  }
  return found;
}
