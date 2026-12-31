// Small map icons for landmark lairs in the World and Region views (ADR-0044):
// a miniature of each biome's grand lair with the owner's banner, drawn with
// the same Sketch rules (tinted outline, 4-tone ramps, top-left light).
import { type BiomeId, TRIBES, type TribeId } from "@wildweb/shared";
import { hex } from "../pix";
import { ramp4 } from "../style";
import { ellipseFn, Sketch } from "./sketch";

export interface IconArt {
  w: number;
  h: number;
  data: Uint8ClampedArray;
  anchorX: number;
  anchorY: number;
}

const MAT: Record<BiomeId, string> = {
  swamp: "#6e5c3c",
  bazaar: "#d4985a",
  caverns: "#5c5672",
  reef: "#f0c4a4",
  jungle: "#3f9a40",
  highlands: "#8a8c92",
};

/** size 0: World view (~13 px), 1: Region view (~24 px). */
export function landmarkIcon(biome: BiomeId, tribe: TribeId | null, size: 0 | 1): IconArt {
  const k = size === 0 ? 0.55 : 1;
  const W = 40;
  const H = 44;
  const G = 38;
  const cx = 18;
  const sk = new Sketch(W, H, G);
  const main = ramp4(hex(MAT[biome]));
  const r = (v: number): number => v * k;
  if (biome === "jungle") {
    const trunk = sk.mask(
      cx - r(3),
      G - r(10),
      cx + r(3),
      G - 1,
      (x, y) => Math.abs(x + 0.5 - cx) <= r(2.2) + (y > G - r(4) ? (y - (G - r(4))) * 0.7 : 0),
    );
    sk.fill("trunk", trunk, ramp4(hex("#6c4a2e")));
    const can = sk.mask(
      cx - r(11),
      G - r(24),
      cx + r(11),
      G - r(8),
      ellipseFn(cx, G - r(16), r(11), r(8)),
    );
    sk.fill("canopy", can, main, { attach: true });
  } else if (biome === "bazaar") {
    const m = sk.mask(
      cx - r(11),
      G - r(14),
      cx + r(11),
      G - 1,
      (x, y) => Math.abs(x + 0.5 - cx) <= r(8) + (y - (G - r(14))) * 0.25,
    );
    sk.fill("mesa", m, main);
  } else if (biome === "caverns") {
    const m = sk.mask(
      cx - r(11),
      G - r(12),
      cx + r(11),
      G - 1,
      (x, y) => y < G && ellipseFn(cx, G, r(11), r(12))(x, y),
    );
    sk.fill("rock", m, main);
    const cr = sk.mask(
      cx - r(3),
      G - r(21),
      cx + r(3),
      G - r(9),
      (x, y) => Math.abs(x + 0.5 - cx) <= r(2.6) * Math.min(1, (y - (G - r(21))) / r(4)),
    );
    sk.fill("crystal", cr, ramp4(hex("#45d0dc")), { attach: true, light: 0.15 });
  } else if (biome === "reef") {
    const m = sk.mask(
      cx - r(12),
      G - r(12),
      cx + r(14),
      G - 1,
      (x, y) =>
        y < G &&
        (ellipseFn(cx - r(2), G - r(6), r(10), r(6.5))(x, y) ||
          (x > cx + r(4) && Math.abs(y + 0.5 - (G - r(7))) <= (cx + r(14) - x) * 0.45)),
    );
    sk.fill("shell", m, main);
    const hole = sk.mask(
      cx - r(10),
      G - r(10),
      cx - r(4),
      G - 2,
      ellipseFn(cx - r(7), G - r(6), r(2.6), r(4)),
    );
    sk.fill("hole", hole, ramp4(hex("#2a1c26")), { flat: 3 });
  } else if (biome === "highlands") {
    const rows = [
      [0, 10, 4],
      [-5, 5, 3.5],
      [5, 5, 3.5],
      [0, 13, 3.2],
    ] as const;
    for (const [dx, up, rr] of [
      [-5, 3.5, 4.2],
      [5, 3.5, 4.2],
      [0, 9.5, 4.2],
      [0, 15, 3.2],
    ] as const)
      sk.fill(
        `stone${dx}${up}`,
        sk.mask(
          cx + r(dx) - r(rr) - 1,
          G - r(up) - r(rr),
          cx + r(dx) + r(rr) + 1,
          G - 1,
          (x, y) => y < G && ellipseFn(cx + r(dx), G - r(up), r(rr) + 0.6, r(rr) * 0.85)(x, y),
        ),
        main,
        { attach: true },
      );
    void rows;
  } else {
    const m = sk.mask(
      cx - r(12),
      G - r(11),
      cx + r(12),
      G - 1,
      (x, y) => y < G && ellipseFn(cx, G, r(12), r(11))(x, y),
    );
    sk.fill("mound", m, main);
    const cap = sk.mask(
      cx - r(8),
      G - r(12),
      cx + r(8),
      G - r(6),
      (x, y) => m.has(x, y + 1) && y < G - r(7),
    );
    sk.fill("thatch", cap, ramp4(hex("#a89a58")), { attach: true });
  }
  if (biome !== "reef" && size === 1) {
    const hole = sk.mask(cx - 3, G - 5, cx + 3, G - 1, ellipseFn(cx, G - 1, 2.6, 4));
    sk.fill("door", hole, ramp4(hex("#2a1c26")), { flat: 3 });
  }
  let top = G;
  for (let x = cx - 2; x <= cx + 4; x++) {
    const t = sk.topAt(x);
    if (t >= 0) top = Math.min(top, t);
  }
  const poleTop = top - (size === 0 ? 6 : 10);
  const px = cx + 1;
  sk.fill(
    "pole",
    sk.mask(px, poleTop, px, top + 1, () => true),
    ramp4(hex("#6e4a2a")),
    { flat: 1 },
  );
  const cloth = ramp4(tribe ? hex(TRIBES[tribe].colour) : hex("#c8c2b4"));
  const fw = size === 0 ? 4 : 7;
  const fh = size === 0 ? 3 : 5;
  sk.fill(
    "flag",
    sk.mask(px + 1, poleTop, px + fw, poleTop + fh - 1, () => true),
    cloth,
    { attach: true, light: 0.1 },
  );
  sk.outline();
  let x0 = W;
  let y0 = H;
  let x1 = -1;
  let y1 = -1;
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++)
      if (sk.col[(y * W + x) * 4 + 3]! > 0) {
        x0 = Math.min(x0, x);
        y0 = Math.min(y0, y);
        x1 = Math.max(x1, x);
        y1 = Math.max(y1, y);
      }
  const w = x1 - x0 + 1;
  const h = y1 - y0 + 1;
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++)
    data.set(sk.col.subarray(((y + y0) * W + x0) * 4, ((y + y0) * W + x0 + w) * 4), y * w * 4);
  return { w, h, data, anchorX: cx - x0, anchorY: G - y0 };
}
