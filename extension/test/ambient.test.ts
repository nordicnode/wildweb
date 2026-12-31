import { describe, expect, it } from "vitest";
import {
  type AmbientGrid,
  AmbientLoop,
  type AmbientScene,
  ambientDots,
  ambientEnabled,
  folkCount,
  isWater,
  type LoopEnv,
  MAX_FOLK,
  villagers,
  zoneGrid,
} from "../src/hub/atlas/ambient";

// A 40×20 test world: left half swamp land, right half open sea, a lake at (8..10, 8..10).
const W = 40;
const H = 20;
const terrain = new Uint8Array(W * H);
const biome = new Uint8Array(W * H).fill(255);
for (let y = 0; y < H; y++)
  for (let x = 0; x < W; x++) {
    const i = y * W + x;
    const lake = x >= 8 && x <= 10 && y >= 8 && y <= 10;
    terrain[i] = x < 20 ? (lake ? 5 : 4) : 1;
    if (x < 20 && !lake) biome[i] = 0;
  }
const grid: AmbientGrid = {
  width: W,
  height: H,
  terrain,
  zone: zoneGrid(W, H, terrain, biome),
  biomes: ["swamp"],
};

const lairs = [
  { x: 5, y: 6, tier: 1 as const, biome: "swamp" as const },
  { x: 14, y: 9, tier: 0 as const, biome: "swamp" as const },
  { x: 18.5, y: 12, tier: 0 as const, biome: "swamp" as const },
];
const path = Array.from({ length: 40 }, (_, i) => ({ x: 2 + i * 0.25, y: 14 }));

function scene(over: Partial<AmbientScene> = {}): AmbientScene {
  return {
    lod: 2,
    rect: { x0: 0, y0: 0, x1: 24, y1: 16 },
    hour: 491_000,
    t: 1_767_225_600_000,
    phases: { swamp: "night" },
    weather: { swamp: "rain" },
    bustle: () => 0.8,
    lairs,
    places: [],
    paths: [path],
    ...over,
  };
}

describe("living-world layer (ADR-0073)", () => {
  it("spawns the same world for the same cell, hour and clock", () => {
    expect(ambientDots(scene(), grid)).toEqual(ambientDots(scene(), grid));
    expect(ambientDots(scene({ phases: { swamp: "day" } }), grid)).toEqual(
      ambientDots(scene({ phases: { swamp: "day" } }), grid),
    );
    // A new hour reseeds it.
    expect(ambientDots(scene({ hour: 491_001 }), grid)).not.toEqual(ambientDots(scene(), grid));
  });

  it("spawns nothing outside the view", () => {
    for (const lod of [1, 2] as const)
      for (const phase of ["night", "day", "dusk"] as const)
        for (const weather of ["rain", "snow", "mist", "gold-rain", "glowfall", "storm"] as const) {
          const rect = { x0: 4.3, y0: 3.7, x1: 12.6, y1: 9.2 };
          const s = scene({
            lod,
            rect,
            phases: { swamp: phase },
            weather: { swamp: weather },
            places: [{ x: 6, y: 6, biome: "swamp" }],
          });
          const dots = ambientDots(s, grid);
          expect(dots.length).toBeGreaterThan(0);
          for (const d of dots) {
            // Sprite pixels may straddle the edge by their own size (a few art px).
            expect(d.x).toBeGreaterThanOrEqual(rect.x0 - 0.3);
            expect(d.x).toBeLessThanOrEqual(rect.x1 + 0.3);
            expect(d.y).toBeGreaterThanOrEqual(rect.y0 - 0.3);
            expect(d.y).toBeLessThanOrEqual(rect.y1 + 0.3);
          }
        }
  });

  it("has no layer with reduced motion or in the World view", () => {
    expect(ambientEnabled(2, true)).toBe(false);
    expect(ambientEnabled(1, true)).toBe(false);
    expect(ambientEnabled(0, false)).toBe(false);
    expect(ambientEnabled(1, false)).toBe(true);
    expect(ambientDots(scene({ lod: 0 }), grid)).toEqual([]);
  });

  it("keeps villagers and fishers on land, never in water or inside lairs", () => {
    for (let h = 0; h < 60; h++)
      for (const phase of ["day", "night", "dusk", "dawn"] as const) {
        const s = scene({
          hour: 491_000 + h,
          t: 1_767_225_600_000 + h * 7_919,
          phases: { swamp: phase },
          bustle: () => 1,
        });
        const folk = villagers(s, grid, null);
        expect(folk.length).toBeLessThanOrEqual(folkCount(1, phase));
        for (const f of folk) {
          expect(isWater(grid, f.x, f.y)).toBe(false);
          if (f.activity === "fish") {
            // A fisher stands at the bank: water within reach of the line.
            expect(isWater(grid, f.x + 0.15, f.y) || isWater(grid, f.x - 0.15, f.y)).toBe(true);
          }
        }
      }
  });

  it("scales folk with bustle, fewer at night", () => {
    expect(folkCount(0, "day")).toBe(0);
    expect(folkCount(1, "day")).toBe(MAX_FOLK);
    expect(folkCount(1, "night")).toBeLessThan(folkCount(1, "day"));
    expect(folkCount(0.5, "day")).toBeLessThan(folkCount(1, "day"));
    const quiet = ambientDots(scene({ weather: {}, bustle: () => 0 }), grid).length;
    const busy = ambientDots(scene({ weather: {}, bustle: () => 1 }), grid).length;
    expect(busy).toBeGreaterThan(quiet);
  });

  it("puts no lights or folk anywhere by day in an empty, still view", () => {
    const s = scene({ lairs: [], paths: [], weather: {}, phases: { swamp: "day" } });
    expect(ambientDots(s, grid)).toEqual([]);
  });
});

describe("the shared ambient timer", () => {
  function env() {
    let now = 0;
    let hidden = false;
    let next = 1;
    const timers = new Map<number, () => void>();
    const e: LoopEnv & { advance(ms: number): void; hide(v: boolean): void } = {
      now: () => now,
      hidden: () => hidden,
      setInterval: (fn) => {
        timers.set(next, fn);
        return next++;
      },
      clearInterval: (id) => void timers.delete(id),
      advance(ms) {
        for (let t = 0; t < ms; t += 125) {
          now += 125;
          for (const fn of [...timers.values()]) fn();
        }
      },
      hide(v) {
        hidden = v;
      },
    };
    return { e, timers };
  }

  it("ticks while visible and stops when the tab is hidden", () => {
    const { e, timers } = env();
    let ticks = 0;
    const loop = new AmbientLoop(
      () => ticks++,
      () => true,
      e,
    );
    loop.poke();
    e.advance(1000);
    expect(ticks).toBeGreaterThan(5);
    e.hide(true);
    loop.update(); // visibilitychange
    expect(loop.running).toBe(false);
    expect(timers.size).toBe(0);
    const before = ticks;
    e.advance(1000);
    expect(ticks).toBe(before);
    e.hide(false);
    loop.update();
    expect(loop.running).toBe(true);
  });

  it("sleeps a minute after the last input and wakes on input", () => {
    const { e } = env();
    const loop = new AmbientLoop(
      () => undefined,
      () => true,
      e,
    );
    loop.poke();
    e.advance(61_000);
    expect(loop.running).toBe(false);
    loop.poke();
    expect(loop.running).toBe(true);
  });

  it("never starts when nothing wants it (reduced motion, World view)", () => {
    const { e } = env();
    const loop = new AmbientLoop(
      () => undefined,
      () => false,
      e,
    );
    loop.poke();
    expect(loop.running).toBe(false);
  });
});
