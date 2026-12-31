// Grand landmark lairs (ADR-0044): one hand-composed great lair per biome for
// the 24 landmark sites, drawn with the same parts and style rules as den
// lairs, scaled up and dressed. The domain seeds small variations, the owner
// tribe plants its banner on top (none while unheld).
import type { BiomeId, TribeId } from "@wildweb/shared";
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
  SIDES,
  skirt,
  TOPS,
  tideTrim,
  useCanvas,
} from "./kit";
import { ellipseFn } from "./sketch";

const baseOf = (biome: BiomeId, name: string) => {
  const hit = BASES[biome].find(([n]) => n === name);
  if (!hit) throw new Error(`no base ${name}`);
  return hit[1];
};

function canopy(c: Ctx, cx: number, cy: number, rx: number, ry: number, n: number): void {
  const leaf = ramp4(hex("#3c8f3a"));
  const deep = ramp4(hex("#2c6e34"));
  const blobs: [number, number, number][] = [];
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2 + c.rng() * 0.4;
    const rr = 0.35 + c.rng() * 0.6;
    blobs.push([
      cx + Math.cos(a) * rx * rr,
      cy + Math.sin(a) * ry * rr * 0.8,
      (0.2 + c.rng() * 0.12) * Math.min(rx, ry * 1.6),
    ]);
  }
  blobs.push([cx, cy + ry * 0.2, ry * 0.6]);
  // Grow outward from the trunk top so every blob has something to rest on.
  blobs.sort(
    (p, q) => Math.hypot(p[0] - cx, p[1] - (cy + ry)) - Math.hypot(q[0] - cx, q[1] - (cy + ry)),
  );
  blobs.forEach(([bx, by, r], i) => {
    const m = c.sk.mask(bx - r, by - r, bx + r, by + r, ellipseFn(bx, by, r, r * 0.86));
    c.sk.fill(`canopy-${i}`, m, i % 3 === 0 ? deep : leaf, { attach: true, texture: 0.3 });
  });
  // Leaf clusters: highlight tufts on the lit side, vines hanging below.
  for (let i = 0; i < n * 3; i++) {
    const x = Math.round(cx - rx + c.rng() * rx * 2);
    const top = c.sk.topAt(x);
    if (top < 0 || top > cy + ry) continue;
    const y = top + 2 + Math.floor(c.rng() * 6);
    c.sk.dot(x, y, leaf[0]);
    c.sk.dot(x + 1, y, leaf[0]);
    c.sk.dot(x, y + 1, leaf[1]);
  }
  for (let i = 0; i < 9; i++) {
    const x = Math.round(cx - rx * 0.8 + c.rng() * rx * 1.6);
    let y = Math.round(cy + ry * 0.55);
    while (y < c.sk.h - 1 && c.sk.filled(x, y + 1) && y < cy + ry * 1.2) y++;
    const len = 6 + Math.floor(c.rng() * 12);
    const m = c.sk.mask(x, y, x, y + len, () => true);
    c.sk.fill(`vine-${i}`, m, deep, { attach: true, flat: 2 });
  }
  // Glowfruit.
  for (let i = 0; i < 7; i++) {
    const x = Math.round(cx - rx * 0.7 + c.rng() * rx * 1.4);
    const y = Math.round(cy - ry * 0.3 + c.rng() * ry * 0.9);
    if (!c.sk.filled(x, y)) continue;
    c.sk.dot(x, y, hex("#ffd86a"));
    c.sk.dot(x, y + 1, hex("#e89a3a"));
  }
}

function withS(c: Ctx, S: number, fn: () => void): void {
  const old = c.S;
  c.S = S;
  fn();
  c.S = old;
}

const K = 1.3;
const GRAND: Record<BiomeId, (c: Ctx, cx: number, g: number) => void> = {
  jungle: (c, cx, g) => {
    skirt(c, 52);
    baseOf("jungle", "root-hollow")(c);
    entrance(c);
    const top = c.btop;
    canopy(c, cx, top - 26, 100, 52, 34);
    withS(c, 1.6, () => {
      SIDES.jungle[0]!(c, cx - 52 * K, g - 1, -1);
      SIDES.jungle[1]!(c, cx + 48 * K, g - 1, 1);
      SIDES.jungle[2]!(c, cx + 58 * K, g - 1, 1);
    });
  },
  swamp: (c, cx, g) => {
    skirt(c, 56);
    baseOf("swamp", "mud-dome")(c);
    entrance(c);
    // Side burrows and a drowned willow leaning over the mound.
    ownHole(c, cx - 30 * K, g - 12, 4, 5);
    ownHole(c, cx + 26 * K, g - 9, 3.5, 4);
    const trunk = ramp4(hex("#4e4232"));
    const t = c.sk.mask(
      cx + 30 * K,
      g - 70,
      cx + 40 * K,
      g - 1,
      (x, y) =>
        Math.abs(x + 0.5 - (cx + 35 * K - (g - y) * 0.08)) <=
        3 + (y > g - 12 ? (y - (g - 12)) * 0.5 : 0),
    );
    c.sk.fill("willow-trunk", t, trunk, { attach: true });
    const willow = ramp4(hex("#5f7d3c"));
    for (let i = 0; i < 7; i++) {
      const bx = cx + 18 * K + i * 6 - 6 + (c.rng() - 0.5) * 6;
      const by = g - 74 + (c.rng() - 0.5) * 10;
      const m = c.sk.mask(bx - 12, by - 10, bx + 12, by + 10, ellipseFn(bx, by, 12, 9));
      c.sk.fill(`willow-${i}`, m, willow, { attach: true });
    }
    for (let x = cx + 6 * K; x < cx + 72 * K; x += 3) {
      const top = c.sk.topAt(x);
      if (top < 0 || top > g - 60) continue;
      let y = top;
      while (c.sk.filled(x, y + 1) && y < g - 50) y++;
      const m = c.sk.mask(x, y, x, y + 10 + ((x * 7) % 9), () => true);
      c.sk.fill(`strand-${x}`, m, willow, { attach: true, flat: 2 });
    }
    withS(c, 1.5, () => {
      TOPS.swamp[0]!(c, cx - 8 * K, c.sk.topAt(cx - 8 * K) + 1, -1);
      SIDES.swamp[1]!(c, cx - 56 * K, g - 1, -1);
    });
  },
  bazaar: (c, cx, g) => {
    skirt(c, 58);
    baseOf("bazaar", "sandstone-burrow")(c);
    entrance(c);
    // Upper burrows with awnings cut into the mesa.
    for (const [dx, dy] of [
      [-22, 26],
      [18, 34],
    ] as const) {
      ownHole(c, cx + dx, g - dy, 5, 6);
      const cloth = ramp4(hex(dx < 0 ? "#c8482a" : "#3a7fb0"));
      const stripe = ramp4(hex("#efe1b8"));
      for (let x = cx + dx - 9; x <= cx + dx + 9; x++)
        for (let y = g - dy - 10; y <= g - dy - 7; y++)
          if (c.sk.filled(x, y))
            c.sk.dot(
              x,
              y,
              (Math.floor((x - cx - dx + 9) / 3) % 2 ? stripe : cloth)[y === g - dy - 10 ? 0 : 1],
            );
    }
    withS(c, 1.6, () => {
      SIDES.bazaar[0]!(c, cx - 58 * K, g - 1, -1);
      SIDES.bazaar[0]!(c, cx - 48 * K, g - 1, -1);
      TOPS.bazaar[0]!(c, cx - 10 * K, c.sk.topAt(cx - 10 * K) + 1, 1);
    });
    // A lone palm beside the warren.
    const palmX = cx + 60 * K;
    const trunk = ramp4(hex("#8a6a3e"));
    const t = c.sk.mask(
      palmX - 8,
      g - 60,
      palmX + 2,
      g - 1,
      (x, y) => Math.abs(x + 0.5 - (palmX - ((g - y) / 60) ** 2 * 8)) <= 1.6,
    );
    if (c.sk.fill("palm-trunk", t, trunk, { attach: true })) {
      const frond = ramp4(hex("#5e9a3a"));
      for (const a of [-2.7, -2.1, -1.4, -0.7, -0.1, 0.5]) {
        const m = c.sk.mask(palmX - 30, g - 80, palmX + 22, g - 40, (x, y) => {
          const dx = x + 0.5 - (palmX - 8);
          const dy = y + 0.5 - (g - 60);
          const t2 = dx * Math.cos(a) + dy * Math.sin(a);
          const d = Math.abs(-dx * Math.sin(a) + dy * Math.cos(a) - (t2 * t2) / 60);
          return t2 > 0 && t2 < 20 && d < 2.2 * (1 - t2 / 22) + 0.5;
        });
        c.sk.fill(`frond-${a}`, m, frond, { attach: true });
      }
    }
  },
  caverns: (c, cx, g) => {
    skirt(c, 56);
    baseOf("caverns", "crystal-rock")(c);
    c.entrance = "arch";
    entrance(c);
    withS(c, 2.6, () => {
      TOPS.caverns[0]!(c, cx - 8 * K, c.sk.topAt(cx - 8 * K) + 2, -1);
      TOPS.caverns[0]!(c, cx + 16 * K, c.sk.topAt(cx + 16 * K) + 2, 1);
    });
    withS(c, 1.6, () => {
      SIDES.caverns[0]!(c, cx - 50 * K, g - 1, -1);
      SIDES.caverns[1]!(c, cx + 50 * K, g - 1, 1);
      SIDES.caverns[2]!(c, cx + 60 * K, g - 1, 1);
    });
    // Glow spilling from the cave mouth.
    for (let y = g - 4; y < g + 3; y++)
      for (let x = Math.round(c.ex - 10); x <= c.ex + 10; x++)
        if (c.sk.filled(x, y) && (x + y) % 2 === 0 && Math.abs(x - c.ex) < 10 - (g - y))
          c.sk.dot(x, y, hex("#5fe6e8"));
  },
  reef: (c, cx, g) => {
    skirt(c, 58);
    baseOf("reef", "conch-grotto")(c);
    withS(c, 2.2, () => {
      SIDES.reef[1]!(c, cx - 52 * K, g - 1, -1);
      SIDES.reef[1]!(c, cx + 52 * K, g - 1, 1);
      SIDES.reef[1]!(c, cx + 62 * K, g - 1, 1);
    });
    withS(c, 1.5, () => {
      SIDES.reef[0]!(c, cx - 40 * K, g - 1, -1);
      SIDES.reef[0]!(c, cx + 40 * K, g - 1, 1);
    });
  },
  highlands: (c, cx, g) => {
    skirt(c, 56);
    baseOf("highlands", "cairn-burrow")(c);
    entrance(c);
    // A capstone and standing stones.
    const cap = c.sk.mask(
      cx - 14 * K,
      c.btop - 10,
      cx + 14 * K,
      c.btop + 2,
      ellipseFn(cx, c.btop - 3, 14, 6),
    );
    c.sk.fill("capstone", cap, ramp4(hex("#9a9aa2")), { attach: true });
    for (const dx of [-54, 50]) {
      const m = c.sk.mask(
        cx + dx - 5,
        g - 26,
        cx + dx + 5,
        g - 1,
        (x, y) => Math.abs(x + 0.5 - (cx + dx)) <= 4.5 - Math.max(0, (g - 20 - y) * 0.4),
      );
      c.sk.fill(`standing-${dx}`, m, ramp4(hex("#86868e")), { attach: true });
    }
    withS(c, 1.6, () => {
      SIDES.highlands[2]!(c, cx - 36 * K, g - 1, -1);
      SIDES.highlands[1]!(c, cx + 36 * K, g - 1, 1);
    });
  },
};

export const LANDMARK_KIT_VERSION = 1;

/** The grand lair for a landmark site. */
export function composeLandmark(domain: string, biome: BiomeId, tribe: TribeId | null): LairArt {
  const { cx, ground } = useCanvas(320, 300, 280);
  const S = biome === "jungle" ? 3.2 : 3.5;
  const c = newCtx(`landmark:v${LANDMARK_KIT_VERSION}:${domain}`, biome, S);
  GRAND[biome](c, cx, ground);
  if (tribe === "mossborn") mossTrim(c);
  else if (tribe === "emberclaw") emberTrim(c);
  else if (tribe === "tidewalkers") tideTrim(c);
  if (tribe) {
    const keep = c.S;
    c.S = 2;
    banner(c, tribe);
    c.S = keep;
  }
  c.sk.outline();
  const art = finish(c.sk, [...c.sk.kept], c);
  useCanvas(144, 136, 120);
  return art;
}
