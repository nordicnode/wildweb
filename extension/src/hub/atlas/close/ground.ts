// The Close-view terrain painter (ADR-0049). Paints one chunk at the creature
// sprites' density (40 art px per tile, one art px = one creature px) as a
// hand-made pixel-art overworld would look, but entirely from the seed:
// - ground classes (grass, lush grass, dirt, sand, rock, snow) with flat
//   tones, hard-edged tone patches, blade tufts, pebbles and a few flowers;
//   where two classes meet the higher one gets a dark edge and casts a 1 px
//   shadow on the lower one, like autotiled edges;
// - water with shoreline foam, stepped depth bands, glints and lily pads;
//   rivers from a distance field, wide, with wet banks and depth;
// - scenery sprites (close/flora.ts) clustered into forests with clearings,
//   y-sorted with baked hamlet lairs, each grounded by a hard-edged shadow.
// Seed-only and deterministic; chunks meet without seams because every
// field is evaluated in world coordinates over a padded grid.
import { type BiomeId, LANDMARKS, WORLD_BIOMES } from "@wildweb/shared";
import type { AtlasFeatures } from "../features";
import { composeLair, type LairArt, type LairTier } from "../lairs/kit";
import { ART_PX, CHUNK as CHUNK_PX } from "../lod";
import { clamp, fbm, hash2, hashString, valueNoise } from "../noise";
import { hex, mix, PixBuf, type RGB } from "../pix";
import { hamletLairs, lairClearing, wildlifeAt } from "../places";
import type { Ramp } from "../style";
import { BEACH_EDGE, LAND_EDGE, sample } from "../terrain";
import { paintVillageCluster, VILLAGE_BIOME, VILLAGE_FOOT } from "../village/cluster";
import { FLORA_KINDS, FLORA_VARIANTS, type FloraKind, flora } from "./flora";
import { closeRoadPts, riverField } from "./paths";
import type { SprArt } from "./spr";
import { lairSpurs } from "./spurs";

const R = (a: string, b: string, c: string, d: string): Ramp => [hex(a), hex(b), hex(c), hex(d)];

interface GroundPal {
  grass: Ramp;
  lush: Ramp;
  dirt: Ramp;
  sand: Ramp;
  rock: Ramp;
  bank: Ramp;
  flowers: RGB[];
  /** Tuft density on grass and lush ground. */
  tufts: [number, number];
}

export const GROUND: Record<BiomeId, GroundPal> = {
  jungle: {
    grass: R("#8ccb52", "#6cb243", "#529838", "#3a7a30"),
    lush: R("#78ba48", "#5ea33c", "#478934", "#336c2c"),
    dirt: R("#b0905e", "#8e7048", "#6e5436", "#4c3a28"),
    sand: R("#f2dca0", "#e2c27e", "#c9a463", "#a07e48"),
    rock: R("#b4b2aa", "#8c8a84", "#66656a", "#45444e"),
    bank: R("#a88a5a", "#86683e", "#664c30", "#463422"),
    flowers: [hex("#ff8ab0"), hex("#fff2a0"), hex("#ffffff")],
    tufts: [0.42, 0.62],
  },
  swamp: {
    grass: R("#9aa862", "#7d8e4e", "#627340", "#485832"),
    lush: R("#82964e", "#6a8044", "#54683a", "#3e4e30"),
    dirt: R("#8a7a54", "#6c5e40", "#524632", "#383024"),
    sand: R("#9c8c62", "#7e704c", "#62573c", "#463e2e"),
    rock: R("#9a9a90", "#76766e", "#585856", "#3c3c3e"),
    bank: R("#7a6c4a", "#5e5238", "#463e2c", "#302a20"),
    flowers: [hex("#e8e0ff"), hex("#f6d870")],
    tufts: [0.5, 0.7],
  },
  reef: {
    grass: R("#a2da66", "#82c450", "#66a842", "#4a8a36"),
    lush: R("#8ecc56", "#72b448", "#5a9a3c", "#427e32"),
    dirt: R("#e8cc90", "#d4b077", "#b8925c", "#8e6e44"),
    sand: R("#fcefc4", "#f0d9a2", "#d8bb80", "#b0935c"),
    rock: R("#d8c8b8", "#b4a294", "#8c7c72", "#625652"),
    bank: R("#e6cf98", "#ccb07a", "#a88e5c", "#7c6842"),
    flowers: [hex("#ff7aa0"), hex("#ffe070"), hex("#c890ff")],
    tufts: [0.38, 0.55],
  },
  highlands: {
    grass: R("#a6c46a", "#86a852", "#6a8c44", "#4e6e38"),
    lush: R("#8eb04e", "#749846", "#5c7e3c", "#445e32"),
    dirt: R("#b29a78", "#927c5e", "#74624a", "#524636"),
    sand: R("#d8ccaa", "#bcae8a", "#9c8e6c", "#766a50"),
    rock: R("#9a9ca4", "#7a7c86", "#5e606c", "#42444f"),
    bank: R("#a49272", "#827258", "#625644", "#443c32"),
    flowers: [hex("#d8a0ff"), hex("#ffffff"), hex("#ffd870")],
    tufts: [0.45, 0.65],
  },
  bazaar: {
    grass: R("#f4cf8c", "#e2b472", "#c8975a", "#9e7244"),
    lush: R("#c6b46a", "#a89a54", "#8a7e44", "#665c34"),
    dirt: R("#d49a62", "#b87c4a", "#965f38", "#6c4228"),
    sand: R("#f8e0a8", "#ecc98a", "#d2aa6c", "#a8844e"),
    rock: R("#e0a070", "#bc7a4c", "#8e5636", "#623826"),
    bank: R("#c8a46a", "#a8844e", "#86663a", "#5e462a"),
    flowers: [hex("#ff9070")],
    tufts: [0.1, 0.45],
  },
  caverns: {
    grass: R("#6e6888", "#585270", "#45405a", "#312d44"),
    lush: R("#4e8a7a", "#3c7066", "#2e5652", "#203c3c"),
    dirt: R("#807890", "#665e76", "#4e485e", "#363244"),
    sand: R("#5c5870", "#4a465c", "#3a3648", "#2a2636"),
    rock: R("#8a82a4", "#625c7c", "#454060", "#2c2a42"),
    bank: R("#5a5470", "#48425c", "#38334a", "#282436"),
    flowers: [hex("#7ff0ff"), hex("#d8a0ff")],
    tufts: [0.18, 0.5],
  },
};

const SNOW_R = R("#ffffff", "#e6eef6", "#c4d2e4", "#9aaac4");

// Water ramps: [foam, shallow-light, shallow, mid, deep, abyss].
const WATER: Record<"sea" | "lake" | "reef" | "murk", RGB[]> = {
  sea: ["#e6f6f2", "#7fd2e0", "#4cb0d4", "#2f8cc0", "#246eaa", "#1b4f88"].map(hex),
  lake: ["#e2f4ee", "#7ccad8", "#4aa8cc", "#3288b8", "#276ca0", "#205a8a"].map(hex),
  reef: ["#f0fbf6", "#9ef0e2", "#62dcd6", "#36bcc8", "#2496b4", "#1c78a0"].map(hex),
  murk: ["#c8d8b0", "#7a9a7a", "#5e7e68", "#4a6858", "#3a564a", "#2e463e"].map(hex),
};

// Ground classes.
const SEA = 0;
const LAKE = 1;
const REEFW = 2;
const RIVER = 3;
const SAND = 10;
const BANK = 11;
const DIRT = 12;
const GRASS = 13;
const LUSH = 14;
const ROCK = 15;
const SNOW = 16;

const isWater = (c: number): boolean => c < 10;
const PRI = new Int8Array(32);
PRI[SAND] = 1;
PRI[BANK] = 1;
PRI[DIRT] = 2;
PRI[GRASS] = 3;
PRI[LUSH] = 3;
PRI[ROCK] = 4;
PRI[SNOW] = 4;
const fam = (c: number): number => (c === LUSH ? GRASS : c === SNOW ? ROCK : c);

const S_PATCH = hashString("close:patch");
const S_WARP = hashString("close:warp");
const S_LUSH = hashString("close:lush");
const S_TONE = hashString("close:tone");
const S_FOREST = hashString("close:forest");
const S_WOB = hashString("close:wobble");

const lairCache = new Map<string, LairArt>();
function hamletLairArt(key: string, biome: BiomeId, tier: LairTier): LairArt {
  let art = lairCache.get(key);
  if (!art) {
    art = composeLair(key, biome, tier, null);
    if (lairCache.size > 300) lairCache.clear();
    lairCache.set(key, art);
  }
  return art;
}

/** Whether a village cluster's plaza would stand on dry land (world tiles). */
function villageGroundDry(x: number, y: number): boolean {
  for (const [dx, dy] of [
    [0, 0],
    [-3, 0],
    [3, 0],
    [-3, 1.5],
    [3, 1.5],
    [0, -1.5],
  ] as const) {
    if (!sample(x + dx, y + dy, 1).land) return false;
  }
  return true;
}

/** A den the page draws as a lair at this spot (world tiles): its ground is cleared. */
export interface DenFoot {
  x: number;
  y: number;
  tier: LairTier;
}

/**
 * Where hamlets, landmarks, wildlife and the page's den lairs stand (world
 * tiles): scenery keeps clear, so no tree or rock grows through a lair.
 */
function clearings(features: AtlasFeatures, dens: readonly DenFoot[]) {
  const out: { x: number; y: number; rx: number; up: number; down: number }[] = [];
  // A grand landmark is about 4.5 tiles wide and 3.5 tall (ADR-0049).
  for (const l of LANDMARKS) out.push({ x: l.x + 0.5, y: l.y + 0.5, rx: 2.5, up: 3.6, down: 1.6 });
  for (const d of dens) out.push(lairClearing(d));
  for (const p of features.places) {
    // A bazaar place stands as a village cluster (ADR-0556), not hamlet
    // lairs: keep its whole plaza clear of scenery.
    if (p.biome === VILLAGE_BIOME)
      out.push({
        x: p.x,
        y: p.y,
        rx: VILLAGE_FOOT.hw,
        up: VILLAGE_FOOT.up,
        down: VILLAGE_FOOT.down,
      });
    for (const h of hamletLairs(p, features)) out.push(lairClearing(h));
    const w = wildlifeAt(p, features);
    if (w) out.push({ x: w.x, y: w.y, rx: 0.7, up: 0.9, down: 0.6 });
  }
  return out;
}

export function paintCloseTerrain(
  features: AtlasFeatures,
  cx: number,
  cy: number,
  dens: readonly DenFoot[] = [],
): PixBuf {
  return paintCloseRect(features, cx * CHUNK_PX, cy * CHUNK_PX, CHUNK_PX, dens);
}

/** Paints any square of Close art pixels (a chunk is the 256 px case; ADR-0076). */
export function paintCloseRect(
  features: AtlasFeatures,
  ox: number,
  oy: number,
  CHUNK: number,
  dens: readonly DenFoot[] = [],
): PixBuf {
  const A = ART_PX[2];
  const tpp = 1 / A;
  const buf = new PixBuf(CHUNK, CHUNK, ox, oy);
  const PAD = 20;
  const GW = CHUNK + PAD * 2;
  const N = GW * GW;
  const gx0 = ox - PAD;
  const gy0 = oy - PAD;
  const cls = new Uint8Array(N);
  const bio = new Uint8Array(N);
  const Fv = new Float32Array(N);
  const Mv = new Float32Array(N);
  const Mt = new Float32Array(N);
  const rivers = riverField(features, A, gx0, gy0, GW, GW);
  for (let y = 0; y < GW; y++)
    for (let x = 0; x < GW; x++) {
      const i = y * GW + x;
      const wx = (gx0 + x + 0.5) * tpp;
      const wy = (gy0 + y + 0.5) * tpp;
      const s = sample(wx, wy, 1);
      const biome = WORLD_BIOMES[s.bi] as BiomeId;
      bio[i] = s.bi;
      Fv[i] = s.f;
      Mv[i] = s.moist;
      Mt[i] = s.mtn;
      if (!s.land) {
        cls[i] = s.lake
          ? LAKE
          : s.reefWater || (biome === "reef" && s.f - LAND_EDGE < 0.25)
            ? REEFW
            : SEA;
        continue;
      }
      const rd = rivers.d[i]!;
      const wob = (valueNoise(wx * 6, wy * 6, S_WOB) - 0.5) * 2.4;
      if (rd < 0) {
        cls[i] = RIVER;
        continue;
      }
      if (rd < 3.2 + wob * 0.6) {
        cls[i] = BANK;
        continue;
      }
      if (biome === "highlands" && s.h > 0.6) {
        cls[i] = s.h > 0.88 ? SNOW : ROCK;
        continue;
      }
      if (biome === "caverns" && s.mtn > 0.55) {
        cls[i] = ROCK;
        continue;
      }
      if (s.f > BEACH_EDGE - 0.012 && biome !== "swamp" && biome !== "caverns") {
        cls[i] = SAND;
        continue;
      }
      // Worn ground: a domain-warped field, stretched along x, so patches read
      // as trampled, curving ground rather than round stains, and rarer.
      const wpx = (fbm(wx / 1.6, wy / 1.6, S_WARP, 2) - 0.5) * 0.9;
      const wpy = (fbm(wx / 1.6 + 7.3, wy / 1.6 - 3.1, S_WARP, 2) - 0.5) * 0.9;
      const pn = fbm((wx + wpx) / 1.9, (wy + wpy) / 1.15, S_PATCH, 3) + wob * 0.008;
      const dirtT = biome === "bazaar" ? 0.745 : biome === "swamp" ? 0.72 : 0.745;
      if (pn > dirtT) {
        cls[i] = DIRT;
        continue;
      }
      const ln = fbm(wx / 2.2, wy / 2.2, S_LUSH, 3) + (s.moist - 0.5) * 0.35 + wob * 0.01;
      cls[i] = ln > (biome === "bazaar" ? 0.72 : 0.56) ? LUSH : GRASS;
    }
  // Worn ground keeps no slivers or threads: a morphological opening (erode,
  // then grow back, by a 9 px disc) keeps only patches with body.
  {
    const R = 4;
    const disc: number[] = [];
    for (let j = -R; j <= R; j++)
      for (let k = -R; k <= R; k++) if (j * j + k * k <= R * R + 1) disc.push(j * GW + k);
    const core = new Uint8Array(N);
    for (let y = R; y < GW - R; y++)
      for (let x = R; x < GW - R; x++) {
        const i = y * GW + x;
        if (cls[i] !== DIRT) continue;
        let all = true;
        for (const d of disc)
          if (cls[i + d] !== DIRT) {
            all = false;
            break;
          }
        if (all) core[i] = 1;
      }
    for (let y = R; y < GW - R; y++)
      for (let x = R; x < GW - R; x++) {
        const i = y * GW + x;
        if (cls[i] !== DIRT) continue;
        let near = false;
        for (const d of disc)
          if (core[i + d]) {
            near = true;
            break;
          }
        if (!near) cls[i] = GRASS;
      }
  }
  // Chamfer distances: land px to the nearest sea/lake, water px to the nearest land.
  const dW = new Float32Array(N);
  const dL = new Float32Array(N);
  for (let i = 0; i < N; i++) {
    const c = cls[i]!;
    const still = c === SEA || c === LAKE || c === REEFW;
    dW[i] = still ? 0 : 1e6;
    dL[i] = still ? 1e6 : 0;
  }
  const chamfer = (D: Float32Array): void => {
    const a = 1;
    const b = Math.SQRT2;
    for (let y = 0; y < GW; y++)
      for (let x = 0; x < GW; x++) {
        const i = y * GW + x;
        let v = D[i]!;
        if (x > 0) v = Math.min(v, D[i - 1]! + a);
        if (y > 0) {
          v = Math.min(v, D[i - GW]! + a);
          if (x > 0) v = Math.min(v, D[i - GW - 1]! + b);
          if (x < GW - 1) v = Math.min(v, D[i - GW + 1]! + b);
        }
        D[i] = v;
      }
    for (let y = GW - 1; y >= 0; y--)
      for (let x = GW - 1; x >= 0; x--) {
        const i = y * GW + x;
        let v = D[i]!;
        if (x < GW - 1) v = Math.min(v, D[i + 1]! + a);
        if (y < GW - 1) {
          v = Math.min(v, D[i + GW]! + a);
          if (x < GW - 1) v = Math.min(v, D[i + GW + 1]! + b);
          if (x > 0) v = Math.min(v, D[i + GW - 1]! + b);
        }
        D[i] = v;
      }
  };
  chamfer(dW);
  chamfer(dL);
  // A sandy (or muddy) rim along every shore.
  for (let i = 0; i < N; i++) {
    const c = cls[i]!;
    if (isWater(c) || c === BANK || c === ROCK || c === SNOW) continue;
    const b = WORLD_BIOMES[bio[i]!] as BiomeId;
    const x = (i % GW) + gx0;
    const y = Math.floor(i / GW) + gy0;
    const rim = (b === "swamp" ? 3 : 5) + (valueNoise(x / 9, y / 9, S_WOB ^ 5) - 0.5) * 4;
    if (dW[i]! <= rim) cls[i] = b === "swamp" || b === "caverns" ? BANK : SAND;
  }

  const at = (x: number, y: number): number => {
    const lx = Math.max(0, Math.min(GW - 1, x - gx0));
    const ly = Math.max(0, Math.min(GW - 1, y - gy0));
    return ly * GW + lx;
  };

  // ---- base pass ----
  for (let y = oy; y < oy + CHUNK; y++)
    for (let x = ox; x < ox + CHUNK; x++) {
      const i = at(x, y);
      const c = cls[i]!;
      const biome = WORLD_BIOMES[bio[i]!] as BiomeId;
      const G = GROUND[biome];
      const wx = (x + 0.5) * tpp;
      const wy = (y + 0.5) * tpp;
      if (c === SEA || c === LAKE || c === REEFW) {
        const P =
          c === REEFW
            ? WATER.reef
            : c === LAKE
              ? biome === "swamp"
                ? WATER.murk
                : WATER.lake
              : WATER.sea;
        const dl = dL[i]! + (valueNoise(x / 7, y / 5, S_WOB ^ 9) - 0.5) * 2.6;
        let col: RGB;
        if (dl <= 1.4) col = P[0]!;
        else if (dl <= 4.5) col = P[1]!;
        else if (dl <= 10) col = P[2]!;
        else if (dl <= 19) col = P[3]!;
        else col = Fv[i]! - LAND_EDGE > 0.22 && c === SEA ? P[5]! : P[4]!;
        // A broken second foam line, glints and (in murky water) lily pads.
        if (dl > 5.2 && dl < 6.6 && valueNoise(x / 6, y / 3, S_WOB ^ 3) > 0.52)
          col = mix(col, P[0]!, 0.55);
        const gx = Math.floor(x / 11);
        const gy = Math.floor(y / 7);
        if (dl > 7 && hash2(gx, gy, 41) < 0.1) {
          const sx = gx * 11 + Math.floor(hash2(gx, gy, 42) * 7);
          const sy = gy * 7 + Math.floor(hash2(gx, gy, 43) * 5);
          if (y === sy && x >= sx && x < sx + 3) col = mix(col, P[0]!, 0.6);
          if (y === sy - 1 && x === sx + 1) col = mix(col, P[0]!, 0.35);
        }
        buf.set(x, y, col);
        continue;
      }
      if (c === RIVER) {
        const P = biome === "swamp" ? WATER.murk : WATER.lake;
        const d = -rivers.d[i]!;
        const rw = rivers.aux[i]!;
        let col: RGB = d < 1.2 ? P[1]! : d > rw * 0.55 ? P[4]! : d > rw * 0.25 ? P[3]! : P[2]!;
        const gx = Math.floor(x / 9);
        const gy = Math.floor(y / 6);
        if (d > 2 && hash2(gx, gy, 51) < 0.16) {
          const sx = gx * 9 + Math.floor(hash2(gx, gy, 52) * 6);
          const sy = gy * 6 + Math.floor(hash2(gx, gy, 53) * 4);
          if (y === sy && x >= sx && x < sx + 3) col = mix(col, P[0]!, 0.55);
        }
        buf.set(x, y, col);
        continue;
      }
      const ramp =
        c === SAND
          ? G.sand
          : c === BANK
            ? G.bank
            : c === DIRT
              ? G.dirt
              : c === LUSH
                ? G.lush
                : c === ROCK
                  ? G.rock
                  : c === SNOW
                    ? SNOW_R
                    : G.grass;
      // Hard-edged tone patches: painted variation, no dither.
      const tv =
        0.62 * valueNoise(wx * 0.9, wy * 0.9, S_TONE) +
        0.38 * valueNoise(wx * 2.4, wy * 2.4, S_TONE ^ 7);
      let col: RGB =
        tv > 0.68 ? mix(ramp[1], ramp[0], 0.3) : tv < 0.26 ? mix(ramp[1], ramp[2], 0.3) : ramp[1];
      const up = cls[at(x, y - 1)]!;
      const n4 = [up, cls[at(x, y + 1)]!, cls[at(x - 1, y)]!, cls[at(x + 1, y)]!];
      const pc = PRI[c]!;
      if (c === BANK) {
        // Wet edge where the bank meets the river; lit bank top-left.
        const rd = rivers.d[i]!;
        col = rd < 1 ? ramp[3] : rd < 2 ? ramp[2] : ramp[1];
        if (n4.some((n) => n === SEA || n === LAKE || n === REEFW)) col = ramp[3];
      } else if (c === ROCK || c === SNOW) {
        // Cliff faces under rock; a lit lip on top.
        let below = 0;
        for (let k = 1; k <= 5; k++) {
          const q = cls[at(x, y + k)]!;
          if (fam(q) !== ROCK) {
            below = k;
            break;
          }
        }
        const rr = c === SNOW && below > 0 ? G.rock : ramp;
        if (below === 1) col = rr[3];
        else if (below > 1)
          col = (x + Math.floor(y / 2)) % 4 === 0 ? rr[3] : below > 3 ? rr[1] : rr[2];
        else if (fam(up) !== ROCK) col = ramp[0];
        else if (c === ROCK && up === SNOW) col = SNOW_R[2];
        else {
          // Open rock and snowfields between the crags: broken strata ledges
          // (a dark seam with a lit lip above) and wind drifts, so the floor
          // reads as stone and snow, never a flat fill.
          const per = c === SNOW ? 9 : 7;
          const off = Math.floor(valueNoise(x / 16, 0.5, S_TONE ^ 21) * per);
          const band = Math.floor((y + off) / per);
          const on = hash2(Math.floor(x / 6), band, c === SNOW ? 93 : 91) < 0.55;
          const r = (y + off) % per;
          if (on && r === 0) col = c === SNOW ? SNOW_R[2] : ramp[3];
          else if (on && r === per - 1 && c === ROCK) col = ramp[0];
          else if (c === SNOW && hash2(x, y, 94) < 0.006) col = SNOW_R[0];
        }
      } else if (n4.some((n) => isWater(n) && n !== RIVER)) col = ramp[3];
      else if (fam(c) === GRASS && n4.some((n) => n === DIRT)) {
        // Grass meeting worn ground: no outline. Only the lip above a patch
        // darkens a step, where the turf overhangs the lower ground.
        if (n4.some((n) => fam(n) !== fam(c) && n !== DIRT && !isWater(n) && PRI[n]! < pc))
          col = ramp[3];
        else if (cls[at(x, y + 1)] === DIRT) col = ramp[2];
      } else if (n4.some((n) => fam(n) !== fam(c) && !isWater(n) && PRI[n]! < pc)) col = ramp[3];
      else if (fam(up) !== fam(c) && !isWater(up) && PRI[up]! > pc) col = ramp[c === DIRT ? 3 : 2];
      else if (c === DIRT) {
        // Worn ground: no shadow band, a few damp darker spots instead.
        if (valueNoise(wx * 5, wy * 7, S_TONE ^ 11) > 0.8) col = ramp[2];
      } else {
        // Second row under a higher edge: a soft shadow band.
        const up2 = cls[at(x, y - 2)]!;
        if (fam(up2) !== fam(c) && !isWater(up2) && PRI[up2]! > pc && (x & 1) === 0) col = ramp[2];
      }
      if (c === SAND && dW[i]! <= 1.5) col = ramp[2];
      buf.set(x, y, col);
    }

  // ---- details: tufts, pebbles, ripples, flowers ----
  const glyphs: [number, number, 0 | 1 | 2][][] = [
    [
      [0, 0, 2],
      [1, -1, 0],
      [2, 0, 2],
    ],
    [
      [0, 0, 2],
      [0, -1, 0],
      [2, 0, 2],
      [3, -1, 0],
      [3, -2, 0],
    ],
    [
      [0, 0, 2],
      [1, -1, 0],
      [1, -2, 0],
      [2, 0, 2],
      [-1, -1, 1],
    ],
    [
      [0, 0, 2],
      [1, 0, 2],
      [0, -1, 0],
      [2, -1, 0],
      [1, -2, 0],
    ],
  ];
  const CELL = 6;
  for (let gy = Math.floor((oy - 4) / CELL); gy <= (oy + CHUNK + 4) / CELL; gy++)
    for (let gx = Math.floor((ox - 4) / CELL); gx <= (ox + CHUNK + 4) / CELL; gx++) {
      const x = gx * CELL + Math.floor(hash2(gx, gy, 61) * CELL);
      const y = gy * CELL + Math.floor(hash2(gx, gy, 62) * CELL);
      const i = at(x, y);
      const c = cls[i]!;
      const biome = WORLD_BIOMES[bio[i]!] as BiomeId;
      const G = GROUND[biome];
      const roll = hash2(gx, gy, 63);
      const ok = (px: number, py: number): boolean => cls[at(px, py)] === c;
      // Only well inside a class (never on an edge).
      const inner = (px: number, py: number): boolean =>
        ok(px, py) && ok(px - 2, py) && ok(px + 2, py) && ok(px, py - 2) && ok(px, py + 1);
      if (c === GRASS || c === LUSH) {
        const p = c === LUSH ? G.tufts[1] : G.tufts[0];
        if (roll > p) continue;
        const ramp = c === LUSH ? G.lush : G.grass;
        const g = glyphs[Math.floor(hash2(gx, gy, 64) * glyphs.length)]!;
        const tone = (t: 0 | 1 | 2): RGB =>
          c === LUSH
            ? t === 0
              ? ramp[0]
              : t === 1
                ? ramp[2]
                : ramp[3]
            : t === 0
              ? ramp[0]
              : t === 1
                ? ramp[1]
                : ramp[2];
        for (const [dx, dy, t] of g) if (inner(x + dx, y + dy)) buf.set(x + dx, y + dy, tone(t));
      } else if (c === DIRT && biome === "swamp" && roll < 0.05 && inner(x, y) && inner(x + 3, y)) {
        // A puddle in the mud: murky water, a dark lip above, one glint.
        const W2 = WATER.murk;
        for (let k = 0; k < 4; k++) {
          buf.set(x + k, y, W2[2]!);
          if (k > 0 && k < 3) buf.set(x + k, y + 1, W2[3]!);
          buf.set(x + k, y - 1, G.dirt[3]);
        }
        buf.set(x + 1, y, W2[0]!);
      } else if (c === DIRT || c === BANK || (c === SAND && biome !== "bazaar")) {
        if (roll > (c === DIRT ? 0.3 : 0.06)) continue;
        const ramp = c === DIRT ? G.dirt : c === BANK ? G.bank : G.sand;
        if (!inner(x, y) || !inner(x + 1, y)) continue;
        buf.set(x, y, ramp[0]);
        buf.set(x + 1, y, ramp[2]);
        buf.set(x, y + 1, ramp[3]);
        buf.set(x + 1, y + 1, ramp[3]);
      } else if (c === SAND || (biome === "bazaar" && c === GRASS)) {
        // Wind ripples on desert sand.
        if (roll > 0.28) continue;
        const ramp = c === SAND ? G.sand : G.grass;
        for (let k = 0; k < 4; k++)
          if (inner(x + k, y)) {
            buf.set(x + k, y, ramp[2]);
            if (k > 0 && k < 3) buf.set(x + k, y - 1, ramp[0]);
          }
      } else if (c === ROCK) {
        if (roll > 0.45 || !inner(x, y) || !inner(x + 2, y + 1)) continue;
        const ramp = GROUND[biome].rock;
        if (roll < 0.2) {
          // A loose stone: lit top, body, dark underside and a cast shadow.
          buf.set(x, y - 1, ramp[0]);
          buf.set(x + 1, y - 1, ramp[0]);
          buf.set(x - 1, y, ramp[1]);
          buf.set(x, y, ramp[1]);
          buf.set(x + 1, y, ramp[2]);
          buf.set(x, y + 1, ramp[3]);
          buf.set(x + 1, y + 1, ramp[3]);
          buf.set(x + 2, y + 1, ramp[3]);
        } else {
          buf.set(x, y, ramp[3]);
          buf.set(x + 1, y, ramp[3]);
          buf.set(x + 2, y + 1, ramp[3]);
          buf.set(x, y - 1, ramp[0]);
        }
      }
    }
  // Flowers: a few small clusters on open grass.
  const FC = 30;
  for (let gy = Math.floor((oy - 8) / FC); gy <= (oy + CHUNK + 8) / FC; gy++)
    for (let gx = Math.floor((ox - 8) / FC); gx <= (ox + CHUNK + 8) / FC; gx++) {
      if (hash2(gx, gy, 71) > 0.16) continue;
      const fx = gx * FC + Math.floor(hash2(gx, gy, 72) * FC);
      const fy = gy * FC + Math.floor(hash2(gx, gy, 73) * FC);
      const i0 = at(fx, fy);
      if (cls[i0] !== GRASS) continue;
      const G = GROUND[WORLD_BIOMES[bio[i0]!] as BiomeId];
      const petal = G.flowers[Math.floor(hash2(gx, gy, 74) * G.flowers.length)]!;
      const centre = petal[0] + petal[1] + petal[2] > 690 ? hex("#f2c040") : hex("#fff6c8");
      const n = 3 + Math.floor(hash2(gx, gy, 75) * 3);
      for (let k = 0; k < n; k++) {
        const x = fx + Math.round((hash2(gx * 7 + k, gy, 76) - 0.5) * 12);
        const y = fy + Math.round((hash2(gx, gy * 7 + k, 77) - 0.5) * 8);
        let ok = true;
        for (const [dx, dy] of [
          [0, 0],
          [-1, 0],
          [1, 0],
          [0, -1],
          [0, 1],
          [0, 2],
        ] as const)
          if (cls[at(x + dx, y + dy)] !== GRASS) ok = false;
        if (!ok) continue;
        buf.set(x - 1, y, petal);
        buf.set(x + 1, y, petal);
        buf.set(x, y - 1, petal);
        buf.set(x, y + 1, mix(petal, [0, 0, 0], 0.3));
        buf.set(x, y, centre);
        buf.set(x, y + 2, G.grass[3]);
      }
    }

  // ---- scenery ----
  // Grass blades hanging over the top edge of worn ground and rising from
  // its bottom edge: the boundary reads ragged and alive, never a cut-out.
  // One row past each edge too, since a blade reaches a row up or down.
  for (let y = oy - 1; y <= oy + CHUNK; y++)
    for (let x = ox; x < ox + CHUNK; x++) {
      const i = at(x, y);
      if (cls[i] !== DIRT) continue;
      const above = cls[at(x, y - 1)]!;
      const below = cls[at(x, y + 1)]!;
      const G = GROUND[WORLD_BIOMES[bio[i]!] as BiomeId];
      const h = hash2(x, y, 71);
      if (fam(above) === GRASS && h < 0.42) {
        const ramp = above === LUSH ? G.lush : G.grass;
        buf.set(x, y, ramp[2]);
        if (h < 0.14 && cls[at(x, y + 1)] === DIRT) buf.set(x, y + 1, ramp[3]);
      } else if (fam(below) === GRASS && h < 0.35) {
        const ramp = below === LUSH ? G.lush : G.grass;
        buf.set(x, y, ramp[1]);
        if (h < 0.12 && cls[at(x, y - 1)] === DIRT) buf.set(x, y - 1, ramp[0]);
      }
    }

  // Every sprite whose pixels reach into this square is drawn by it, from
  // world-anchored candidates chosen by a world-only test, so the chunks on
  // both sides of an edge draw the same sprites in the same order (ADR-0076).
  // Candidates are taken as far out as the tallest and widest scenery or lair
  // reaches; the occupancy masks cover those candidates' whole art as well.
  const ext = closeReach();
  const cxa = ox - ext.side; // candidate anchor window
  const cxb = ox + CHUNK + ext.side;
  const cya = oy - ext.down;
  const cyb = oy + CHUNK + ext.up;
  const MARGIN = Math.max(2 * ext.side, ext.up + ext.down) + 16;
  const OW = CHUNK + MARGIN * 2;
  const occ = new Uint8Array(OW * OW);
  // Road surface only (no tree may draw any opaque pixel over it: the roads
  // layer sits above the terrain, so a canopy over a road would be cut).
  const roadOcc = new Uint8Array(OW * OW);
  const ox0 = ox - MARGIN;
  const oy0 = oy - MARGIN;
  const markBox = (x0: number, y0: number, x1: number, y1: number): void => {
    for (
      let y = Math.max(0, Math.round(y0) - oy0);
      y <= Math.min(OW - 1, Math.round(y1) - oy0);
      y++
    )
      for (
        let x = Math.max(0, Math.round(x0) - ox0);
        x <= Math.min(OW - 1, Math.round(x1) - ox0);
        x++
      )
        occ[y * OW + x] = 1;
  };
  const occAt = (x: number, y: number): boolean => {
    const lx = Math.round(x) - ox0;
    const ly = Math.round(y) - oy0;
    return lx >= 0 && ly >= 0 && lx < OW && ly < OW && occ[ly * OW + lx] === 1;
  };
  const wx0 = ox0 * tpp - 1;
  const wy0 = oy0 * tpp - 1;
  const wx1 = (ox0 + OW) * tpp + 1;
  const wy1 = (oy0 + OW) * tpp + 1;
  for (const r of features.roads) {
    if (r.kind === "ferry") continue;
    const pts = closeRoadPts(r, features);
    for (const p of pts) {
      if (p.x < wx0 || p.y < wy0 || p.x > wx1 || p.y > wy1) continue;
      const R0 = 11;
      markBox(p.x * A - R0, p.y * A - R0, p.x * A + R0, p.y * A + R0 + 4);
      const rx = Math.round(p.x * A) - ox0;
      const ry = Math.round(p.y * A) - oy0;
      for (let j = -9; j <= 9; j++)
        for (let i = -9; i <= 9; i++) {
          const lx = rx + i;
          const ly = ry + j;
          if (lx >= 0 && ly >= 0 && lx < OW && ly < OW) roadOcc[ly * OW + lx] = 1;
        }
    }
  }
  // Lair footpaths: trees keep off them too.
  for (const pts of lairSpurs(features, dens, { x0: wx0, y0: wy0, x1: wx1, y1: wy1 }))
    for (const p of pts) {
      markBox(p.x * A - 6, p.y * A - 6, p.x * A + 6, p.y * A + 6);
      const rx = Math.round(p.x * A) - ox0;
      const ry = Math.round(p.y * A) - oy0;
      for (let j = -5; j <= 5; j++)
        for (let i = -5; i <= 5; i++) {
          const lx = rx + i;
          const ly = ry + j;
          if (lx >= 0 && ly >= 0 && lx < OW && ly < OW) roadOcc[ly * OW + lx] = 1;
        }
    }
  for (const c of clearings(features, dens)) {
    if (c.x + c.rx < wx0 || c.x - c.rx > wx1 || c.y + c.down < wy0 || c.y - c.up > wy1) continue;
    markBox((c.x - c.rx) * A, (c.y - c.up) * A, (c.x + c.rx) * A, (c.y + c.down) * A);
  }
  // Ground class for choosing scenery: a function of the world point alone
  // (the painted grid only reaches PAD px past the square, and a candidate
  // judged by the grid in one chunk and by a fallback in the next picked a
  // different sprite: the misaligned mountain ranges of 2026-12-31). DIRT and
  // LUSH read as GRASS; scenery never tells them apart.
  const SX0 = cxa - 24;
  const SY0 = cya - 24;
  const SW = cxb - cxa + 48;
  const SH = cyb - cya + 48;
  const selRivers = riverField(features, A, SX0, SY0, SW, SH);
  const stillWater = (x: number, y: number): boolean =>
    !sample((x + 0.5) * tpp, (y + 0.5) * tpp, 1).land;
  const clsAt = (x: number, y: number): number => {
    const wx = (x + 0.5) * tpp;
    const wy = (y + 0.5) * tpp;
    const s = sample(wx, wy, 1);
    const biome = WORLD_BIOMES[s.bi] as BiomeId;
    if (!s.land)
      return s.lake
        ? LAKE
        : s.reefWater || (biome === "reef" && s.f - LAND_EDGE < 0.25)
          ? REEFW
          : SEA;
    const lx = x - SX0;
    const ly = y - SY0;
    const rd =
      lx >= 0 && ly >= 0 && lx < SW && ly < SH
        ? selRivers.d[ly * SW + lx]!
        : riverField(features, A, x, y, 1, 1).d[0]!;
    const wob = (valueNoise(wx * 6, wy * 6, S_WOB) - 0.5) * 2.4;
    if (rd < 0) return RIVER;
    if (rd < 3.2 + wob * 0.6) return BANK;
    if (biome === "highlands" && s.h > 0.6) return s.h > 0.88 ? SNOW : ROCK;
    if (biome === "caverns" && s.mtn > 0.55) return ROCK;
    // The sandy (or muddy) shore rim: still water within the rim's reach,
    // tested on a ring of points (the painted rim uses a chamfer distance).
    const rim = (biome === "swamp" ? 3 : 5) + (valueNoise(x / 9, y / 9, S_WOB ^ 5) - 0.5) * 4;
    if (s.f > LAND_EDGE - 0.08 || biome === "reef" || biome === "swamp" || biome === "highlands") {
      const r = Math.floor(rim);
      const h = Math.max(1, Math.floor(rim * 0.5));
      for (const [dx, dy, near] of RING) {
        const k = near ? h : r;
        if (stillWater(x + Math.round(dx * k), y + Math.round(dy * k)))
          return biome === "swamp" || biome === "caverns" ? BANK : SAND;
      }
    }
    if (s.f > BEACH_EDGE - 0.012 && biome !== "swamp" && biome !== "caverns") return SAND;
    return GRASS;
  };

  type Spr = { y: number; x: number; id: number; draw: () => void };
  const sprites: Spr[] = [];
  /** Whether a box of art pixels reaches into this square. */
  const touches = (left: number, top: number, w: number, h: number): boolean =>
    left < ox + CHUNK && top < oy + CHUNK && left + w > ox && top + h > oy;
  const overRoad = (art: SprArt, x: number, y: number, flip: boolean): boolean => {
    const left = x - (flip ? art.w - 1 - art.ax : art.ax);
    const topY = y - art.ay;
    for (let j = 0; j < art.h; j += 2)
      for (let i = 0; i < art.w; i += 2) {
        const si = flip ? art.w - 1 - i : i;
        if (!art.data[(j * art.w + si) * 4 + 3]) continue;
        const lx = left + i - ox0;
        const ly = topY + j - oy0;
        if (lx >= 0 && ly >= 0 && lx < OW && ly < OW && roadOcc[ly * OW + lx]) return true;
      }
    return false;
  };
  const place = (
    art: SprArt,
    x: number,
    y: number,
    flip: boolean,
    id: number,
    shadow = true,
  ): void => {
    const sh = shadowOf(art);
    const left = x - (flip ? art.w - 1 - art.ax : art.ax);
    const inArt = touches(left, y - art.ay, art.w, art.h);
    const inShadow =
      shadow && touches(x + 2 - sh.rx - 1, y - sh.ry - 1, sh.rx * 2 + 3, sh.ry * 2 + 3);
    if (!inArt && !inShadow) return;
    if (overRoad(art, x, y, flip)) return;
    sprites.push({
      y,
      x,
      id,
      draw: () => {
        if (shadow) {
          const { rx, ry } = sh;
          for (let j = -Math.ceil(ry); j <= ry; j++)
            for (let k = -Math.ceil(rx); k <= rx; k++)
              if ((k * k) / (rx * rx) + (j * j) / (ry * ry) <= 1)
                buf.set(x + k + 2, y + j, [16, 22, 28], 0.26);
        }
        buf.blit(art, x - (flip ? art.w - 1 - art.ax : art.ax), y - art.ay, flip);
      },
    });
  };

  for (let gy = Math.floor(cya / SP); gy <= cyb / SP; gy++)
    for (let gx = Math.floor(cxa / SP); gx <= cxb / SP; gx++) {
      const x = gx * SP + Math.floor(hash2(gx, gy, 81) * SP);
      const y = gy * SP + Math.floor(hash2(gx, gy, 82) * SP);
      if (x < cxa || x > cxb || y < cya || y > cyb) continue;
      if (occAt(x, y)) continue;
      const c = clsAt(x, y);
      if (isWater(c) || c === BANK) continue;
      const wx = (x + 0.5) * tpp;
      const wy = (y + 0.5) * tpp;
      const s = sample(wx, wy, 1);
      const biome = WORLD_BIOMES[s.bi] as BiomeId;
      const roll = hash2(gx, gy, 83);
      const pick = hash2(gx, gy, 84);
      const vr = hash2(gx, gy, 85);
      const flip = hash2(gx, gy, 86) < 0.5;
      const fd = fbm(wx / 3.4, wy / 3.4, S_FOREST, 3) + (s.moist - 0.5) * 0.25;
      const T = {
        jungle: 0.46,
        swamp: 0.5,
        highlands: 0.52,
        reef: 0.56,
        bazaar: 0.68,
        caverns: 0.54,
      }[biome];
      const forest = fd > T && c !== SAND && c !== ROCK;
      const edge = forest && fd < T + 0.035;
      let kind: FloraKind | null = null;
      const choose = (list: [FloraKind, number][]): FloraKind => {
        let acc = 0;
        for (const [k, p] of list) {
          acc += p;
          if (pick < acc) return k;
        }
        return list[list.length - 1]![0];
      };
      if (c === ROCK || c === SNOW) {
        // A mountain range: crowded crags, snow-capped on the heights.
        if (roll < 0.72)
          kind =
            biome === "caverns" && pick < 0.5
              ? "spire"
              : c === SNOW || s.h > 0.72 || pick < 0.3
                ? "cragSnow"
                : "crag";
        else if (roll < 0.86) kind = "boulder";
      } else if (
        // Crags on ridges (highlands, bazaar mesas, cavern spires).
        (biome === "highlands" && s.mtn > 0.3) ||
        (biome === "bazaar" && s.mtn > 0.44) ||
        (biome === "caverns" && s.mtn > 0.42)
      ) {
        if ((gx + gy) % 2 === 0 && roll < 0.5)
          kind = biome === "caverns" && pick < 0.6 ? "spire" : "crag";
        else if (roll < 0.25) kind = biome === "highlands" ? "pine" : "boulder";
      } else if (forest) {
        if (roll < (edge ? 0.55 : 0.9)) {
          if (edge && pick < 0.45)
            kind = biome === "highlands" ? "bush" : biome === "caverns" ? "mushroom" : "bush";
          else
            kind = {
              jungle: () =>
                choose([
                  ["tree", 0.64],
                  ["treeAlt", 0.16],
                  ["bloomTree", 0.08],
                  ["palm", 0.12],
                ]),
              swamp: () =>
                choose([
                  ["willow", 0.45],
                  ["tree", 0.3],
                  ["dead", 0.1],
                  ["bush", 0.15],
                ]),
              highlands: () =>
                choose([
                  ["pine", 0.66],
                  ["tree", 0.22],
                  ["treeAlt", 0.12],
                ]),
              reef: () =>
                choose([
                  ["palm", 0.55],
                  ["tree", 0.25],
                  ["bloomBush", 0.2],
                ]),
              bazaar: () =>
                choose([
                  ["palm", 0.8],
                  ["bush", 0.2],
                ]),
              caverns: () =>
                choose([
                  ["tree", 0.3],
                  ["crystal", 0.25],
                  ["spire", 0.15],
                  ["mushroom", 0.3],
                ]),
            }[biome]();
        }
      } else if (c === SAND) {
        if (biome === "reef" || biome === "jungle") {
          if (roll < 0.08) kind = "palm";
        } else if (biome === "bazaar" && roll < 0.08)
          kind = choose([
            ["cactus", 0.6],
            ["rock", 0.4],
          ]);
      } else if (roll < 0.16) {
        kind = {
          jungle: () =>
            choose([
              ["bush", 0.3],
              ["fern", 0.3],
              ["palm", 0.15],
              ["bloomBush", 0.15],
              ["rock", 0.1],
            ]),
          swamp: () =>
            choose(
              clsAt(x, y + 12) === BANK || clsAt(x, y - 12) === BANK
                ? [["reeds", 1]]
                : [
                    ["reeds", 0.35],
                    ["mushroom", 0.2],
                    ["bush", 0.25],
                    ["dead", 0.1],
                    ["rock", 0.1],
                  ],
            ),
          highlands: () =>
            choose([
              ["bush", 0.35],
              ["rock", 0.35],
              ["boulder", 0.15],
              ["pine", 0.15],
            ]),
          reef: () =>
            choose([
              ["bush", 0.3],
              ["bloomBush", 0.3],
              ["fern", 0.2],
              ["palm", 0.2],
            ]),
          bazaar: () =>
            choose([
              ["cactus", 0.35],
              ["rock", 0.35],
              ["bush", 0.3],
            ]),
          caverns: () =>
            choose([
              ["crystal", 0.4],
              ["mushroom", 0.3],
              ["boulder", 0.3],
            ]),
        }[biome]();
      }
      if (!kind) continue;
      // Pines up on the heights, next to the rock and snow, carry snow.
      if (kind === "pine" && s.h > SNOW_PINE_H) kind = "pineSnow";
      const art = flora(biome, kind, vr);
      // The footprint must stand on land.
      const fl = clsAt(x - art.foot, y);
      const fr = clsAt(x + art.foot, y);
      if (isWater(fl) || isWater(fr) || fl === BANK || fr === BANK) continue;
      const small = kind === "fern" || kind === "reeds" || kind === "rock" || kind === "mushroom";
      place(art, x, y, flip, gy * 4096 + gx, !small);
    }

  // Hamlets: unclaimed lairs baked into the terrain, drawn wherever their art
  // reaches into the square (bounds from the composed art itself). A bazaar
  // place instead stands as a village cluster of buildings and folk
  // (ADR-0556), unless its ground is wet, when the lairs (which hunt for dry
  // spots) still draw.
  let hid = 0;
  for (const pl of features.places) {
    if (pl.x < wx0 - 12 || pl.x > wx1 + 12 || pl.y < wy0 - 8 || pl.y > wy1 + 8) continue;
    if (pl.biome === VILLAGE_BIOME && villageGroundDry(pl.x, pl.y)) {
      const ax = Math.round(pl.x * A);
      const ay = Math.round(pl.y * A);
      if (touches(ax - 190, ay - 130, 380, 240)) {
        const id = 2e9 + hid++;
        sprites.push({
          y: ay + 62,
          x: ax,
          id,
          draw: () => paintVillageCluster(buf, ax, ay, pl.id),
        });
      }
      continue;
    }
    for (const h of hamletLairs(pl, features)) {
      const id = 1e9 + hid++;
      const ax = Math.round(h.x * A);
      const ay = Math.round(h.y * A);
      // A lair is at most a few tiles across: skip far ones before composing.
      if (ax < ox - 240 || ax > ox + CHUNK + 240 || ay < oy - 80 || ay > oy + CHUNK + 320) continue;
      const art = hamletLairArt(h.key, pl.biome, h.tier);
      if (!touches(ax - art.anchorX, ay - art.anchorY, art.w, art.h)) continue;
      sprites.push({
        y: ay,
        x: ax,
        id,
        draw: () => {
          for (let j = 0; j < art.h; j++)
            for (let k = 0; k < art.w; k++) {
              const s = (j * art.w + k) * 4;
              const a = art.data[s + 3]!;
              if (a === 0) continue;
              buf.set(
                ax - art.anchorX + k,
                ay - art.anchorY + j,
                [art.data[s]!, art.data[s + 1]!, art.data[s + 2]!],
                a / 255,
              );
            }
        },
      });
    }
  }
  // One global order: ground line, then x, then a world id.
  sprites.sort((p, q) => p.y - q.y || p.x - q.x || p.id - q.id);
  for (const s of sprites) s.draw();
  return buf;
}

/** Highland elevation above which a pine is drawn snow-capped. */
export const SNOW_PINE_H = 0.57;

/** Candidate grid for Close scenery, in art px. */
const SP = 18;

/** Directions of the shore-rim test ring; `near` points sit at half the rim. */
const RING: readonly (readonly [number, number, boolean])[] = [
  [1, 0, false],
  [-1, 0, false],
  [0, 1, false],
  [0, -1, false],
  [Math.SQRT1_2, Math.SQRT1_2, false],
  [-Math.SQRT1_2, Math.SQRT1_2, false],
  [Math.SQRT1_2, -Math.SQRT1_2, false],
  [-Math.SQRT1_2, -Math.SQRT1_2, false],
  [1, 0, true],
  [-1, 0, true],
  [0, 1, true],
  [0, -1, true],
];

/** A scenery sprite's ground shadow radii (art px), centred 2 px right of its anchor. */
function shadowOf(art: SprArt): { rx: number; ry: number } {
  const rx = Math.max(art.foot * 1.7, art.w * 0.3);
  return { rx, ry: Math.max(2, rx * 0.32) };
}

let reach: { up: number; down: number; side: number } | null = null;
/**
 * How far any Close scenery sprite (art and shadow) reaches from its anchor,
 * measured over every kind and variant in every biome, plus the candidate
 * jitter: the candidate window and masks are sized from this, not guessed.
 */
export function closeReach(): { up: number; down: number; side: number } {
  if (reach) return reach;
  let up = 0;
  let down = 0;
  let side = 0;
  for (const b of WORLD_BIOMES)
    for (const k of FLORA_KINDS)
      for (let v = 0; v < FLORA_VARIANTS; v++) {
        const art = flora(b as BiomeId, k, (v + 0.5) / FLORA_VARIANTS);
        const sh = shadowOf(art);
        up = Math.max(up, art.ay, Math.ceil(sh.ry) + 1);
        down = Math.max(down, art.h - 1 - art.ay, Math.ceil(sh.ry) + 1);
        side = Math.max(side, art.ax, art.w - 1 - art.ax, Math.ceil(sh.rx) + 3);
      }
  reach = { up: up + 1, down: down + 1, side: side + 1 };
  return reach;
}

export { clamp };
