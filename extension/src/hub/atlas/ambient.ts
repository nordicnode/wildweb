// The living-world layer (ADR-0073): weather particles, lit windows, chimney
// smoke, fireflies and villagers drawn over the baked chunks in the Region and
// Close views. Everything here is pure and stateless: what is on screen is a
// function of the view, the world hour and the clock, seeded by map cell, so
// every player sees the same rain, the same lit windows and the same folk at
// the same moment. Nothing is simulated off screen and nothing is allocated
// between frames beyond the dot list itself.
import type { BiomeId, PhaseId, WeatherIcon } from "@wildweb/shared";
import type { LairTier } from "./lairs/kit";
import type { Lod, TileRect } from "./lod";
import { hashString, mulberry } from "./noise";
import { LAIR_FOOT } from "./places";

/** One pixel-art rectangle: position in world tiles, size in art pixels of the view. */
export interface Dot {
  x: number;
  y: number;
  w: number;
  h: number;
  c: string;
  a: number;
}

export interface AmbientLair {
  x: number;
  y: number;
  tier: LairTier;
  biome: BiomeId;
}

export interface AmbientPlace {
  x: number;
  y: number;
  biome: BiomeId;
}

/** What the layer needs of the world map (the same grids the Hub already holds). */
export interface AmbientGrid {
  width: number;
  height: number;
  /** TERRAIN codes: 0–2 sea, 3 beach, 4 land, 5 lake. */
  terrain: ArrayLike<number>;
  /** Biome per tile for weather and clock, water included (nearest land's biome), 255 for none. */
  zone: ArrayLike<number>;
  biomes: readonly BiomeId[];
}

export interface AmbientScene {
  lod: Lod;
  rect: TileRect;
  /** World hour (ADR-0034): reseeds spawns every hour. */
  hour: number;
  /** Clock in ms (shared, not per device): drives motion phase. */
  t: number;
  phases: Readonly<Partial<Record<BiomeId, PhaseId>>>;
  weather: Readonly<Partial<Record<BiomeId, WeatherIcon>>>;
  /** 0–1 per biome region; 0.5 until real traffic is wired (docs/design/bustle.md). */
  bustle: (biome: BiomeId) => number;
  /** Close view: lairs on or near the screen. */
  lairs: readonly AmbientLair[];
  /** Region view: hamlets on or near the screen. */
  places: readonly AmbientPlace[];
  /** Close view: footpaths and road stretches (world tiles) folk may walk. */
  paths: readonly (readonly { x: number; y: number }[])[];
}

export const AMBIENT_FPS = 8;
export const AMBIENT_IDLE_MS = 60_000;
export const DEFAULT_BUSTLE = 0.5;
/** Most villagers in one view (bustle 1, daytime). */
export const MAX_FOLK = 12;

/** Whether the layer exists at all: Region and Close only, never with reduced motion. */
export function ambientEnabled(lod: Lod, reducedMotion: boolean): boolean {
  return !reducedMotion && lod >= 1;
}

export function isWater(grid: AmbientGrid, x: number, y: number): boolean {
  const tx = Math.floor(x);
  const ty = Math.floor(y);
  if (tx < 0 || ty < 0 || tx >= grid.width || ty >= grid.height) return true;
  const t = grid.terrain[ty * grid.width + tx] ?? 0;
  return t <= 2 || t === 5;
}

function zoneAt(grid: AmbientGrid, x: number, y: number): BiomeId | null {
  const tx = Math.floor(x);
  const ty = Math.floor(y);
  if (tx < 0 || ty < 0 || tx >= grid.width || ty >= grid.height) return null;
  return grid.biomes[grid.zone[ty * grid.width + tx] ?? 255] ?? null;
}

/**
 * Gives every water tile the biome of its nearest land (breadth-first), so the
 * sea off a coast shares that coast's weather and clock.
 */
export function zoneGrid(
  width: number,
  height: number,
  terrain: ArrayLike<number>,
  biome: ArrayLike<number>,
): Uint8Array {
  const z = new Uint8Array(width * height).fill(255);
  const q: number[] = [];
  for (let i = 0; i < width * height; i++) {
    const b = biome[i] ?? 255;
    if (b !== 255 && (terrain[i] ?? 0) >= 3) {
      z[i] = b;
      q.push(i);
    }
  }
  for (let h = 0; h < q.length; h++) {
    const i = q[h]!;
    const x = i % width;
    const y = (i - x) / width;
    for (const [dx, dy] of [
      [1, 0],
      [-1, 0],
      [0, 1],
      [0, -1],
    ] as const) {
      const nx = x + dx;
      const ny = y + dy;
      if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
      const j = ny * width + nx;
      if (z[j] !== 255) continue;
      z[j] = z[i]!;
      q.push(j);
    }
  }
  return z;
}

const rngFor = (...parts: (string | number)[]) => mulberry(hashString(parts.join(":")));
const frac = (v: number) => v - Math.floor(v);
/** Art pixels per tile at each LOD (mirrors lod.ts ART_PX, kept local to stay pure). */
const PX: Record<Lod, number> = { 0: 3, 1: 8, 2: 40 };
/** Spawn cell edge in tiles: about one screen tile-ish block at each level. */
const CELL: Record<Lod, number> = { 0: 8, 1: 3, 2: 1 };

function inRect(r: TileRect, x: number, y: number): boolean {
  return x >= r.x0 && x <= r.x1 && y >= r.y0 && y <= r.y1;
}

// ---------- weather ----------

type Fall = "rain" | "heavy" | "snow" | "mist" | "gold" | "glow";
export const WEATHER_FALL: Readonly<Partial<Record<WeatherIcon, Fall>>> = {
  rain: "rain",
  downpour: "heavy",
  storm: "heavy",
  "canopy-storm": "heavy",
  snow: "snow",
  mist: "mist",
  haze: "mist",
  "gold-rain": "gold",
  glowfall: "glow",
};

function weatherDots(s: AmbientScene, grid: AmbientGrid, out: Dot[]): void {
  const C = CELL[s.lod];
  const px = PX[s.lod];
  const close = s.lod === 2;
  const sec = s.t / 1000;
  for (let cy = Math.floor(s.rect.y0 / C); cy * C <= s.rect.y1; cy++)
    for (let cx = Math.floor(s.rect.x0 / C); cx * C <= s.rect.x1; cx++) {
      const biome = zoneAt(grid, cx * C + C / 2, cy * C + C / 2);
      if (!biome) continue;
      const icon = s.weather[biome];
      const fall = icon ? WEATHER_FALL[icon] : undefined;
      if (!fall) continue;
      const night = s.phases[biome] === "night";
      const rng = rngFor("wx", cx, cy, s.hour, fall);
      const n = { rain: close ? 5 : 3, heavy: close ? 9 : 6, snow: 3, mist: 1, gold: 2, glow: 2 }[
        fall
      ];
      for (let i = 0; i < n; i++) {
        const bx = rng();
        const by = rng();
        const ph = rng();
        const sp = 0.8 + rng() * 0.4;
        if (fall === "mist" && rng() > (close ? 0.35 : 0.5)) continue;
        let x: number;
        let y: number;
        let d: Omit<Dot, "x" | "y">;
        if (fall === "rain" || fall === "heavy") {
          // Streaks fall about a cell per 0.6 s, leaning with the wind.
          const f = frac(ph + (sec * sp) / 0.6);
          x = (cx + frac(bx + f * 0.15)) * C;
          y = (cy + f) * C;
          d = {
            w: 1,
            h: close ? (fall === "heavy" ? 5 : 4) : 2,
            c: night ? "#7d9cc4" : "#a9c8e8",
            a: fall === "heavy" ? 0.75 : 0.6,
          };
        } else if (fall === "snow") {
          const f = frac(ph + (sec * sp) / 5);
          x = (cx + frac(bx + Math.sin((sec + ph * 9) * 1.3) * 0.06)) * C;
          y = (cy + f) * C;
          d = {
            w: close && rng() < 0.4 ? 2 : 1,
            h: close && rng() < 0.4 ? 2 : 1,
            c: "#f4f6ff",
            a: 0.85,
          };
        } else if (fall === "mist") {
          // Long pale strips drifting slowly sideways.
          const f = frac(bx + (sec * sp) / 40);
          x = (cx + f) * C;
          y = (cy + by) * C;
          const pulse = 0.5 + 0.5 * Math.sin((sec / 6 + ph) * Math.PI * 2);
          d = {
            w: Math.round((close ? 14 : 6) + rng() * (close ? 14 : 5)),
            h: close ? 2 : 1,
            c: "#dfe6ea",
            a: 0.12 + 0.14 * pulse,
          };
        } else if (fall === "gold") {
          const f = frac(ph + (sec * sp) / 1.6);
          x = (cx + bx) * C;
          y = (cy + f) * C;
          // Every few frames a streak catches the light.
          const glint = frac(sec * 0.5 + ph * 7) < 0.15;
          d = glint
            ? { w: close ? 2 : 1, h: close ? 2 : 1, c: "#fff6c0", a: 0.95 }
            : { w: 1, h: close ? 3 : 2, c: "#e9b552", a: 0.8 };
        } else {
          // Glowfall: soft motes sinking and swaying, blinking out and in.
          const f = frac(ph + (sec * sp) / 7);
          x = (cx + frac(bx + Math.sin((sec + ph * 5) * 0.8) * 0.08)) * C;
          y = (cy + f) * C;
          const on = frac(sec / 2.4 + ph) < 0.8;
          if (!on) continue;
          d = { w: 1, h: 1, c: i % 2 ? "#9ff0ff" : "#d8b8ff", a: 0.9 };
        }
        if (!inRect(s.rect, x, y)) continue;
        // Snap to the art grid so particles stay pixel art.
        out.push({ x: Math.round(x * px) / px, y: Math.round(y * px) / px, ...d });
      }
    }
}

// ---------- lights, smoke, fireflies ----------

const WINDOW = ["#ffd27a", "#ffbe5a", "#ffe29a"];

function litShare(phase: PhaseId | undefined): number {
  return phase === "night" ? 1 : phase === "dusk" ? 0.7 : phase === "dawn" ? 0.25 : 0;
}

function smokeShare(phase: PhaseId | undefined): number {
  return phase === "dawn" || phase === "dusk" ? 1 : phase === "night" ? 0.4 : 0.15;
}

/** A chimney's puffs: 3 rising, drifting with the wind and fading over ~3 s. */
function puffs(
  out: Dot[],
  x: number,
  y: number,
  px: number,
  sec: number,
  ph: number,
  big: boolean,
) {
  for (let k = 0; k < 3; k++) {
    const f = frac(sec / 3 + ph + k / 3);
    const rise = f * (big ? 0.55 : 1.6);
    const drift = f * f * (big ? 0.3 : 0.9);
    const size = big ? (f < 0.4 ? 2 : 3) : 1;
    out.push({
      x: Math.round((x + drift) * px) / px,
      y: Math.round((y - rise) * px) / px,
      w: size,
      h: size,
      c: f < 0.35 ? "#c8c4bc" : "#a8a49c",
      a: 0.7 * (1 - f),
    });
  }
}

function lightDots(s: AmbientScene, grid: AmbientGrid, out: Dot[]): void {
  const px = PX[s.lod];
  const sec = s.t / 1000;
  if (s.lod === 2) {
    for (const l of s.lairs) {
      const f = LAIR_FOOT[l.tier];
      const phase = s.phases[l.biome];
      const bustle = s.bustle(l.biome);
      const rng = rngFor("lit", Math.round(l.x * 100), Math.round(l.y * 100), s.hour);
      const lit = litShare(phase);
      // Windows: up to two warm panes high on the lair's body, more when busy.
      const panes = Math.round(bustle * 2 + rng() * 0.6);
      for (let k = 0; k < panes; k++) {
        const on = rng() < lit * (0.35 + 0.65 * bustle);
        const side = k === 0 ? -1 : 1;
        const wx = l.x + side * f.hw * (0.16 + rng() * 0.04);
        // Panes sit at different heights so a pair never reads as eyes.
        const wy = l.y - f.up * (k === 0 ? 0.3 : 0.4) - rng() * 0.02 * f.up;
        if (!on || !inRect(s.rect, wx, wy)) continue;
        // A slow candle flicker: one frame in a few dims.
        const dim = frac(sec * 0.9 + rng() * 3) < 0.12;
        const gx = Math.round(wx * px);
        const gy = Math.round(wy * px);
        // A dark tinted frame round a 2×3 warm pane, a lit sill pixel below.
        out.push({ x: (gx - 1) / px, y: (gy - 1) / px, w: 4, h: 5, c: "#2b1d16", a: 0.9 });
        out.push({ x: gx / px, y: gy / px, w: 2, h: 3, c: WINDOW[k % 3]!, a: dim ? 0.7 : 1 });
        out.push({ x: gx / px, y: gy / px, w: 1, h: 1, c: "#fff0c0", a: dim ? 0.5 : 0.9 });
      }
      // Chimney smoke from the top of the lair.
      if (rng() < smokeShare(phase) * (0.3 + 0.7 * bustle)) {
        const sx = l.x + f.hw * 0.15;
        const sy = l.y - f.up * 0.72;
        if (inRect(s.rect, sx, sy)) puffs(out, sx, sy, px, sec, rng(), true);
      }
    }
  } else {
    for (const p of s.places) {
      const phase = s.phases[p.biome];
      const bustle = s.bustle(p.biome);
      const rng = rngFor("lit", Math.round(p.x * 100), Math.round(p.y * 100), s.hour);
      const lit = litShare(phase);
      const n = Math.round(1 + bustle * 3);
      for (let k = 0; k < n; k++) {
        const wx = p.x + (rng() - 0.5) * 0.9;
        const wy = p.y + (rng() - 0.6) * 0.5;
        if (rng() >= lit * (0.35 + 0.65 * bustle) || !inRect(s.rect, wx, wy)) continue;
        out.push({
          x: Math.round(wx * px) / px,
          y: Math.round(wy * px) / px,
          w: 1,
          h: 1,
          c: WINDOW[k % 3]!,
          a: 0.95,
        });
      }
      if (rng() < smokeShare(phase) * (0.3 + 0.7 * bustle) && inRect(s.rect, p.x, p.y))
        puffs(out, p.x + 0.15, p.y - 0.4, px, sec, rng(), false);
    }
  }
  // Fireflies over swamp and jungle at night (and the edge of dusk).
  const C = CELL[s.lod];
  for (let cy = Math.floor(s.rect.y0 / C); cy * C <= s.rect.y1; cy++)
    for (let cx = Math.floor(s.rect.x0 / C); cx * C <= s.rect.x1; cx++) {
      const biome = zoneAt(grid, cx * C + C / 2, cy * C + C / 2);
      if (biome !== "swamp" && biome !== "jungle") continue;
      const phase = s.phases[biome];
      if (phase !== "night" && phase !== "dusk") continue;
      const rng = rngFor("fly", cx, cy, s.hour);
      const n = phase === "night" ? (s.lod === 2 ? 2 : 1) : rng() < 0.5 ? 1 : 0;
      for (let i = 0; i < n; i++) {
        const bx = rng();
        const by = rng();
        const ph = rng() * 10;
        const x = (cx + bx) * C + Math.sin(sec * 0.7 + ph) * 0.18 * C;
        const y = (cy + by) * C + Math.sin(sec * 1.1 + ph * 1.7) * 0.12 * C;
        // Blink: on for most of a 2.6 s cycle, a brighter flash at its start.
        const b = frac(sec / 2.6 + ph);
        if (b > 0.7 || !inRect(s.rect, x, y)) continue;
        out.push({
          x: Math.round(x * px) / px,
          y: Math.round(y * px) / px,
          w: 1,
          h: 1,
          c: b < 0.15 ? "#f4ffb0" : "#c8e860",
          a: b < 0.15 ? 1 : 0.8,
        });
      }
    }
}

// ---------- villagers ----------

/** Creature-palette tunics, skins and hair (docs/ART.md ramps, mid tones). */
const TUNIC = ["#b4523a", "#4a6fa0", "#5d8a3c", "#c9963c", "#7a5aa0", "#3e9a8e"];
const SKIN = ["#e8b98a", "#c98e62", "#9a6a46", "#f0c8a0"];
const HAIR = ["#3b2a1e", "#6b4a2a", "#d8c070", "#8a3a22", "#2a2430"];
export const FOLK_OUTLINE = "#2b1d16";

/**
 * Folk sprites, 5 px wide: o outline, h hair, s skin, t tunic, d tunic shade,
 * b basket, r rod, l line. Body 6 px tall inside a 1 px tinted outline.
 */
export const FOLK: Record<string, readonly (readonly string[])[]> = {
  walk: [
    [".ooo.", "ohhho", "ossso", "ottto", "otdto", "ototo", ".o.o.", ".o.o."],
    [".ooo.", "ohhho", "ossso", "ottto", "otdto", "ototo", ".o.o.", "oo.oo"],
  ],
  carry: [
    [".ooo.", "obbbo", "ohhho", "ossso", "ottto", "otdto", "ototo", ".o.o.", ".o.o."],
    [".ooo.", "obbbo", "ohhho", "ossso", "ottto", "otdto", "ototo", ".o.o.", "oo.oo"],
  ],
  stand: [
    [".ooo.", "ohhho", "ossso", "ottto", "otdto", "ototo", ".o.o.", ".o.o."],
    [".ooo...", "ohhhoo.", "osssoso", "otttoo.", "otdto..", "ototo..", ".o.o...", ".o.o..."],
  ],
  sit: [
    [".ooo..", "ohhho.", "ossso.", "ottto.", "otdtoo", "otooto", ".o..o."],
    [".ooo..", "ohhho.", "ossso.", "otttso", "otdtoo", "otooto", ".o..o."],
  ],
  fish: [
    [
      ".ooo....",
      "ohhho..r",
      "ossso.rl",
      "otttsrrl",
      "otdto..l",
      "ototo..l",
      ".o.o...l",
      ".o.o....",
    ],
    [
      ".ooo....",
      "ohhho...",
      "ossso...",
      "otttsrrr",
      "otdto..l",
      "ototo..l",
      ".o.o...l",
      ".o.o...l",
    ],
  ],
};

function sprite(
  out: Dot[],
  rows: readonly string[],
  x: number,
  y: number,
  px: number,
  flip: boolean,
  look: { t: string; d: string; s: string; h: string },
): void {
  // (x, y) is the feet; sprites stand on their bottom row, centred.
  const h = rows.length;
  const w = Math.max(...rows.map((r) => r.length));
  const ox = Math.round(x * px) - Math.floor(5 / 2) - (flip ? w - 5 : 0);
  const oy = Math.round(y * px) - h + 1;
  const col: Record<string, string> = {
    o: FOLK_OUTLINE,
    h: look.h,
    s: look.s,
    t: look.t,
    d: look.d,
    b: "#b08848",
    r: "#8a6a3a",
    l: "#d8e0e8",
  };
  for (let r = 0; r < h; r++) {
    const row = rows[r]!;
    for (let c = 0; c < row.length; c++) {
      const fill = col[row[c]!];
      if (!fill) continue;
      const cc = flip ? w - 1 - c : c;
      out.push({ x: (ox + cc) / px, y: (oy + r) / px, w: 1, h: 1, c: fill, a: 1 });
    }
  }
}

function shade(hex: string): string {
  const n = Number.parseInt(hex.slice(1), 16);
  const f = (v: number) =>
    Math.round(v * 0.72)
      .toString(16)
      .padStart(2, "0");
  return `#${f(n >> 16)}${f((n >> 8) & 255)}${f(n & 255)}`;
}

function inLair(
  lairs: readonly AmbientLair[],
  x: number,
  y: number,
  door: AmbientLair | null,
): boolean {
  for (const l of lairs) {
    if (l === door) continue;
    const f = LAIR_FOOT[l.tier];
    if (Math.abs(x - l.x) < f.hw && y > l.y - f.up && y < l.y + f.down + 0.1) return true;
  }
  return false;
}

function along(
  pts: readonly { x: number; y: number }[],
  t: number,
): { x: number; y: number; dx: number } {
  // t in 0..1 along the polyline by point index (paths are resampled evenly).
  const n = pts.length - 1;
  if (n <= 0) return { x: pts[0]!.x, y: pts[0]!.y, dx: 0 };
  const u = Math.min(n - 1e-6, Math.max(0, t * n));
  const i = Math.floor(u);
  const a = pts[i]!;
  const b = pts[i + 1]!;
  const k = u - i;
  return { x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k, dx: b.x - a.x };
}

export type FolkActivity = "walk" | "carry" | "fish" | "chat" | "sit" | "stall";

export interface Folk {
  activity: FolkActivity;
  x: number;
  y: number;
}

/** How many villagers a view gets for a bustle (0–1) and phase: 0–12, fewer at night. */
export function folkCount(bustle: number, phase: PhaseId | undefined): number {
  const f = phase === "night" ? 0.35 : phase === "dusk" ? 0.75 : phase === "dawn" ? 0.6 : 1;
  return Math.round(Math.max(0, Math.min(1, bustle)) * MAX_FOLK * f);
}

/** Where the view's villagers stand this moment (Close view). Deterministic from view cells + hour + clock. */
export function villagers(s: AmbientScene, grid: AmbientGrid, out: Dot[] | null): Folk[] {
  const folk: Folk[] = [];
  if (s.lod !== 2) return folk;
  const px = PX[2];
  const sec = s.t / 1000;
  const cxm = (s.rect.x0 + s.rect.x1) / 2;
  const cym = (s.rect.y0 + s.rect.y1) / 2;
  const biome = zoneAt(grid, cxm, cym);
  if (!biome) return folk;
  const phase = s.phases[biome];
  const bustle = s.bustle(biome);
  const want = folkCount(bustle, phase);
  // Candidates are anchored to the world (lairs and paths), not the screen, so
  // panning keeps each villager where they were; each anchor rolls its own.
  const lairs = [...s.lairs].sort((a, b) => a.y - b.y || a.x - b.x);
  const placed: Folk[] = [];
  const add = (
    f: Folk,
    rows: readonly string[],
    flip: boolean,
    seed: number,
    door: AmbientLair | null,
  ) => {
    if (placed.length >= want) return false;
    if (!inRect(s.rect, f.x, f.y) || isWater(grid, f.x, f.y) || inLair(lairs, f.x, f.y, door))
      return false;
    placed.push(f);
    if (out) {
      const r = mulberry(seed);
      const t = TUNIC[Math.floor(r() * TUNIC.length)]!;
      sprite(out, rows, f.x, f.y, px, flip, {
        t,
        d: shade(t),
        s: SKIN[Math.floor(r() * SKIN.length)]!,
        h: HAIR[Math.floor(r() * HAIR.length)]!,
      });
    }
    return true;
  };
  const frame = (ph: number, rate = 2.5) => Math.floor(sec * rate + ph * 7) % 2;
  // 1. Walkers and basket carriers on footpaths and road stretches.
  const paths = s.paths.filter((p) => p.length > 3);
  for (let pi = 0; pi < paths.length && placed.length < want; pi++) {
    const pts = paths[pi]!;
    const a0 = pts[0]!;
    const rng = rngFor("walk", Math.round(a0.x * 10), Math.round(a0.y * 10), s.hour);
    if (rng() > 0.55 + bustle * 0.4) continue;
    const len = pts.length * 0.25; // tiles (paths are resampled every quarter tile)
    const period = Math.max(8, len / 0.35); // seconds there and back at a stroll
    const ph = rng();
    const u = frac(sec / period + ph);
    const t = u < 0.5 ? u * 2 : 2 - u * 2;
    const p = along(pts, t);
    const goingRight = p.dx >= 0 === u < 0.5;
    const carry = rng() < 0.35;
    const fr = frame(ph, 3);
    add(
      { activity: carry ? "carry" : "walk", x: p.x, y: p.y },
      FOLK[carry ? "carry" : "walk"]![fr]!,
      !goingRight,
      hashString(`f${pi}${s.hour}`),
      null,
    );
  }
  // 2. Folk at the lairs: chatting by a door, sitting by a lit door at night, tending a stall.
  for (let li = 0; li < lairs.length && placed.length < want; li++) {
    const l = lairs[li]!;
    const f = LAIR_FOOT[l.tier];
    const rng = rngFor("door", Math.round(l.x * 100), Math.round(l.y * 100), s.hour);
    const roll = rng();
    const ph = rng();
    const doorY = l.y + 0.06;
    const seed = hashString(`d${l.x}${l.y}${s.hour}`);
    if (phase === "night" || phase === "dusk") {
      if (roll < 0.25 + 0.3 * bustle)
        add(
          { activity: "sit", x: l.x + f.hw * 0.55, y: doorY },
          FOLK.sit![frame(ph, 0.8)]!,
          rng() < 0.5,
          seed,
          l,
        );
      continue;
    }
    if (bustle >= 0.75 && roll < 0.3) {
      // A market stall beside the lair: striped awning, counter, keeper behind.
      const sx = l.x + f.hw + 0.45;
      if (
        add(
          { activity: "stall", x: sx, y: doorY + 0.15 },
          FOLK.stand![frame(ph, 1.5)]!,
          false,
          seed,
          null,
        ) &&
        out
      )
        stall(out, sx, doorY + 0.15, px, l.biome);
      continue;
    }
    if (roll < 0.25 + 0.25 * bustle) {
      // Two neighbours facing each other, taking turns to gesture.
      const y = doorY + 0.25;
      const turn = Math.floor(sec / 1.6 + ph * 5) % 2;
      const x1 = l.x - f.hw - 0.2;
      const x2 = x1 + 0.3;
      if (inRect(s.rect, x2, y) && !isWater(grid, x2, y) && !inLair(lairs, x2, y, null))
        if (add({ activity: "chat", x: x1, y }, FOLK.stand![turn]!, false, seed, null))
          add({ activity: "chat", x: x2, y }, FOLK.stand![1 - turn]!, true, seed + 1, null);
    }
  }
  // 3. Fishing from the bank: on land, facing water within a tile.
  for (let li = 0; li < lairs.length && placed.length < want; li++) {
    const l = lairs[li]!;
    const rng = rngFor("fish", Math.round(l.x * 100), Math.round(l.y * 100), s.hour);
    if (rng() > 0.6) continue;
    for (const [dx, dy] of [
      [2.2, 0.5],
      [-2.2, 0.5],
      [1.5, 1.5],
      [-1.5, 1.5],
      [3, 0],
      [-3, 0],
    ] as const) {
      let x = l.x + dx;
      const y = l.y + dy;
      if (isWater(grid, x, y)) continue;
      const side = !isWater(grid, x + 0.6, y) ? (isWater(grid, x - 0.6, y) ? -1 : 0) : 1;
      if (side === 0) continue;
      // Walk to the bank so the line reaches the water, staying on land.
      let bx = x;
      while (!isWater(grid, bx + side * 0.1, y) && Math.abs(bx - x) < 0.6) bx += side * 0.05;
      x = bx;
      add(
        { activity: "fish", x, y },
        FOLK.fish![frame(rng(), 0.7)]!,
        side < 0,
        hashString(`fi${l.x}${s.hour}`),
        null,
      );
      break;
    }
  }
  return placed;
}

const AWNING: Record<BiomeId, [string, string]> = {
  bazaar: ["#c4503c", "#f0e0c0"],
  jungle: ["#5d8a3c", "#e8d8a0"],
  swamp: ["#7c6a44", "#c8c890"],
  reef: ["#3e9a8e", "#f0f0e0"],
  caverns: ["#5c4c78", "#a8e8e8"],
  highlands: ["#8e5c36", "#e8d0a0"],
};

function stall(out: Dot[], x: number, y: number, px: number, biome: BiomeId): void {
  const [a, b] = AWNING[biome];
  const ox = Math.round(x * px) - 5;
  const oy = Math.round(y * px);
  const rows = [
    "ooooooooooo",
    "oababababao",
    "oababababao",
    ".o.......o.",
    ".o.......o.",
    "ocCcCcCcCco",
    "occcccccco.",
    ".o.......o.",
  ];
  const col: Record<string, string> = { o: FOLK_OUTLINE, a, b, c: "#8e5c36", C: "#e9b552" };
  // Awning above the keeper's head; counter in front at waist height.
  const top = oy - 10;
  for (let r = 0; r < rows.length; r++)
    for (let c = 0; c < rows[r]!.length; c++) {
      const k = rows[r]![c]!;
      const fill = col[k];
      if (!fill) continue;
      // Leave the keeper visible between the posts (rows 3–4 are open).
      out.push({
        x: (ox + c) / px,
        y: (top + r + (r >= 5 ? 1 : 0)) / px,
        w: 1,
        h: 1,
        c: fill,
        a: 1,
      });
    }
}

/**
 * A light wash over the view for the phase at its centre, so night reads as
 * night and the lights carry (the baked sky tint stays the base layer).
 */
export function phaseWash(phase: PhaseId | undefined): { c: string; a: number } | null {
  if (phase === "night") return { c: "#0a1230", a: 0.3 };
  if (phase === "dusk") return { c: "#3a2040", a: 0.12 };
  if (phase === "dawn") return { c: "#40304a", a: 0.06 };
  return null;
}

export function viewPhase(s: AmbientScene, grid: AmbientGrid): PhaseId | undefined {
  const b = zoneAt(grid, (s.rect.x0 + s.rect.x1) / 2, (s.rect.y0 + s.rect.y1) / 2);
  return b ? s.phases[b] : undefined;
}

/** Everything the layer draws this frame, back to front. */
export function ambientDots(s: AmbientScene, grid: AmbientGrid): Dot[] {
  const out: Dot[] = [];
  if (s.lod < 1) return out;
  lightDots(s, grid, out);
  villagers(s, grid, out);
  weatherDots(s, grid, out);
  return out;
}

// ---------- the shared timer ----------

export interface LoopEnv {
  now(): number;
  hidden(): boolean;
  setInterval(fn: () => void, ms: number): number;
  clearInterval(id: number): void;
}

/**
 * One ~8 fps timer for everything that moves on its own (the ambient layer and
 * the Blight's breathe). It runs only while `wants()` holds and the tab is
 * visible, and stops after a minute without input until the next `poke()`.
 */
export class AmbientLoop {
  private id = 0;
  private last: number;
  private readonly tick: () => void;
  private readonly wants: () => boolean;
  private readonly env: LoopEnv;
  private readonly fps: number;
  private readonly idleMs: number;
  constructor(
    tick: () => void,
    wants: () => boolean,
    env: LoopEnv,
    fps = AMBIENT_FPS,
    idleMs = AMBIENT_IDLE_MS,
  ) {
    this.tick = tick;
    this.wants = wants;
    this.env = env;
    this.fps = fps;
    this.idleMs = idleMs;
    this.last = env.now();
  }
  get running(): boolean {
    return this.id !== 0;
  }
  /** Input happened: reset the idle clock and start if wanted. */
  poke(): void {
    this.last = this.env.now();
    this.update();
  }
  /** Start or stop to match visibility, idleness and what is wanted. */
  update(): void {
    const go = this.wants() && !this.env.hidden() && this.env.now() - this.last < this.idleMs;
    if (go && !this.id)
      this.id = this.env.setInterval(() => this.step(), Math.round(1000 / this.fps));
    else if (!go && this.id) this.stop();
  }
  stop(): void {
    if (this.id) this.env.clearInterval(this.id);
    this.id = 0;
  }
  private step(): void {
    this.update();
    if (this.id) this.tick();
  }
}
