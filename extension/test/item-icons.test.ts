import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ITEM_ICON_SIZE, ITEM_ICONS, itemIcon } from "../src/item-icons";

// Held item icons (ADR-0070): one code-drawn 16 px icon per id in
// data/items.json, outlined in tinted darks, shaded, and clearly distinct.

const N = ITEM_ICON_SIZE;
const ids = (
  JSON.parse(readFileSync(new URL("../../data/items.json", import.meta.url), "utf8")) as {
    items: Array<{ id: string }>;
  }
).items.map((item) => item.id);

function colourAt(id: string, x: number, y: number): string | null {
  const icon = ITEM_ICONS[id as keyof typeof ITEM_ICONS];
  const ch = icon.rows[y]?.[x] ?? ".";
  return ch === "." ? null : (icon.palette?.[ch] ?? null);
}

function luminance(hex: string): number {
  const n = Number.parseInt(hex.slice(1), 16);
  return (0.2126 * ((n >> 16) & 255) + 0.7152 * ((n >> 8) & 255) + 0.0722 * (n & 255)) / 255;
}

/** Painted pixels touching transparency or the cell edge: the outline ring. */
function ring(id: string): Set<string> {
  const out = new Set<string>();
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      const colour = colourAt(id, x, y);
      if (!colour) continue;
      const open = [
        [1, 0],
        [-1, 0],
        [0, 1],
        [0, -1],
      ].some(([dx = 0, dy = 0]) => colourAt(id, x + dx, y + dy) === null);
      if (open) out.add(`${x},${y}`);
    }
  }
  return out;
}

describe("held item icons (ADR-0070)", () => {
  it("draws exactly one icon per item id in data/items.json", () => {
    expect(ids.length).toBeGreaterThanOrEqual(31);
    expect(Object.keys(ITEM_ICONS).sort()).toEqual([...ids].sort());
    for (const id of ids) expect(itemIcon(id)).toBe(ITEM_ICONS[id as keyof typeof ITEM_ICONS]);
    expect(itemIcon("no-such-item")).toBeUndefined();
  });

  it("is 16 px, uses only palette colours and keeps paint inside the cell", () => {
    expect(N).toBe(16);
    for (const id of ids) {
      const icon = ITEM_ICONS[id as keyof typeof ITEM_ICONS];
      expect([icon.width, icon.height], id).toEqual([N, N]);
      expect(icon.rows, id).toHaveLength(N);
      for (const row of icon.rows) {
        expect(row, id).toHaveLength(N);
        for (const ch of row) {
          if (ch !== ".") expect(icon.palette?.[ch], `${id} ${ch}`).toMatch(/^#[0-9a-f]{6}$/);
        }
      }
    }
  });

  it("wraps every body in a dark, tinted outline that is never pure black", () => {
    const allOutlines = new Set<string>();
    for (const id of ids) {
      const edge = ring(id);
      const outline = new Set<string>();
      let tinted = false;
      let body = 0;
      for (let y = 0; y < N; y++) {
        for (let x = 0; x < N; x++) {
          const colour = colourAt(id, x, y);
          if (!colour) continue;
          if (edge.has(`${x},${y}`)) {
            outline.add(colour);
            expect(colour, `${id} outline at ${x},${y}`).not.toBe("#000000");
            expect(luminance(colour), `${id} outline at ${x},${y}`).toBeLessThan(0.3);
            const [r, g, b] = [1, 3, 5].map((o) => colour.slice(o, o + 2));
            if (r !== g || g !== b) tinted = true;
          } else {
            body++;
            // Body pixels stay off the edge so the outline always fits.
            expect(x > 0 && y > 0 && x < N - 1 && y < N - 1, `${id} body at ${x},${y}`).toBe(true);
          }
        }
      }
      expect(tinted, `${id} outline tint`).toBe(true);
      for (const colour of outline) allOutlines.add(colour);
      expect(body, `${id} body pixels`).toBeGreaterThanOrEqual(30);
      expect(body, `${id} body pixels`).toBeLessThanOrEqual(N * N - 4 * N);
    }
    // The outline takes its tint from the paint it touches, not one shared dark.
    expect(allOutlines.size).toBeGreaterThanOrEqual(15);
  });

  it("shades each body with at least three tones", () => {
    for (const id of ids) {
      const edge = ring(id);
      const tones = new Set<string>();
      for (let y = 0; y < N; y++) {
        for (let x = 0; x < N; x++) {
          const colour = colourAt(id, x, y);
          if (colour && !edge.has(`${x},${y}`)) tones.add(colour);
        }
      }
      expect(tones.size, id).toBeGreaterThanOrEqual(3);
    }
  });

  it("keeps every pair of icons clearly different", () => {
    for (let i = 0; i < ids.length; i++) {
      for (let j = i + 1; j < ids.length; j++) {
        const a = ids[i] as string;
        const b = ids[j] as string;
        let differ = 0;
        for (let y = 0; y < N; y++) {
          for (let x = 0; x < N; x++) {
            if (colourAt(a, x, y) !== colourAt(b, x, y)) differ++;
          }
        }
        expect(differ, `${a} vs ${b}`).toBeGreaterThanOrEqual(60);
      }
    }
  });
});
