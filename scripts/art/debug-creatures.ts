// Debug sheet for procedurally composed creatures (ADR-0039):
//   node --import ./scripts/art/ts-hooks.mjs scripts/art/debug-creatures.ts <out.png> <seed> [index...]
// Each cell shows one wild creature `randomGenome("<seed>:<index>")` at 6x:
// left, the work-canvas layout (every part tinted by slot with its bounding
// box, sockets as white crosses, the ground line in red); right, the final
// 48 px sprite with its bounds (yellow), the ground row (red) and any pixel
// that is not connected to the main silhouette (magenta). Requires ImageMagick 7.

import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  CREATURE_PARTS,
  type CreatureGenome,
  founderGenome,
  genomeToRecipe,
  getBase,
  PART_SLOTS,
  type RgbaImage,
  randomGenome,
  renderCreature,
} from "../../shared/src/index.ts";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

export function loadAtlas(): RgbaImage {
  const atlasFile = path.join(ROOT, "extension/public", CREATURE_PARTS.atlas.src);
  return {
    width: CREATURE_PARTS.atlas.width,
    height: CREATURE_PARTS.atlas.height,
    data: execFileSync("magick", [atlasFile, "-depth", "8", "rgba:-"]),
  };
}

const SLOT_COLOURS: Record<string, [number, number, number]> = {
  body: [150, 150, 150],
  head: [230, 80, 80],
  crest: [250, 220, 60],
  wings: [90, 200, 250],
  tail: [120, 230, 120],
  frontLimbs: [240, 140, 240],
  backLimbs: [160, 110, 250],
};

const S = 6;
const WORK_VIEW = 64; // work-canvas window shown (centred on the creature)
const CELL_W = (WORK_VIEW + 48 + 4) * S;
const CELL_H = WORK_VIEW * S;

export function debugSheet(
  file: string,
  genomes: CreatureGenome[],
  atlas: RgbaImage,
  cols = 4,
): void {
  const rows = Math.ceil(genomes.length / cols);
  const w = cols * CELL_W;
  const h = rows * CELL_H;
  const buf = Buffer.alloc(w * h * 4);
  for (let i = 0; i < w * h; i++) buf.set([20, 26, 44, 255], i * 4);
  const put = (x: number, y: number, c: readonly number[]) => {
    if (x < 0 || y < 0 || x >= w || y >= h) return;
    buf.set([c[0] as number, c[1] as number, c[2] as number, 255], (y * w + x) * 4);
  };
  genomes.forEach((genome, n) => {
    const cx = (n % cols) * CELL_W;
    const cy = Math.floor(n / cols) * CELL_H;
    const recipe = genomeToRecipe(genome);
    const render = renderCreature(recipe, atlas);
    const { layout } = render;
    // Window on the work canvas around the layout.
    const xs = layout.parts.flatMap((l) => [l.dx, l.dx + l.img.w]);
    const ys = layout.parts.flatMap((l) => [l.dy, l.dy + l.img.h]);
    const ox = Math.round((Math.min(...xs) + Math.max(...xs)) / 2 - WORK_VIEW / 2);
    const oy = Math.round((Math.min(...ys) + Math.max(...ys)) / 2 - WORK_VIEW / 2);
    const block = (x: number, y: number, c: readonly number[]) => {
      if (x < 0 || y < 0 || x >= WORK_VIEW || y >= WORK_VIEW) return;
      for (let k = 0; k < S * S; k++) put(cx + x * S + (k % S), cy + y * S + Math.floor(k / S), c);
    };
    for (let x = 0; x < WORK_VIEW; x++) block(x, layout.ground - oy, [110, 30, 40]);
    for (const l of layout.parts) {
      const col = SLOT_COLOURS[l.slot] as [number, number, number];
      const lw = l.img.w;
      const lh = l.img.h;
      for (let y = 0; y < lh; y++) {
        for (let x = 0; x < lw; x++) {
          const c = l.img.codes[y * lw + x] as number;
          if (c < 0) continue;
          const overlap = l.img.overlap[y * lw + x] === 1;
          const k = c === 0 ? 0.45 : overlap ? 0.3 : 1;
          block(
            l.dx + x - ox,
            l.dy + y - oy,
            col.map((v) => Math.round(v * k)),
          );
        }
      }
      const bx = (l.dx - ox) * S;
      const by = (l.dy - oy) * S;
      for (let x = 0; x < lw * S; x++) {
        put(cx + bx + x, cy + by, col);
        put(cx + bx + x, cy + by + lh * S - 1, col);
      }
      for (let y = 0; y < lh * S; y++) {
        put(cx + bx, cy + by + y, col);
        put(cx + bx + lw * S - 1, cy + by + y, col);
      }
    }
    // Sockets of the body, as white crosses.
    const bodyLayer = recipe.layers.find((l) => l.slot === "body");
    const placedBody = layout.parts.find((l) => l.slot === "body");
    const sockets = getBase(genome.body).parts.body.sockets ?? {};
    if (bodyLayer && placedBody) {
      for (const p of Object.values(sockets)) {
        if (!p) continue;
        const sx = (placedBody.dx + p[0] - ox) * S + S / 2;
        const sy = (placedBody.dy + p[1] - oy) * S + S / 2;
        for (let d = -S; d <= S; d++) {
          put(cx + sx + d, cy + sy, [255, 255, 255]);
          put(cx + sx, cy + sy + d, [255, 255, 255]);
        }
      }
    }
    // Final sprite with bounds, ground row and disconnected pixels.
    const fx = cx + (WORK_VIEW + 2) * S;
    const fy = cy + Math.round((WORK_VIEW - 48) / 2) * S;
    const main = mainIsland(render.codes);
    for (let y = 0; y < 48; y++) {
      for (let x = 0; x < 48; x++) {
        const i = y * 48 + x;
        let c: readonly number[] = [26, 34, 56];
        if (y === render.ground) c = [90, 30, 40];
        const [x0, y0, x1, y1] = render.bounds;
        if ((x === x0 - 1 || x === x1 + 1) && y >= y0 && y <= y1) c = [200, 180, 60];
        if ((y === y0 - 1 || y === y1 + 1) && x >= x0 && x <= x1) c = [200, 180, 60];
        if ((render.pixels[i * 4 + 3] as number) > 0) {
          c = main[i]
            ? [render.pixels[i * 4], render.pixels[i * 4 + 1], render.pixels[i * 4 + 2]].map(Number)
            : [255, 0, 255];
        }
        for (let k = 0; k < S * S; k++)
          put(fx + x * S + (k % S), fy + y * S + Math.floor(k / S), c);
      }
    }
  });
  execFileSync("magick", ["-size", `${w}x${h}`, "-depth", "8", "rgba:-", file], { input: buf });
}

/** 1 for pixels in the largest 8-connected island of the sprite. */
function mainIsland(codes: Int16Array): Uint8Array {
  const label = new Int32Array(48 * 48).fill(-1);
  const sizes: number[] = [];
  for (let s = 0; s < 48 * 48; s++) {
    if ((codes[s] as number) < 0 || label[s] !== -1) continue;
    const id = sizes.length;
    const stack = [s];
    label[s] = id;
    let n = 0;
    while (stack.length) {
      const i = stack.pop() as number;
      n++;
      for (let dy = -1; dy <= 1; dy++)
        for (let dx = -1; dx <= 1; dx++) {
          const x = (i % 48) + dx;
          const y = Math.floor(i / 48) + dy;
          if (x < 0 || y < 0 || x >= 48 || y >= 48) continue;
          const j = y * 48 + x;
          if ((codes[j] as number) >= 0 && label[j] === -1) {
            label[j] = id;
            stack.push(j);
          }
        }
    }
    sizes.push(n);
  }
  const best = sizes.indexOf(Math.max(...sizes));
  return Uint8Array.from(label, (l) => (l === best ? 1 : 0));
}

void PART_SLOTS;

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const out = path.resolve(process.argv[2] ?? "creature-debug.png");
  const seed = process.argv[3] ?? "wildweb";
  const args = process.argv.slice(4);
  const list = args.length > 0 ? args : Array.from({ length: 16 }, (_, i) => String(i));
  debugSheet(
    out,
    list.map((a) => (seed === "founder" ? founderGenome(a) : randomGenome(`${seed}:${a}`))),
    loadAtlas(),
  );
}
