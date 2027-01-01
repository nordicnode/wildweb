import { describe, expect, it } from "vitest";
import {
  bondCardLine,
  bondHowTo,
  bondTierPips,
  namedTitle,
  nicknameRowState,
  renderBondRow,
} from "../src/bond-view";

describe("creature card bond text (ADR-0175)", () => {
  it("shows the bond, its tier and what is left to the next one", () => {
    expect(bondCardLine({ bond: 0 })).toBe("Bond 0 · New companion (10 to Warming up)");
    expect(bondCardLine({ bond: 34 })).toBe("Bond 34 · Trusted (26 to Devoted)");
    expect(bondCardLine({ bond: 100 })).toBe("Bond 100 · Inseparable");
    expect(bondCardLine({})).toBe("Bond 0 · New companion (10 to Warming up)");
  });

  it("prefers the nickname over the species name, and falls back when it is empty", () => {
    expect(namedTitle({ nickname: "Pip" }, "Bognewt")).toBe("Pip");
    expect(namedTitle({ nickname: "   " }, "Bognewt")).toBe("Bognewt");
    expect(namedTitle({ nickname: null }, "Bognewt")).toBe("Bognewt");
    expect(namedTitle({}, "Bognewt")).toBe("Bognewt");
  });

  it("lights one pip per tier reached, 0 to 4", () => {
    expect(bondTierPips({ bond: 0 })).toBe(0);
    expect(bondTierPips({ bond: 9 })).toBe(0);
    expect(bondTierPips({ bond: 10 })).toBe(1);
    expect(bondTierPips({ bond: 34 })).toBe(2);
    expect(bondTierPips({ bond: 60 })).toBe(3);
    expect(bondTierPips({ bond: 100 })).toBe(4);
    expect(bondTierPips({})).toBe(0);
  });

  it("locks naming before Trusted and offers Name/Rename from 30", () => {
    expect(nicknameRowState({ bond: 8 })).toEqual({
      allowed: false,
      remaining: 22,
      actionLabel: "Name",
      lockedText: "A name unlocks at Trusted (22 more bond).",
    });
    expect(nicknameRowState({ bond: 30 })).toMatchObject({
      allowed: true,
      remaining: 0,
      actionLabel: "Name",
      lockedText: null,
    });
    expect(nicknameRowState({ bond: 67, nickname: "Pip" }).actionLabel).toBe("Rename");
  });

  it("renders the bond line with five tier pips", () => {
    const original = globalThis.document;
    (globalThis as unknown as { document: unknown }).document = fakeDocument();
    try {
      const row = renderBondRow({ bond: 34 }) as unknown as FakeNode;
      expect(row.className).toBe("bond-row");
      expect(row.dataset.bond).toBe("34");
      const [line, pips] = row.children;
      expect(line?.textContent).toBe("Bond 34 · Trusted (26 to Devoted)");
      expect(pips?.dataset.bondPips).toBe("2");
      expect(pips?.children.map((pip) => pip.className)).toEqual([
        "pip on",
        "pip on",
        "pip on",
        "pip",
        "pip",
      ]);
      const fresh = renderBondRow({}) as unknown as FakeNode;
      expect(fresh.children[1]?.children.map((pip) => pip.className)).toEqual([
        "pip on",
        "pip",
        "pip",
        "pip",
        "pip",
      ]);
    } finally {
      (globalThis as unknown as { document: unknown }).document = original;
    }
  });

  it("explains in plain words how bond grows", () => {
    expect(bondHowTo()).toContain("guard a den together");
    expect(bondHowTo()).toContain("never drops below");
  });
});

interface FakeNode {
  className: string;
  textContent: string;
  dataset: Record<string, string>;
  children: FakeNode[];
  append(...nodes: FakeNode[]): void;
  setAttribute(name: string, value: string): void;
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
        setAttribute() {},
      };
      return node;
    },
  };
}
