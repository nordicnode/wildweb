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
    skirt(c, 92);
    const tree = grandMangrove(c.biome + c.rng());
    c.sk.stamp("drowned-mangrove", tree, cx, g, hex("#4c5a44"));
    door(c, cx, g, tree, 9, 28);
    c.sk.stamp("reeds-l", flora("swamp", "reeds", 0.2), cx - 104, g, hex("#4c663e"));
    c.sk.stamp("reeds-r", flora("swamp", "reeds", 0.7), cx + 98, g + 1, hex("#4c663e"));
    c.sk.stamp("toadstools", flora("swamp", "mushroom", 0.4), cx + 40, g + 1, hex("#8a3a2a"));
  },
  bazaar: (c, cx, g) => {
    skirt(c, 96);
    const mr = mulberry(hashString(`lm-mesa:${c.rng()}`));
    // A taller upper tier behind the main mesa gives the souk its height.
    c.sk.stamp(
      "mesa-top",
      crag(mr, STONE.warm, 2.2, { mesa: true }),
      cx + 14,
      g - 30,
      hex("#8e5636"),
    );
    const mesa = crag(mr, STONE.warm, 3.6, { mesa: true });
    c.sk.stamp("mesa", mesa, cx, g, hex("#8e5636"));
    for (const [dx, dy, col] of warrenFacade(c.biome))
      if (c.sk.filled(cx + dx, g + dy)) c.sk.dot(cx + dx, g + dy, col);
    c.bx0 = cx - mesa.ax;
    c.bx1 = cx + mesa.w - mesa.ax;
    c.btop = g - (mesa.ay - topRow(mesa));
    c.ex = cx;
    c.ew = 13;
    c.eh = 30;
    c.entrance = "arch";
    entrance(c);
    const leaf = LEAF.dry;
    c.sk.stamp(
      "palm-l",
      palm(mulberry(hashString("lm-palm-a")), leaf, BARK.palm, 2.2),
      cx - 108,
      g,
      hex("#567a30"),
    );
    c.sk.stamp(
      "palm-r",
      palm(mulberry(hashString("lm-palm-b")), leaf, BARK.palm, 1.4),
      cx + 104,
      g + 2,
      hex("#567a30"),
    );
    c.sk.stamp("pots", flora("bazaar", "rock", 0.3), cx + 30, g + 2, hex("#623826"));
  },
  caverns: (c, cx, g) => {
    skirt(c, 92);
    const r = mulberry(hashString(`lm-cave:${c.rng()}`));
    c.sk.stamp(
      "spire-l",
      crag(r, STONE.dark, 2.2, { spire: true }),
      cx - 74,
      g - 2,
      hex("#2c2a42"),
    );
    c.sk.stamp(
      "spire-r",
      crag(r, STONE.dark, 1.8, { spire: true }),
      cx + 80,
      g - 1,
      hex("#2c2a42"),
    );
    const hill = crag(r, STONE.dark, 3.2);
    c.sk.stamp("cave-hill", hill, cx, g, hex("#2c2a42"));
    c.bx0 = cx - hill.ax;
    c.bx1 = cx + hill.w - hill.ax;
    c.btop = g - (hill.ay - topRow(hill));
    c.ex = cx;
    c.ew = 15;
    c.eh = 36;
    c.entrance = "arch";
    entrance(c);
    c.sk.stamp(
      "crystals-l",
      crystals(mulberry(hashString("lm-cr-a")), GLASS, 2.4),
      cx - 42,
      g + 1,
      hex("#2aa6c6"),
    );
    c.sk.stamp(
      "crystals-r",
      crystals(mulberry(hashString("lm-cr-b")), GLASS, 1.6),
      cx + 44,
      g + 2,
      hex("#2aa6c6"),
    );
    c.sk.stamp("glowcaps", flora("caverns", "mushroom", 0.6), cx + 64, g + 2, hex("#2c2a42"));
    // Glow spilling from the cave mouth.
    for (let y = g - 6; y < g + 3; y++)
      for (let x = Math.round(c.ex - 12); x <= c.ex + 12; x++)
        if (c.sk.filled(x, y) && (x + y) % 2 === 0 && Math.abs(x - c.ex) < 12 - (g - y))
          c.sk.dot(x, y, hex("#5fe6e8"));
  },
  reef: (c, cx, g) => {
    skirt(c, 96);
    const conch = grandConch(c.biome + c.rng());
    c.sk.stamp("giant-conch", conch, cx, g, hex("#8a3a5c"));
    door(c, cx, g, conch, 11, 30);
    c.sk.stamp(
      "palm-r",
      palm(mulberry(hashString("lm-reef-palm")), LEAF.palm, BARK.palm, 2.0),
      cx + 120,
      g,
      hex("#2c5e2c"),
    );
    c.sk.stamp("coral-l", flora("reef", "bloomBush", 0.3), cx - 98, g + 1, hex("#2c6430"));
    c.sk.stamp("coral-r", flora("reef", "bloomBush", 0.8), cx + 60, g + 2, hex("#2c6430"));
  },
  highlands: (c, cx, g) => {
    skirt(c, 92);
    const r = mulberry(hashString(`lm-peak:${c.rng()}`));
    const peak = crag(r, STONE.grey, 4.6, { snow: true });
    c.sk.stamp("peak", peak, cx, g - 10, hex("#4a4954"));
    c.sk.stamp(
      "pine-l",
      pine(mulberry(hashString("lm-pine-a")), LEAF.pine, BARK.brown, 2.2, true),
      cx - 92,
      g,
      hex("#193a2e"),
    );
    c.sk.stamp(
      "pine-l2",
      pine(mulberry(hashString("lm-pine-b")), LEAF.pine, BARK.brown, 1.4, true),
      cx - 112,
      g + 2,
      hex("#193a2e"),
    );
    c.sk.stamp(
      "pine-r",
      pine(mulberry(hashString("lm-pine-c")), LEAF.pine, BARK.brown, 1.8, true),
      cx + 96,
      g + 1,
      hex("#193a2e"),
    );
    const gate = grandGate(c.biome, STONE.slate);
    c.sk.stamp("hall-gate", gate, cx, g, hex("#3c3e4c"));
    c.bx0 = cx - peak.ax;
    c.bx1 = cx + peak.w - peak.ax;
    c.btop = g - 10 - (peak.ay - topRow(peak));
    c.ex = cx;
    c.ew = 12;
    c.eh = 44;
    c.entrance = "arch";
    entrance(c);
  },
};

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

export const LANDMARK_KIT_VERSION = 3;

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
