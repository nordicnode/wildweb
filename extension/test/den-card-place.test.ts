import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { denCardPlacement } from "../src/hub/den-card";

// Board task #124 (ADR-0610): the den card must stay fully on the map at
// narrow widths. Below 560px it docks as a bottom sheet; at 560px and up it
// sits beside the den, clamped inside the map, and a tall card (formation
// picker + battle replay) scrolls instead of running off the bottom.
const css = readFileSync(new URL("../src/hub/hub.css", import.meta.url), "utf8");

function expectInside(
  p: ReturnType<typeof denCardPlacement>,
  bounds: { width: number; height: number },
  cardHeight: number,
) {
  const shown = Math.min(cardHeight, p.maxHeight);
  expect(p.left).toBeGreaterThanOrEqual(12);
  expect(p.left + p.width).toBeLessThanOrEqual(bounds.width - 12);
  expect(p.top).toBeGreaterThanOrEqual(0);
  expect(p.top + shown).toBeLessThanOrEqual(bounds.height - 12);
}

describe("den card placement at narrow widths (task #124)", () => {
  it("docks as a bottom sheet at 360 and 400, wherever the den is tapped", () => {
    for (const width of [360, 400]) {
      const bounds = { width, height: 760 };
      for (const x of [20, width / 2, width - 20]) {
        const p = denCardPlacement(x, 300, bounds, 420);
        expect(p.sheet).toBe(true);
        expect(p.flip).toBe(false);
        expect(p.left).toBe(12);
        expect(p.width).toBe(width - 24);
        // Docked to the bottom edge, fully visible.
        expect(p.top + 420).toBe(bounds.height - 12);
        expectInside(p, bounds, 420);
      }
    }
  });

  it("sheets below 560 and clamps beside the den at 560", () => {
    expect(denCardPlacement(280, 300, { width: 559, height: 760 }, 420).sheet).toBe(true);
    const bounds = { width: 560, height: 760 };
    for (const x of [20, 280, 540]) {
      const p = denCardPlacement(x, 300, bounds, 420);
      expect(p.sheet).toBe(false);
      expect(p.width).toBe(360);
      expectInside(p, bounds, 420);
    }
    // The old bug: a centre tap at this width flipped to a negative left.
    expect(denCardPlacement(280, 300, bounds, 420).left).toBe(12);
  });

  it("keeps the wide layout at Hub 1366: right of the den, flipped near the right edge", () => {
    const bounds = { width: 1366, height: 768 };
    const left = denCardPlacement(20, 384, bounds, 420);
    expect(left).toMatchObject({ sheet: false, flip: false, left: 60, width: 360 });
    const centre = denCardPlacement(683, 384, bounds, 420);
    expect(centre).toMatchObject({ sheet: false, flip: false, left: 723, width: 360 });
    const right = denCardPlacement(1300, 384, bounds, 420);
    expect(right).toMatchObject({ sheet: false, flip: true, left: 900, width: 360 });
    for (const p of [left, centre, right]) expectInside(p, bounds, 420);
  });

  it("caps a tall card to the map height so the picker and replay scroll inside it", () => {
    for (const bounds of [
      { width: 360, height: 760 },
      { width: 560, height: 760 },
      { width: 1366, height: 768 },
    ]) {
      const p = denCardPlacement(bounds.width / 2, bounds.height - 20, bounds, 2000);
      expect(p.maxHeight).toBe(bounds.height - 72);
      expect(p.top).toBe(60);
      expectInside(p, bounds, 2000);
    }
  });

  it("clamps the top for dens tapped at the very top and bottom", () => {
    const bounds = { width: 1366, height: 768 };
    expect(denCardPlacement(683, 0, bounds, 420).top).toBe(60);
    expect(denCardPlacement(683, 768, bounds, 420).top).toBe(768 - 12 - 420);
  });
});

describe("den card narrow CSS (task #124)", () => {
  it("shrinks the width, caps the height and scrolls the card itself", () => {
    const rule =
      [...css.matchAll(/\n\.den-card \{([^}]*)\}/g)]
        .map((m) => m[1] ?? "")
        .find((body) => body.includes("position: absolute")) ?? "";
    expect(rule).toContain("width: min(360px, calc(100% - 24px))");
    expect(rule).toContain("max-height: calc(100% - 72px)");
    expect(rule).toContain("overflow-y: auto");
  });

  it("docks the card as a bottom sheet below 560px, tail hidden", () => {
    expect(css).toMatch(
      /@media \(max-width: 559px\) \{[^}]*\.den-card \{[^}]*width: calc\(100% - 24px\)/s,
    );
    expect(css).toMatch(/\.den-card\.sheet \{[^}]*width: calc\(100% - 24px\)/s);
    expect(css).toMatch(/\.den-card\.sheet \.tail \{[^}]*display: none/s);
  });
});
