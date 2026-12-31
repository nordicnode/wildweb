// Grand landmark lairs (ADR-0044): one hand-composed great lair per biome for
// the 24 landmark sites, drawn with the same parts and style rules as den
// lairs, scaled up and dressed. The domain seeds small variations, the owner
// tribe plants its banner on top (none while unheld).
import type { BiomeId, TribeId } from "@wildweb/shared";
import { BARK, crystals, grandTree, LEAF, palm, willow } from "../close/flora";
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
import { ellipseFn } from "./sketch";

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
const K = 1.3 * Q;
const GRAND: Record<BiomeId, (c: Ctx, cx: number, g: number) => void> = {
  jungle: (c, cx, g) => {
    skirt(c, 78);
    const tree = grandTree(c.biome + c.rng());
    c.sk.stamp("ancient-tree", tree, cx, g, hex("#5e4128"));
    c.bx0 = cx - 44;
    c.bx1 = cx + 44;
    c.btop = g - 140;
    c.ex = cx;
    c.ew = tree.door.w;
    c.eh = tree.door.h;
    c.entrance = "arch";
    entrance(c);
    withS(c, 2.4, () => {
      SIDES.jungle[0]!(c, cx - 70, g - 1, -1);
      SIDES.jungle[2]!(c, cx + 74, g - 1, 1);
    });
  },
  swamp: (c, cx, g) => {
    skirt(c, 84);
    c.sk.stamp(
      "drowned-willow",
      willow(mulberry(hashString("lm-willow")), LEAF.swamp, BARK.grey, 2.6),
      cx + 44 * K,
      g - 6,
      hex("#4c663e"),
    );
    baseOf("swamp", "mud-dome")(c);
    entrance(c);
    // Side burrows and a drowned willow behind the mound.
    ownHole(c, cx - 30 * K, g - 18, 6, 7);
    ownHole(c, cx + 26 * K, g - 14, 5, 6);
    withS(c, 1.5, () => {
      TOPS.swamp[0]!(c, cx - 8 * K, c.sk.topAt(cx - 8 * K) + 1, -1);
      SIDES.swamp[1]!(c, cx - 56 * K, g - 1, -1);
    });
  },
  bazaar: (c, cx, g) => {
    skirt(c, 87);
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
    // A pair of palms beside the warren.
    c.sk.stamp(
      "palm",
      palm(mulberry(hashString("lm-palm-a")), LEAF.dry, BARK.palm, 2.2),
      cx + 64 * K,
      g,
      hex("#567a30"),
    );
    c.sk.stamp(
      "palm-small",
      palm(mulberry(hashString("lm-palm-b")), LEAF.dry, BARK.palm, 1.2),
      cx + 52 * K,
      g + 2,
      hex("#567a30"),
    );
  },
  caverns: (c, cx, g) => {
    skirt(c, 84);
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
    c.sk.stamp(
      "crystals-l",
      crystals(mulberry(hashString("lm-cr-a")), GLASS, 2.4),
      cx - 48 * K,
      g,
      hex("#2aa6c6"),
    );
    c.sk.stamp(
      "crystals-r",
      crystals(mulberry(hashString("lm-cr-b")), GLASS, 1.6),
      cx + 50 * K,
      g + 1,
      hex("#2aa6c6"),
    );
    // Glow spilling from the cave mouth.
    for (let y = g - 6; y < g + 3; y++)
      for (let x = Math.round(c.ex - 10); x <= c.ex + 10; x++)
        if (c.sk.filled(x, y) && (x + y) % 2 === 0 && Math.abs(x - c.ex) < 10 - (g - y))
          c.sk.dot(x, y, hex("#5fe6e8"));
  },
  reef: (c, cx, g) => {
    skirt(c, 87);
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
    skirt(c, 84);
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
        g - 39,
        cx + dx + 5,
        g - 1,
        (x, y) => Math.abs(x + 0.5 - (cx + dx)) <= 4.5 - Math.max(0, (g - 30 - y) * 0.4),
      );
      c.sk.fill(`standing-${dx}`, m, ramp4(hex("#86868e")), { attach: true });
    }
    withS(c, 1.6, () => {
      SIDES.highlands[2]!(c, cx - 36 * K, g - 1, -1);
      SIDES.highlands[1]!(c, cx + 36 * K, g - 1, 1);
    });
  },
};

export const LANDMARK_KIT_VERSION = 2;

/** The grand lair for a landmark site. */
export function composeLandmark(domain: string, biome: BiomeId, tribe: TribeId | null): LairArt {
  const { cx, ground } = useCanvas(460, 420, 400);
  const S = (biome === "jungle" ? 3.2 : 3.5) * Q;
  const c = newCtx(`landmark:v${LANDMARK_KIT_VERSION}:${domain}`, biome, S);
  GRAND[biome](c, cx, ground);
  if (tribe === "mossborn") mossTrim(c);
  else if (tribe === "emberclaw") emberTrim(c);
  else if (tribe === "tidewalkers") tideTrim(c);
  if (tribe) {
    const keep = c.S;
    c.S = 2.6;
    banner(c, tribe);
    c.S = keep;
  }
  c.sk.outline();
  const art = finish(c.sk, [...c.sk.kept], c);
  resetCanvas();
  return art;
}
