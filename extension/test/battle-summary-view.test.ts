import { describe, expect, it } from "vitest";
import { battleSummaryLines, renderBattleSummary } from "../src/battle-summary-view";

interface FakeNode {
  className: string;
  textContent: string;
  dataset: Record<string, string>;
  children: FakeNode[];
  append(...nodes: FakeNode[]): void;
}

function fakeDocument(): { createElement: (tag: string) => FakeNode } {
  return {
    createElement: () => {
      const node: FakeNode = {
        className: "",
        textContent: "",
        dataset: {},
        children: [],
        append(...nodes: FakeNode[]) {
          node.children.push(...nodes);
        },
      };
      return node;
    },
  };
}

describe("battle summary lines (ADR-0172, ADR-0560)", () => {
  it("keeps up to three plain lines and drops blanks and junk", () => {
    expect(battleSummaryLines(["a", "b", "c", "d"])).toEqual(["a", "b", "c"]);
    expect(battleSummaryLines([" a ", "", "  "])).toEqual([" a "]);
    expect(battleSummaryLines(null)).toEqual([]);
    expect(battleSummaryLines(undefined)).toEqual([]);
  });

  it("renders the lines under the result, and nothing when summary is null", () => {
    const original = globalThis.document;
    (globalThis as unknown as { document: unknown }).document = fakeDocument();
    try {
      const box = renderBattleSummary(
        ["Biggest hit: yours dealt 18.", "Type edge: Crystal landed x2."],
        "row note",
      ) as unknown as FakeNode;
      expect(box.className).toBe("battle-summary");
      expect(box.dataset.battleSummary).toBe("2");
      expect(box.children.map((p) => p.textContent)).toEqual([
        "Biggest hit: yours dealt 18.",
        "Type edge: Crystal landed x2.",
      ]);
      expect(box.children.every((p) => p.className === "row note")).toBe(true);
      // Null summary (v1 / older server): no block, the text log stays.
      expect(renderBattleSummary(null)).toBeNull();
      expect(renderBattleSummary([])).toBeNull();
    } finally {
      (globalThis as unknown as { document: unknown }).document = original;
    }
  });
});
