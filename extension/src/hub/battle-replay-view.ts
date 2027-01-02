import type { BiomeId, CreatureSpeciesId, StatusId } from "@wildweb/shared";
import {
  SCENE_TICK_MS,
  type Scene,
  type SceneFrame,
  sceneFrames,
  sceneTextLines,
} from "../battle-scene";
import {
  creatureArtSource,
  evolutionLook,
  evolvedSpritePixels,
  genomeSprite,
} from "../creature-art";
import type { PixelIcon } from "../pixel-icons";
import { STATUS_ICONS } from "../status-icons";

// Animated den battle replay (ADR-0069): the drawing half. Each frame is
// painted pixel by pixel into one small RGBA buffer (164x88, shown at 2x), so
// it is the same in every browser and in tests: a biome-tinted sky and ground
// strip, the creatures' own 48x48 sprites (defenders mirrored to face left),
// HP bars, status icons from status-icons.ts, and damage numbers in a 3x5
// pixel font with the shared dark outline. KO fades use a 4x4 ordered dither
// rather than alpha, as a pixel artist would.

export const SCENE_W = 164;
export const SCENE_H = 88;
export const SCENE_SCALE = 2;
const SPRITE = 48;
const GROUND_Y = 58;
const OUTLINE: RGB = [0x1a, 0x16, 0x26];

type RGB = [number, number, number];

export interface Sprite {
  /** 48x48 RGBA, facing right as every base sprite does (docs/ART.md). */
  data: Uint8ClampedArray;
}

interface BiomeTint {
  sky: [RGB, RGB, RGB];
  ground: [RGB, RGB, RGB, RGB];
}

const hex = (h: string): RGB => [
  Number.parseInt(h.slice(1, 3), 16),
  Number.parseInt(h.slice(3, 5), 16),
  Number.parseInt(h.slice(5, 7), 16),
];

/** Dusk sky bands (top to horizon) and a four-tone ground ramp per biome. */
export const BIOME_TINTS: Readonly<Record<BiomeId, BiomeTint>> = {
  swamp: {
    sky: [hex("#141f22"), hex("#1b2a2a"), hex("#243a33")],
    ground: [hex("#8aa84a"), hex("#5f7d34"), hex("#435a2a"), hex("#2b3b20")],
  },
  bazaar: {
    sky: [hex("#1c1628"), hex("#2a1f32"), hex("#3d2a36")],
    ground: [hex("#e6c486"), hex("#c49a58"), hex("#93693a"), hex("#5e4024")],
  },
  caverns: {
    sky: [hex("#100f1c"), hex("#181828"), hex("#222338")],
    ground: [hex("#9a94b0"), hex("#6e6a88"), hex("#4c4864"), hex("#302d42")],
  },
  reef: {
    sky: [hex("#0c1d30"), hex("#122a42"), hex("#1a3c58")],
    ground: [hex("#f0e2ac"), hex("#d2bc82"), hex("#a08c5c"), hex("#6c5e3c")],
  },
  jungle: {
    sky: [hex("#0e1c16"), hex("#14281e"), hex("#1c3a28")],
    ground: [hex("#7ad05a"), hex("#4ea43e"), hex("#2f7432"), hex("#1d4a24")],
  },
  highlands: {
    sky: [hex("#151d2a"), hex("#1e2a3a"), hex("#2a3a4e")],
    ground: [hex("#b4c07a"), hex("#8a9a58"), hex("#62703e"), hex("#3e4a2a")],
  },
};

// --- Layout ------------------------------------------------------------------

export interface Slot {
  /** Sprite centre x and the canvas row its feet stand on. */
  cx: number;
  footY: number;
}

/**
 * Where each fighter stands: the front creature of each side nearest the
 * middle, the others stepped back and up the ground strip, so 3v3 overlaps
 * like a crowd rather than clipping off the strip.
 */
export function sceneLayout(scene: Scene): Slot[] {
  const rank = new Map<number, number>();
  const counts = { attacker: 0, defender: 0 };
  scene.fighters.forEach((f, i) => {
    rank.set(i, counts[f.side]);
    counts[f.side] += 1;
  });
  return scene.fighters.map((f, i) => {
    const r = Math.min(2, rank.get(i) ?? 0);
    // 16px steps keep the back row's whole 48px sprite on the 164px strip
    // (cx 26..138, sprite edge at 2..162) even with a 1px knockback.
    const back = r * 16;
    const cx = f.side === "attacker" ? 58 - back : SCENE_W - 58 + back;
    return { cx, footY: SCENE_H - 3 - r * 8 };
  });
}

/** Draw order: back rows first so the front creature overlaps them. */
function drawOrder(slots: Slot[]): number[] {
  return slots
    .map((_, i) => i)
    .sort((a, b) => (slots[a]?.footY ?? 0) - (slots[b]?.footY ?? 0) || a - b);
}

// --- Pixel font --------------------------------------------------------------

/** 3x5 glyphs (5x5 for M and the arrows). */
const GLYPHS: Record<string, string[]> = {
  "0": ["###", "#.#", "#.#", "#.#", "###"],
  "1": [".#.", "##.", ".#.", ".#.", "###"],
  "2": ["##.", "..#", ".#.", "#..", "###"],
  "3": ["##.", "..#", ".#.", "..#", "##."],
  "4": ["#.#", "#.#", "###", "..#", "..#"],
  "5": ["###", "#..", "##.", "..#", "##."],
  "6": [".##", "#..", "###", "#.#", "###"],
  "7": ["###", "..#", ".#.", ".#.", ".#."],
  "8": ["###", "#.#", "###", "#.#", "###"],
  "9": ["###", "#.#", "###", "..#", "##."],
  "+": ["...", ".#.", "###", ".#.", "..."],
  M: ["#...#", "##.##", "#.#.#", "#...#", "#...#"],
  I: ["###", ".#.", ".#.", ".#.", "###"],
  S: [".##", "#..", ".#.", "..#", "##."],
  B: ["##.", "#.#", "##.", "#.#", "##."],
  L: ["#..", "#..", "#..", "#..", "###"],
  O: [".#.", "#.#", "#.#", "#.#", ".#."],
  C: [".##", "#..", "#..", "#..", ".##"],
  K: ["#.#", "#.#", "##.", "#.#", "#.#"],
  "^": ["..#..", ".###.", "#####", ".###.", ".###."],
  v: [".###.", ".###.", "#####", ".###.", "..#.."],
};

const TONES: Record<string, [RGB, RGB]> = {
  dmg: [hex("#fff3d6"), hex("#f4b0a0")],
  crit: [hex("#fff3b0"), hex("#ffc93c")],
  heal: [hex("#e0ffc0"), hex("#58d070")],
  miss: [hex("#f4f7fb"), hex("#9aaac4")],
  up: [hex("#d6f78c"), hex("#4fb08a")],
  down: [hex("#ffb0a0"), hex("#f04848")],
};

export function textWidth(text: string): number {
  let w = 0;
  for (const ch of text) w += ((GLYPHS[ch]?.[0]?.length ?? 3) + 1) * 2;
  return Math.max(0, w - 2);
}

// --- Painting ----------------------------------------------------------------

class Canvas {
  readonly data = new Uint8ClampedArray(SCENE_W * SCENE_H * 4);
  set(x: number, y: number, c: RGB): void {
    if (x < 0 || y < 0 || x >= SCENE_W || y >= SCENE_H) return;
    const o = (y * SCENE_W + x) * 4;
    this.data[o] = c[0];
    this.data[o + 1] = c[1];
    this.data[o + 2] = c[2];
    this.data[o + 3] = 255;
  }
  get(x: number, y: number): RGB {
    const o = (y * SCENE_W + x) * 4;
    return [this.data[o] ?? 0, this.data[o + 1] ?? 0, this.data[o + 2] ?? 0];
  }
}

const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];

function hash(x: number, y: number): number {
  let h = (x * 374761393 + y * 668265263) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function paintBackdrop(c: Canvas, tint: BiomeTint): void {
  const [s0, s1, s2] = tint.sky;
  const [g0, g1, g2, g3] = tint.ground;
  for (let y = 0; y < SCENE_H; y++) {
    for (let x = 0; x < SCENE_W; x++) {
      let col: RGB;
      if (y < GROUND_Y) {
        // Three flat sky bands with a dithered seam, then a far ridge.
        const band = y < 20 ? 0 : y < 40 ? 1 : 2;
        const seam = (y === 19 || y === 39) && (x + y) % 2 === 0;
        col = seam ? (tint.sky[band + 1] ?? s2) : ([s0, s1, s2][band] ?? s2);
        const ridge = GROUND_Y - 4 - Math.round(3 * Math.sin(x / 13) + 2 * Math.sin(x / 5.3 + 1));
        if (y >= ridge) col = y === ridge ? shade(g3, 1.15) : shade(g3, 0.85);
      } else if (y === GROUND_Y) {
        col = g0; // the lit lip of the ground
      } else if (y === GROUND_Y + 1) {
        col = hash(x, y) < 0.3 ? g0 : g1;
      } else {
        // Ground darkens toward the bottom edge, with scattered pebbles.
        const depth = (y - GROUND_Y) / (SCENE_H - GROUND_Y);
        const r = hash(x, y);
        col = depth < 0.45 ? g1 : depth < 0.8 ? g2 : g3;
        if (r < 0.06) col = depth < 0.45 ? g2 : g3;
        else if (r > 0.97 && depth < 0.8) col = g0;
      }
      c.set(x, y, col);
    }
  }
}

function shade(c: RGB, f: number): RGB {
  return [Math.round(c[0] * f), Math.round(c[1] * f), Math.round(c[2] * f)];
}

/** Opaque rows of a sprite: top and bottom (its ground line). */
export function spriteBounds(sprite: Sprite): { top: number; bottom: number } {
  let top = SPRITE;
  let bottom = -1;
  for (let y = 0; y < SPRITE; y++)
    for (let x = 0; x < SPRITE; x++)
      if ((sprite.data[(y * SPRITE + x) * 4 + 3] ?? 0) > 127) {
        top = Math.min(top, y);
        bottom = Math.max(bottom, y);
      }
  return bottom < 0 ? { top: 0, bottom: SPRITE - 1 } : { top, bottom };
}

function paintShadow(c: Canvas, cx: number, footY: number, lift: number): void {
  const half = Math.max(6, 13 - lift * 2);
  for (let dy = 0; dy < 2; dy++)
    for (let dx = -half + dy * 2; dx <= half - dy * 2; dx++) {
      const x = cx + dx;
      const y = footY + dy;
      if (y < SCENE_H) c.set(x, y, shade(c.get(Math.max(0, Math.min(SCENE_W - 1, x)), y), 0.62));
    }
}

function paintSprite(
  c: Canvas,
  sprite: Sprite,
  x0: number,
  y0: number,
  mirror: boolean,
  flash: SceneFrame["fighters"][number]["flash"],
  visible: number,
): void {
  for (let y = 0; y < SPRITE; y++)
    for (let x = 0; x < SPRITE; x++) {
      const sx = mirror ? SPRITE - 1 - x : x;
      const o = (y * SPRITE + sx) * 4;
      if ((sprite.data[o + 3] ?? 0) <= 127) continue;
      const px = x0 + x;
      const py = y0 + y;
      if (visible < 1 && (BAYER[(px & 3) + (py & 3) * 4] ?? 0) / 16 >= visible) continue;
      let col: RGB = [sprite.data[o] ?? 0, sprite.data[o + 1] ?? 0, sprite.data[o + 2] ?? 0];
      const luma = col[0] * 0.3 + col[1] * 0.59 + col[2] * 0.11;
      if (flash !== "none" && luma > 48) {
        // Hit flash: the body goes pale and the outline stays, so the
        // silhouette still reads; a heal glows green instead.
        const to: RGB = flash === "white" ? [255, 246, 228] : [170, 255, 160];
        col = [
          Math.round(col[0] + (to[0] - col[0]) * 0.75),
          Math.round(col[1] + (to[1] - col[1]) * 0.75),
          Math.round(col[2] + (to[2] - col[2]) * 0.75),
        ];
      }
      c.set(px, py, col);
    }
}

function paintBar(c: Canvas, cx: number, y: number, hp: number, maxHp: number): void {
  const w = 20;
  const x0 = cx - w / 2;
  const inner = w - 2;
  const fill = maxHp > 0 ? Math.ceil((Math.max(0, Math.min(hp, maxHp)) / maxHp) * inner) : 0;
  const pct = maxHp > 0 ? hp / maxHp : 0;
  const ramp: [RGB, RGB] =
    pct > 0.5
      ? [hex("#a8ec7a"), hex("#4fb04a")]
      : pct > 0.2
        ? [hex("#fff07a"), hex("#e0a010")]
        : [hex("#ffb0a0"), hex("#e04040")];
  for (let dy = 0; dy < 5; dy++)
    for (let dx = 0; dx < w; dx++) {
      const edge = dy === 0 || dy === 4 || dx === 0 || dx === w - 1;
      if (edge) c.set(x0 + dx, y + dy, OUTLINE);
      else if (dx - 1 < fill) c.set(x0 + dx, y + dy, dy === 1 ? ramp[0] : ramp[1]);
      else c.set(x0 + dx, y + dy, hex("#2a2440"));
    }
}

function paintIcon(c: Canvas, icon: PixelIcon, x0: number, y0: number): void {
  for (let y = 0; y < icon.height; y++) {
    const row = icon.rows[y] ?? "";
    for (let x = 0; x < icon.width; x++) {
      const ch = row[x] ?? ".";
      const col = icon.palette?.[ch];
      if (col) c.set(x0 + x, y0 + y, hex(col));
    }
  }
}

/** Pop-up text, each glyph pixel drawn as a 2x2 block with a 1 px outline. */
function paintText(c: Canvas, text: string, x0: number, y0: number, tone: [RGB, RGB]): void {
  const pixels: Array<[number, number, RGB]> = [];
  let x = x0;
  for (const ch of text) {
    const g = GLYPHS[ch];
    if (g) {
      g.forEach((row, gy) => {
        for (let gx = 0; gx < row.length; gx++)
          if (row[gx] === "#")
            for (const [ox, oy] of [
              [0, 0],
              [1, 0],
              [0, 1],
              [1, 1],
            ] as const)
              pixels.push([x + gx * 2 + ox, y0 + gy * 2 + oy, gy < 2 ? tone[0] : tone[1]]);
      });
    }
    x += ((g?.[0]?.length ?? 3) + 1) * 2;
  }
  const on = new Set(pixels.map(([px, py]) => `${px},${py}`));
  for (const [px, py] of pixels)
    for (const [ox, oy] of [
      [1, 0],
      [-1, 0],
      [0, 1],
      [0, -1],
      [1, 1],
      [-1, 1],
      [1, -1],
      [-1, -1],
    ] as const)
      if (!on.has(`${px + ox},${py + oy}`)) c.set(px + ox, py + oy, OUTLINE);
  for (const [px, py, col] of pixels) c.set(px, py, col);
}

/** The RGBA pixels of one frame (SCENE_W x SCENE_H). Pure and deterministic. */
export function renderSceneFrame(
  scene: Scene,
  frame: SceneFrame,
  sprites: ReadonlyArray<Sprite | null>,
  biome: BiomeId,
): Uint8ClampedArray {
  const c = new Canvas();
  paintBackdrop(c, BIOME_TINTS[biome] ?? BIOME_TINTS.jungle);
  const slots = sceneLayout(scene);
  const order = drawOrder(slots);
  const heads: Array<{ cx: number; top: number }> = [];
  for (const i of order) {
    const slot = slots[i];
    const f = frame.fighters[i];
    if (!slot || !f) continue;
    const sprite = sprites[i] ?? null;
    const bounds = sprite ? spriteBounds(sprite) : { top: 20, bottom: 47 };
    const cx = slot.cx + f.dx;
    const footY = slot.footY;
    if (f.visible > 0) paintShadow(c, slot.cx, footY, -f.dy);
    if (sprite && f.visible > 0) {
      const mirror = scene.fighters[i]?.side === "defender";
      paintSprite(
        c,
        sprite,
        cx - SPRITE / 2,
        footY - bounds.bottom + f.dy,
        mirror,
        f.flash,
        f.visible,
      );
    }
    heads[i] = { cx: slot.cx, top: footY - (bounds.bottom - bounds.top) + f.dy };
  }
  // Bars and icons above every sprite, so a back creature's bar is never hidden.
  for (const i of order) {
    const f = frame.fighters[i];
    const head = heads[i];
    const fighter = scene.fighters[i];
    if (!f || !head || !fighter || f.visible <= 0) continue;
    const barY = Math.max(0, head.top - 7);
    paintBar(c, head.cx, barY, f.hp, fighter.maxHp);
    const icon = f.status ? STATUS_ICONS[f.status as StatusId] : undefined;
    if (icon) paintIcon(c, icon, head.cx - 8, Math.max(0, barY - 17 - f.statusDrop));
  }
  for (const p of frame.popups) {
    const head = heads[p.fighter];
    if (!head) continue;
    const w = textWidth(p.text);
    const y = Math.max(1, head.top + 2 - p.rise);
    const x = Math.max(1, Math.min(SCENE_W - w - 1, Math.round(head.cx - w / 2)));
    paintText(c, p.text, x, y, TONES[p.tone] ?? (TONES.dmg as [RGB, RGB]));
  }
  return c.data;
}

// --- Sprites -----------------------------------------------------------------

async function founderPixels(src: string): Promise<Uint8ClampedArray> {
  const img = new Image();
  img.src = src;
  await img.decode();
  const canvas = Object.assign(document.createElement("canvas"), { width: SPRITE, height: SPRITE });
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new Error("2D canvas unavailable");
  ctx.drawImage(img, 0, 0);
  return ctx.getImageData(0, 0, SPRITE, SPRITE).data;
}

/** Each fighter's 48x48 sprite (species founder art or genome); null when it cannot be drawn. */
export async function loadSceneSprites(scene: Scene): Promise<Array<Sprite | null>> {
  return Promise.all(
    scene.fighters.map(async (f) => {
      const source = creatureArtSource({ speciesId: f.speciesId as CreatureSpeciesId });
      const look = evolutionLook(f);
      try {
        if (source.kind === "genome") {
          const pixels = await genomeSprite(source.genome);
          return { data: look ? evolvedSpritePixels(pixels, look) : pixels };
        }
        if (source.kind === "founder") {
          const pixels = await founderPixels(source.src);
          return { data: look ? evolvedSpritePixels(pixels, look) : pixels };
        }
      } catch {
        // Drawn without a sprite: bars, numbers and the text log still show.
      }
      return null;
    }),
  );
}

// --- The view ----------------------------------------------------------------

export function prefersReducedMotion(): boolean {
  return (
    typeof globalThis.matchMedia === "function" &&
    globalThis.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

/**
 * The replay block for the den card: the canvas, a caption, Play/Pause, Skip
 * and Replay, and the full text log. With reduced motion it shows only the
 * final frame and the log, and never starts a timer.
 */
export function createReplayView(
  scene: Scene,
  biome: BiomeId,
  options: { reducedMotion?: boolean; lines?: string[] } = {},
): { root: HTMLElement; destroy(): void } {
  const reduced = options.reducedMotion ?? prefersReducedMotion();
  const frames = sceneFrames(scene);
  const root = document.createElement("div");
  root.className = "replay";
  root.dataset.replay = reduced ? "static" : "animated";
  const canvas = document.createElement("canvas");
  canvas.width = SCENE_W;
  canvas.height = SCENE_H;
  canvas.style.width = `${SCENE_W * SCENE_SCALE}px`;
  canvas.style.height = `${SCENE_H * SCENE_SCALE}px`;
  canvas.className = "pixel-art replay-stage";
  canvas.setAttribute("role", "img");
  canvas.setAttribute("aria-label", "Battle replay");
  const caption = document.createElement("p");
  caption.className = "row note replay-caption";
  root.append(canvas, caption);

  let sprites: Array<Sprite | null> = scene.fighters.map(() => null);
  let index = reduced ? frames.length - 1 : 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let playing = false;
  let destroyed = false;

  const paint = () => {
    const frame = frames[index];
    if (!frame) return;
    const ctx = canvas.getContext("2d");
    if (ctx) {
      const image = ctx.createImageData(SCENE_W, SCENE_H);
      image.data.set(renderSceneFrame(scene, frame, sprites, biome));
      ctx.putImageData(image, 0, 0);
    }
    canvas.dataset.frame = String(index);
    caption.textContent = frame.caption;
  };

  const btns = document.createElement("div");
  btns.className = "btns";
  const button = (label: string, action: string) => {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = label;
    b.dataset.replayAction = action;
    btns.append(b);
    return b;
  };
  const stop = () => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
    playing = false;
  };
  const sync = () => {
    playBtn.textContent = playing ? "Pause" : index >= frames.length - 1 ? "Replay" : "Play";
    skipBtn.disabled = index >= frames.length - 1;
  };
  const tick = () => {
    timer = null;
    if (index >= frames.length - 1) {
      playing = false;
      sync();
      return;
    }
    index += 1;
    paint();
    timer = setTimeout(tick, SCENE_TICK_MS);
    if (index >= frames.length - 1) sync();
  };
  const play = () => {
    if (destroyed) return;
    if (index >= frames.length - 1) index = 0;
    playing = true;
    paint();
    timer = setTimeout(tick, SCENE_TICK_MS);
    sync();
  };
  const playBtn = button("Play", "play");
  const skipBtn = button("Skip", "skip");
  playBtn.addEventListener("click", () => {
    if (playing) stop();
    else play();
    sync();
  });
  skipBtn.addEventListener("click", () => {
    stop();
    index = frames.length - 1;
    paint();
    sync();
  });

  const log = document.createElement(reduced ? "div" : "details");
  log.className = "replay-log";
  log.dataset.lastBattleLog = "";
  if (!reduced)
    log.append(Object.assign(document.createElement("summary"), { textContent: "Battle log" }));
  for (const line of options.lines ?? sceneTextLines(scene)) {
    const p = document.createElement("p");
    p.className = "row note";
    p.textContent = line;
    log.append(p);
  }
  if (!reduced) root.append(btns);
  root.append(log);

  paint();
  sync();
  void loadSceneSprites(scene).then((loaded) => {
    // The card may have closed (or moved to another den) while sprites
    // loaded: a destroyed view must not paint or start its timer.
    if (destroyed) return;
    sprites = loaded;
    paint();
    if (!reduced && !playing && index === 0) play();
  });

  return {
    root,
    destroy: () => {
      destroyed = true;
      stop();
    },
  };
}
