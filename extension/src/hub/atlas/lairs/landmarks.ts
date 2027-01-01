// Grand landmark lairs (ADR-0044): one hand-composed great lair per biome for
// the 24 landmark sites, drawn with the same parts and style rules as den
// lairs, scaled up and dressed. The domain seeds small variations, the owner
// tribe plants its banner on top (none while unheld).
import type { BiomeId, TribeId } from "@wildweb/shared";
import {
  BARK,
  crag,
  crystals,
  flora,
  grandConch,
  grandGate,
  grandMangrove,
  grandTree,
  LEAF,
  palm,
  pine,
  STONE,
  warrenFacade,
} from "../close/flora";
import { hashString, mulberry } from "../noise";
import { hex } from "../pix";
import { ramp4 } from "../style";
import {
  BASES,
  banner,
  type Ctx,
  emberTrim,
  entrance,
  finish,
  type LairArt,
  mossTrim,
  newCtx,
  ownHole,
  resetCanvas,
  SIDES,
  skirt,
  TOPS,
  tideTrim,
  useCanvas,
} from "./kit";
import { ellipseFn, SKIRT, type Sketch } from "./sketch";

const GLASS = ramp4(hex("#6fe6ee"));

const baseOf = (biome: BiomeId, name: string) => {
  const hit = BASES[biome].find(([n]) => n === name);
  if (!hit) throw new Error(`no base ${name}`);
  return hit[1];
};

function withS(c: Ctx, S: number, fn: () => void): void {
  const old = c.S;
  c.S = S;
  fn();
  c.S = old;
}

/** Landmarks are drawn larger than den lairs (ADR-0049): every hand-placed offset scales by Q. */
const Q = 1.5;
/**
 * Landmark scale against the trees and rivers (Mikey 2026-12-30: buildings
 * looked far too large). The grand pieces are redrawn at this size (close/
 * spr.ts re-rasterises them), and every hand-placed offset scales with it.
 */
const L = 0.66;
const o = (n: number): number => Math.round(n * L);
const GRAND: Record<BiomeId, (c: Ctx, cx: number, g: number) => void> = {
  jungle: (c, cx, g) => {
    skirt(c, o(78));
    const tree = grandTree(c.biome + c.rng(), L);
    c.sk.stamp("ancient-tree", tree, cx, g, hex("#5e4128"));
    c.bx0 = cx - o(44);
    c.bx1 = cx + o(44);
    c.btop = g - o(140);
    c.ex = cx;
    c.ew = tree.door.w;
    c.eh = tree.door.h;
    c.entrance = "arch";
    entrance(c);
    withS(c, 2.4 * L, () => {
      SIDES.jungle[0]!(c, cx - o(70), g - o(1), -1);
      SIDES.jungle[2]!(c, cx + o(74), g - o(1), 1);
    });
  },
  swamp: (c, cx, g) => {
    skirt(c, o(92));
    const tree = grandMangrove(c.biome + c.rng(), L);
    c.sk.stamp("drowned-mangrove", tree, cx, g, hex("#4c5a44"));
    door(c, cx, g, tree, o(9), o(28));
    c.sk.stamp("reeds-l", flora("swamp", "reeds", 0.2), cx - o(104), g, hex("#4c663e"));
    c.sk.stamp("reeds-r", flora("swamp", "reeds", 0.7), cx + o(98), g + o(1), hex("#4c663e"));
    c.sk.stamp("toadstools", flora("swamp", "mushroom", 0.4), cx + o(80), g + o(1), hex("#8a3a2a"));
  },
  bazaar: (c, cx, g) => {
    skirt(c, o(96));
    const mr = mulberry(hashString(`lm-mesa:${c.rng()}`));
    // A taller upper tier behind the main mesa gives the souk its height.
    c.sk.stamp(
      "mesa-top",
      crag(mr, STONE.warm, 2.2 * L, { mesa: true }),
      cx + o(14),
      g - o(30),
      hex("#8e5636"),
    );
    const mesa = crag(mr, STONE.warm, 3.6 * L, { mesa: true });
    c.sk.stamp("mesa", mesa, cx, g, hex("#8e5636"));
    for (const [dx, dy, col] of warrenFacade(c.biome, L))
      if (c.sk.filled(cx + dx, g + dy)) c.sk.dot(cx + dx, g + dy, col);
    c.bx0 = cx - mesa.ax;
    c.bx1 = cx + mesa.w - mesa.ax;
    c.btop = g - (mesa.ay - topRow(mesa));
    c.ex = cx;
    c.ew = o(13);
    c.eh = o(30);
    c.entrance = "arch";
    entrance(c);
    const leaf = LEAF.dry;
    c.sk.stamp(
      "palm-l",
      palm(mulberry(hashString("lm-palm-a")), leaf, BARK.palm, 2.2 * L),
      cx - o(108),
      g,
      hex("#567a30"),
    );
    c.sk.stamp(
      "palm-r",
      palm(mulberry(hashString("lm-palm-b")), leaf, BARK.palm, 1.4 * L),
      cx + o(104),
      g + o(2),
      hex("#567a30"),
    );
    c.sk.stamp("pots", flora("bazaar", "rock", 0.3), cx + o(30), g + o(2), hex("#623826"));
  },
  caverns: (c, cx, g) => {
    skirt(c, o(92));
    const r = mulberry(hashString(`lm-cave:${c.rng()}`));
    c.sk.stamp(
      "spire-l",
      crag(r, STONE.dark, 2.2 * L, { spire: true }),
      cx - o(74),
      g - o(2),
      hex("#2c2a42"),
    );
    c.sk.stamp(
      "spire-r",
      crag(r, STONE.dark, 1.8 * L, { spire: true }),
      cx + o(80),
      g - o(1),
      hex("#2c2a42"),
    );
    const hill = crag(r, STONE.dark, 3.2 * L);
    c.sk.stamp("cave-hill", hill, cx, g, hex("#2c2a42"));
    c.bx0 = cx - hill.ax;
    c.bx1 = cx + hill.w - hill.ax;
    c.btop = g - (hill.ay - topRow(hill));
    c.ex = cx;
    c.ew = o(15);
    c.eh = o(36);
    c.entrance = "arch";
    entrance(c);
    c.sk.stamp(
      "crystals-l",
      crystals(mulberry(hashString("lm-cr-a")), GLASS, 2.4 * L),
      cx - o(66),
      g + o(1),
      hex("#2aa6c6"),
    );
    c.sk.stamp(
      "crystals-r",
      crystals(mulberry(hashString("lm-cr-b")), GLASS, 1.6 * L),
      cx + o(66),
      g + o(2),
      hex("#2aa6c6"),
    );
    c.sk.stamp("glowcaps", flora("caverns", "mushroom", 0.6), cx + o(92), g + o(2), hex("#2c2a42"));
    // Glow spilling from the cave mouth: a solid two-tone pool on the
    // ground, brightest at the threshold (a 1 px checker read as a stray line).
    for (let y = g; y < g + o(4); y++)
      for (let x = Math.round(c.ex - o(12)); x <= c.ex + o(12); x++) {
        const d = Math.abs(x - c.ex);
        const r = o(10) - (y - g) * 1.6;
        if (c.sk.filled(x, y) && d < r)
          c.sk.dot(x, y, d < r * 0.5 ? hex("#9af4ee") : hex("#4fc6d4"));
      }
  },
  reef: (c, cx, g) => {
    skirt(c, o(96));
    const conch = grandConch(c.biome + c.rng(), L);
    c.sk.stamp("giant-conch", conch, cx, g, hex("#8a3a5c"));
    door(c, cx, g, conch, o(11), o(30));
    c.sk.stamp(
      "palm-r",
      palm(mulberry(hashString("lm-reef-palm")), LEAF.palm, BARK.palm, 2.0 * L),
      cx + o(120),
      g,
      hex("#2c5e2c"),
    );
    c.sk.stamp("coral-l", flora("reef", "bloomBush", 0.3), cx - o(98), g + o(1), hex("#2c6430"));
    c.sk.stamp("coral-r", flora("reef", "bloomBush", 0.8), cx + o(60), g + o(2), hex("#2c6430"));
  },
  highlands: (c, cx, g) => {
    skirt(c, o(92));
    const r = mulberry(hashString(`lm-peak:${c.rng()}`));
    const peak = crag(r, STONE.grey, 4.6 * L, { snow: true });
    c.sk.stamp("peak", peak, cx, g - o(10), hex("#4a4954"));
    c.sk.stamp(
      "pine-l",
      pine(mulberry(hashString("lm-pine-a")), LEAF.pine, BARK.brown, 2.2 * L, true),
      cx - o(92),
      g,
      hex("#193a2e"),
    );
    c.sk.stamp(
      "pine-l2",
      pine(mulberry(hashString("lm-pine-b")), LEAF.pine, BARK.brown, 1.4 * L, true),
      cx - o(112),
      g + o(2),
      hex("#193a2e"),
    );
    c.sk.stamp(
      "pine-r",
      pine(mulberry(hashString("lm-pine-c")), LEAF.pine, BARK.brown, 1.8 * L, true),
      cx + o(96),
      g + o(1),
      hex("#193a2e"),
    );
    const gate = grandGate(c.biome, STONE.slate, L);
    c.sk.stamp("hall-gate", gate, cx, g, hex("#3c3e4c"));
    c.bx0 = cx - peak.ax;
    c.bx1 = cx + peak.w - peak.ax;
    c.btop = g - o(10) - (peak.ay - topRow(peak));
    c.ex = cx;
    c.ew = o(12);
    c.eh = o(44);
    c.entrance = "arch";
    entrance(c);
  },
};

/**
 * Texture for big flat fills (ADR-0078): a pixel deep inside a one-colour
 * area (its whole 5x5 neighbourhood the same colour) takes, in a sparse
 * seeded pattern, the next darker tone of the same hue already used nearby,
 * so shell, mesa and rock faces read as material, never as a flat slab. Only
 * colours already in the art are used (the ramps stay four tones), and the
 * ground skirt below `ground` is left alone.
 */
function breakFlats(sk: Sketch, ground: number): void {
  const { w, col } = sk;
  const h = Math.min(sk.h, ground - 4);
  const at = (x: number, y: number) => (y * w + x) * 4;
  const eq = (i: number, j: number) =>
    col[i] === col[j] &&
    col[i + 1] === col[j + 1] &&
    col[i + 2] === col[j + 2] &&
    col[j + 3]! > 200;
  const lum = (i: number) => col[i]! * 0.3 + col[i + 1]! * 0.59 + col[i + 2]! * 0.11;
  const hue = (i: number) =>
    Math.atan2(Math.sqrt(3) * (col[i + 1]! - col[i + 2]!), 2 * col[i]! - col[i + 1]! - col[i + 2]!);
  const changes: [number, number][] = [];
  for (let y = 2; y < h - 2; y++)
    for (let x = 2; x < w - 2; x++) {
      // Sparse, irregular speckle: pairs of pixels on a skewed lattice.
      const v = (x * 7 + y * 13 + ((x * y) % 5)) % 17;
      if (v !== 0 && v !== 1) continue;
      const i = at(x, y);
      if (col[i + 3]! < 255 || sk.part[y * w + x]! < 0 || sk.part[y * w + x]! >= SKIRT) continue;
      let flat = true;
      for (let dy = -2; dy <= 2 && flat; dy++)
        for (let dx = -2; dx <= 2; dx++)
          if (!eq(i, at(x + dx, y + dy))) {
            flat = false;
            break;
          }
      if (!flat) continue;
      // The nearest darker colour of a close hue within 10 px.
      let best = -1;
      let bd = 1e9;
      const L = lum(i);
      const H = hue(i);
      for (let dy = -10; dy <= 10; dy++)
        for (let dx = -10; dx <= 10; dx++) {
          const xx = x + dx;
          const yy = y + dy;
          if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
          const j = at(xx, yy);
          if (col[j + 3]! < 255 || sk.part[yy * w + xx]! < 0 || sk.part[yy * w + xx]! >= SKIRT)
            continue;
          const dl = L - lum(j);
          if (dl < 8 || dl > 70) continue;
          const dh = Math.abs(H - hue(j));
          if (Math.min(dh, Math.PI * 2 - dh) > 0.5) continue;
          const d = dx * dx + dy * dy + dl;
          if (d < bd) {
            bd = d;
            best = j;
          }
        }
      if (best >= 0) changes.push([i, best]);
    }
  for (const [i, j] of changes) {
    col[i] = col[j]!;
    col[i + 1] = col[j + 1]!;
    col[i + 2] = col[j + 2]!;
  }
}

/** The first opaque row of a sprite (its top). */
function topRow(a: { w: number; h: number; data: Uint8ClampedArray }): number {
  for (let y = 0; y < a.h; y++)
    for (let x = 0; x < a.w; x++) if (a.data[(y * a.w + x) * 4 + 3]! > 127) return y;
  return 0;
}

/** Sets the den hole at a stamped landmark sprite's own door. */
function door(
  c: Ctx,
  cx: number,
  g: number,
  art: {
    ax: number;
    ay: number;
    w: number;
    h: number;
    data: Uint8ClampedArray;
    door: { x: number };
  },
  ew: number,
  eh: number,
): void {
  c.bx0 = cx - art.ax;
  c.bx1 = cx + art.w - art.ax;
  c.btop = g - (art.ay - topRow(art));
  c.ex = cx - art.ax + art.door.x;
  c.ew = ew;
  c.eh = eh;
  c.entrance = "arch";
  entrance(c);
}

export const LANDMARK_KIT_VERSION = 5;

/** The grand lair for a landmark site. */
export function composeLandmark(domain: string, biome: BiomeId, tribe: TribeId | null): LairArt {
  const { cx, ground } = useCanvas(460, 420, 400);
  const S = (biome === "jungle" ? 3.2 : 3.5) * Q * L;
  const c = newCtx(`landmark:v${LANDMARK_KIT_VERSION}:${domain}`, biome, S);
  GRAND[biome](c, cx, ground);
  if (tribe === "mossborn") mossTrim(c, true);
  else if (tribe === "emberclaw") emberTrim(c, true);
  else if (tribe === "tidewalkers") tideTrim(c, true);
  if (tribe) {
    const keep = c.S;
    c.S = 2.6 * L;
    banner(c, tribe);
    c.S = keep;
  }
  breakFlats(c.sk, ground);
  c.sk.outline();
  const art = finish(c.sk, [...c.sk.kept], c);
  resetCanvas();
  return art;
}
