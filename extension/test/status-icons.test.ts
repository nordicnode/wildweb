import { readFileSync } from "node:fs";
import { STATUS_IDS, type StatusId } from "@wildweb/shared";
import { describe, expect, it } from "vitest";
import { STATUS_ICON_SIZE, STATUS_ICONS, statusIcon } from "../src/status-icons";

const N = STATUS_ICON_SIZE;
const OUTLINE = "#1a1626";

function colourAt(id: StatusId, x: number, y: number): string | null {
  const icon = STATUS_ICONS[id];
  const ch = icon.rows[y]?.[x] ?? ".";
  return ch === "." ? null : (icon.palette?.[ch] ?? null);
}

describe("battle status icons (ADR-0065)", () => {
  it("draws exactly one icon per status id in shared and data/statuses.json", () => {
    expect(Object.keys(STATUS_ICONS).sort()).toEqual([...STATUS_IDS].sort());
    const data = JSON.parse(
      readFileSync(new URL("../../data/statuses.json", import.meta.url), "utf8"),
    ) as { statuses: Array<{ id: string }> };
    expect(data.statuses.map((s) => s.id).sort()).toEqual([...STATUS_IDS].sort());
    for (const id of STATUS_IDS) expect(statusIcon(id)).toBe(STATUS_ICONS[id]);
  });

  it("matches the 16 px type icon size and uses only palette colours", () => {
    expect(N).toBe(16);
    for (const id of STATUS_IDS) {
      const icon = STATUS_ICONS[id];
      expect([icon.width, icon.height], id).toEqual([N, N]);
      expect(icon.rows, id).toHaveLength(N);
      for (const row of icon.rows) {
        expect(row, id).toHaveLength(N);
        for (const ch of row) {
          if (ch !== ".")
            expect(icon.palette?.[ch], `${id} colour ${ch}`).toMatch(/^#[0-9a-f]{6}$/);
        }
      }
    }
  });

  it("has a solid body inside the outline, wrapped in the shared outline colour", () => {
    for (const id of STATUS_IDS) {
      let body = 0;
      for (let y = 0; y < N; y++) {
        for (let x = 0; x < N; x++) {
          const colour = colourAt(id, x, y);
          if (!colour || colour === OUTLINE) continue;
          body++;
          // Body pixels stay off the edge so the outline always fits.
          expect(x > 0 && y > 0 && x < N - 1 && y < N - 1, `${id} body at ${x},${y}`).toBe(true);
          // Every body pixel's open neighbours are outline, never bare.
          for (const [dx, dy] of [
            [1, 0],
            [-1, 0],
            [0, 1],
            [0, -1],
          ] as const) {
            expect(colourAt(id, x + dx, y + dy), `${id} unoutlined at ${x},${y}`).not.toBeNull();
          }
        }
      }
      expect(body, `${id} body pixels`).toBeGreaterThanOrEqual(30);
      expect(body, `${id} body pixels`).toBeLessThanOrEqual(N * N - 4 * N);
    }
  });

  it("uses at least three body tones so nothing reads as a flat blob", () => {
    for (const id of STATUS_IDS) {
      const colours = new Set(Object.values(STATUS_ICONS[id].palette ?? {}));
      colours.delete(OUTLINE);
      expect(colours.size, id).toBeGreaterThanOrEqual(3);
    }
  });

  it("keeps every pair of icons clearly different", () => {
    for (let i = 0; i < STATUS_IDS.length; i++) {
      for (let j = i + 1; j < STATUS_IDS.length; j++) {
        const a = STATUS_IDS[i] as StatusId;
        const b = STATUS_IDS[j] as StatusId;
        let differ = 0;
        let shape = 0;
        for (let y = 0; y < N; y++) {
          for (let x = 0; x < N; x++) {
            const ca = colourAt(a, x, y);
            const cb = colourAt(b, x, y);
            if (ca !== cb) differ++;
            if ((ca === null) !== (cb === null)) shape++;
          }
        }
        expect(differ, `${a} vs ${b}`).toBeGreaterThanOrEqual(60);
        expect(shape, `${a} vs ${b} silhouette`).toBeGreaterThanOrEqual(8);
      }
    }
  });
});
