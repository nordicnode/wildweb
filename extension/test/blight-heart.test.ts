import { describe, expect, it } from "vitest";
import {
  HEART_BAR,
  HEART_SIZE,
  type HeartArt,
  type HeartLook,
  heartArt,
  heartGlow,
  heartHoverText,
} from "../src/hub/atlas/blight-heart";
import { ART_PX } from "../src/hub/atlas/lod";

// Blight Heart map art (ADR-0079).
function opaque(a: HeartArt): { x: number; y: number; r: number; g: number; b: number }[] {
  const out = [];
  for (let y = 0; y < a.h; y++)
    for (let x = 0; x < a.w; x++) {
      const i = (y * a.w + x) * 4;
      if ((a.data[i + 3] ?? 0) > 0)
        out.push({ x, y, r: a.data[i] ?? 0, g: a.data[i + 1] ?? 0, b: a.data[i + 2] ?? 0 });
    }
  return out;
}
const looks: HeartLook[] = ["close", "region", "world"];

describe("Blight Heart art (ADR-0079)", () => {
  it("bakes every look at its size, deterministically, anchored on the ground", () => {
    for (const look of looks)
      for (const broken of [false, true]) {
        const a = heartArt(look, broken);
        expect([a.w, a.h]).toEqual([HEART_SIZE[look].w, HEART_SIZE[look].h]);
        expect(a.data.length).toBe(a.w * a.h * 4);
        expect(Array.from(heartArt(look, broken).data)).toEqual(Array.from(a.data));
        expect(a.anchorX).toBeGreaterThan(a.w * 0.3);
        expect(a.anchorX).toBeLessThan(a.w * 0.7);
        expect(a.anchorY).toBeGreaterThan(a.h * 0.75);
        expect(opaque(a).length).toBeGreaterThan(a.w * a.h * 0.25);
      }
  });

  it("stands at tree scale in the Close view: at most 1.5 tiles tall", () => {
    for (const broken of [false, true]) {
      const px = opaque(heartArt("close", broken));
      const top = Math.min(...px.map((p) => p.y));
      const bottom = Math.max(...px.map((p) => p.y));
      const tiles = (bottom - top + 1) / ART_PX[2];
      expect(tiles).toBeLessThanOrEqual(1.5);
      expect(tiles).toBeGreaterThan(0.6);
    }
  });

  it("uses tinted outlines, never pure black", () => {
    for (const look of looks)
      for (const broken of [false, true])
        for (const p of opaque(heartArt(look, broken))) expect(p.r + p.g + p.b).toBeGreaterThan(0);
  });

  it("glows magenta when alive and goes grey when broken", () => {
    const magenta = (p: { r: number; g: number; b: number }) => p.r > 200 && p.b > 150 && p.g < 140;
    for (const look of looks) {
      expect(opaque(heartArt(look, false)).some(magenta)).toBe(true);
      const dead = opaque(heartArt(look, true));
      expect(dead.some(magenta)).toBe(false);
      // Grey: no strongly saturated pixel on a broken heart.
      for (const p of dead)
        expect(Math.max(p.r, p.g, p.b) - Math.min(p.r, p.g, p.b)).toBeLessThan(40);
    }
  });

  it("pulses only the core: the glow sits inside the live body", () => {
    for (const look of ["close", "region"] as const) {
      const glow = heartGlow(look);
      const body = heartArt(look, false);
      const px = opaque(glow);
      expect(px.length).toBeGreaterThan(0);
      expect(px.length).toBeLessThan(opaque(body).length * 0.2);
      for (const p of px) expect(body.data[(p.y * body.w + p.x) * 4 + 3]).toBeGreaterThan(0);
    }
  });

  it("is one connected piece per look, with no floating pixels", () => {
    for (const look of looks)
      for (const broken of [false, true]) {
        const a = heartArt(look, broken);
        const seen = new Uint8Array(a.w * a.h);
        let largest = 0;
        let total = 0;
        for (let y = 0; y < a.h; y++)
          for (let x = 0; x < a.w; x++) {
            const i = y * a.w + x;
            if ((a.data[i * 4 + 3] ?? 0) === 0) continue;
            total++;
            if (seen[i]) continue;
            let size = 0;
            const stack = [i];
            seen[i] = 1;
            while (stack.length) {
              const c = stack.pop()!;
              size++;
              const cx = c % a.w;
              const cy = Math.floor(c / a.w);
              for (const [nx, ny] of [
                [cx + 1, cy],
                [cx - 1, cy],
                [cx, cy + 1],
                [cx, cy - 1],
              ] as const) {
                if (nx < 0 || ny < 0 || nx >= a.w || ny >= a.h) continue;
                const n = ny * a.w + nx;
                if (!seen[n] && (a.data[n * 4 + 3] ?? 0) > 0) {
                  seen[n] = 1;
                  stack.push(n);
                }
              }
            }
            largest = Math.max(largest, size);
          }
        // Goo pool, tendrils and shards touch the body; at most a few stray px.
        expect(largest / total).toBeGreaterThan(0.95);
      }
  });

  it("names the heart and its HP for the hover line, with a small fixed HP bar", () => {
    expect(heartHoverText({ broken: false, label: "180 / 400" })).toBe(
      "Blight Heart · 180 / 400 HP",
    );
    expect(heartHoverText({ broken: true, label: "0 / 400" })).toBe("Blight Heart (broken)");
    expect(HEART_BAR.w).toBeGreaterThanOrEqual(24);
    expect(HEART_BAR.w).toBeLessThanOrEqual(32);
    expect(HEART_BAR.h).toBe(6); // Hark: 5 px read thin beside the Close heart
  });
});
