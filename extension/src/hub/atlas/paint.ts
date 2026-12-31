// The atlas chunk painter (ADR-0044). Runs in a Web Worker: each call paints
// one CHUNK x CHUNK art-pixel tile of one layer at one level of detail, with
// world-anchored coordinates so neighbouring chunks meet seamlessly. Terrain
// and roads depend only on the seed and are cached forever; territory and fog
// are repainted only when their data changes. Nothing is painted per frame.
import {
  type BiomeId,
  LANDMARKS,
  TRIBE_IDS,
  TRIBES,
  WORLD_BIOMES,
  WORLD_HEIGHT,
  WORLD_WIDTH,
} from "@wildweb/shared";
import { type DenFoot, paintCloseTerrain } from "./close/ground";
import { paintCloseRoads } from "./close/roads";
import { type InfluenceGrid, territoryAt } from "./datasource";
import type { AtlasFeatures, Pt, Road } from "./features";
import { composeLair } from "./lairs/kit";
import { ART_PX, CHUNK, type Lod } from "./lod";
import { clamp, fbm, hash2, hashString, sstep } from "./noise";
import { bayer, hex, mix, PixBuf, pal, type RGB, ramp, shade } from "./pix";
import { hamletLairs, wildlifeAt } from "./places";
import * as S from "./sprites";
import { BEACH_EDGE, LAND_EDGE, type Sample, sample } from "./terrain";

const P: Record<BiomeId, RGB[][]> = {
  jungle: [
    pal("#123a22", "#1b5229", "#256b30", "#36853a", "#4f9e3f", "#78b84c"),
    pal("#2a5a22", "#3b7429", "#548d32", "#6fa63d", "#93bf52", "#b4d36a"),
  ],
  swamp: [
    pal("#1a2924", "#22382d", "#2d4834", "#3a5a3c", "#4e6d48", "#668358"),
    pal("#29291f", "#383626", "#4a4730", "#5e5c3c", "#76724d", "#8f8a5f"),
  ],
  bazaar: [
    pal("#7a4a26", "#9a6232", "#b97d3f", "#d39b52", "#e5b86c", "#f2d48e"),
    pal("#6b3a24", "#88492b", "#a35c34", "#bf7442", "#d28e55", "#e2a96c"),
  ],
  caverns: [
    pal("#1a1824", "#24212e", "#312d3d", "#413c4f", "#554f64", "#6e677d"),
    pal("#152123", "#1c2d2f", "#253b3c", "#304e4b", "#3e645e", "#517b72"),
  ],
  reef: [
    pal("#2f5f2a", "#3f7a2e", "#559638", "#72b045", "#96c95a", "#bddf78"),
    pal("#3f6b2a", "#4f8a30", "#64a13a", "#82b847", "#a3cc5c", "#c4df7a"),
  ],
  highlands: [
    pal("#3b5a2a", "#4c7232", "#5e893a", "#759f45", "#8fb556", "#aac86c"),
    pal("#4a3f4a", "#5d5058", "#706268", "#887a76", "#a09288", "#b8ad9c"),
  ],
};
const ROCK = pal("#3a3b44", "#4e5059", "#64676f", "#7d8188", "#979ba0", "#b3b6b9");
const SNOW = pal("#8796ae", "#a7b4c8", "#c7d1df", "#e1e8f0", "#f3f6fa", "#ffffff");
const SAND = pal("#a2844e", "#bf9f62", "#d5b776", "#e6cc8c", "#f1dea6");
const MUD = pal("#2c2a20", "#3a372a", "#4a4634", "#5d5840");
const DARKSHORE = pal("#25222c", "#34303d", "#45404f", "#575163");
const SEA = pal("#0c1a36", "#10224a", "#142a58", "#183366", "#1d3d73");
const SHALLOW = pal("#1f4f80", "#26628f", "#2f779f", "#3b8cad");
const REEFW = pal("#16607e", "#1d7a93", "#2694a6", "#36adb6", "#56c4c2", "#80d8cf");
const SWAMPW = pal("#152a2b", "#1c3634", "#24433e", "#2e5148");
const LAKEW = pal("#1d4a78", "#255d8c", "#2f72a0", "#4a8fb8");
const FOAM = hex("#cdeef0");
// Cloud banks: shaded underside, two body tones, lit rim, bright crest.
const FOG = pal("#1a2342", "#2c3a62", "#3c4d7c", "#6f82b4", "#b4c2e6");

const p4 = (...h: [string, string, string, string]): S.Pal4 => [
  hex(h[0]),
  hex(h[1]),
  hex(h[2]),
  hex(h[3]),
];
const TREE_P: Record<BiomeId, S.Pal4> = {
  jungle: p4("#123d22", "#1f6430", "#3f913b", "#8fcb5c"),
  swamp: p4("#1b2b22", "#2c4433", "#4a6646", "#7a9468"),
  highlands: p4("#1d3b26", "#2e5a32", "#4f7d42", "#8fb070"),
  reef: p4("#1f5a2a", "#2f7c34", "#58a844", "#a6d86a"),
  bazaar: p4("#3a5a24", "#4f7a2c", "#76a03c", "#b0cc66"),
  caverns: p4("#1a2a2a", "#26403c", "#3f6a5c", "#7fb39a"),
};
const JUNGLE_DARK = p4("#0d2e1b", "#164a26", "#2a6e2f", "#5a9a48");
const JUNGLE_LIME = p4("#245222", "#3b7a28", "#6aa83a", "#b8dc6a");
const JUNGLE_BLOOM = p4("#1f4f26", "#2f7a34", "#d9708a", "#ffc0c8");
const ROOF: Record<BiomeId, RGB> = {
  jungle: hex("#7a5a34"),
  swamp: hex("#6a6a42"),
  bazaar: hex("#c07a46"),
  caverns: hex("#5a5472"),
  reef: hex("#e8b8a0"),
  highlands: hex("#8a8a90"),
};

export type Layer = "terrain" | "roads" | "territory" | "fog";

/** Bump when the painters change so cached chunks are repainted. */
export const PAINT_VERSION = 3;

interface Frame {
  lod: Lod;
  A: number;
  tpp: number;
  ox: number;
  oy: number;
}

function frame(lod: Lod, cx: number, cy: number): Frame {
  const A = ART_PX[lod];
  return { lod, A, tpp: 1 / A, ox: cx * CHUNK, oy: cy * CHUNK };
}
const w2a = (f: Frame, x: number, y: number): Pt => ({ x: x * f.A, y: y * f.A });
const a2w = (f: Frame, ax: number, ay: number): Pt => ({ x: ax / f.A, y: ay / f.A });

/** Settlement footprints (in world tiles) that scenery keeps clear of. */
function clearings(
  features: AtlasFeatures,
  lod: Lod,
): { x: number; y: number; rx: number; up: number; down: number }[] {
  const out: { x: number; y: number; rx: number; up: number; down: number }[] = [];
  for (const l of LANDMARKS) {
    const x = l.x + 0.5;
    const y = l.y + 0.5;
    if (lod === 2) out.push({ x, y, rx: 3.6, up: 6.4, down: 0.9 });
    else if (lod === 1) out.push({ x, y, rx: 2.4, up: 3.2, down: 0.6 });
    else out.push({ x, y, rx: 2.2, up: 3.4, down: 0.6 });
  }
  for (const p of features.places) {
    if (lod === 1) out.push({ x: p.x, y: p.y, rx: 0.9, up: 1.2, down: 0.3 });
    if (lod === 2) {
      for (const h of hamletLairs(p)) out.push({ x: h.x, y: h.y, rx: 1.0, up: 2.0, down: 0.3 });
      const w = wildlifeAt(p);
      if (w) out.push({ x: w.x, y: w.y, rx: 0.8, up: 1.3, down: 0.25 });
    }
  }
  return out;
}

/** Polyline points of features near a world rectangle (cheap bbox prefilter). */
function near(pts: readonly Pt[], x0: number, y0: number, x1: number, y1: number): boolean {
  for (let i = 0; i < pts.length; i += 6) {
    const p = pts[i]!;
    if (p.x >= x0 && p.y >= y0 && p.x <= x1 && p.y <= y1) return true;
  }
  const last = pts[pts.length - 1];
  return !!last && last.x >= x0 && last.y >= y0 && last.x <= x1 && last.y <= y1;
}

const lairCache = new Map<string, ReturnType<typeof composeLair>>();
function hamletLairArt(key: string, biome: BiomeId, tier: 0 | 1 | 2) {
  let art = lairCache.get(key);
  if (!art) {
    art = composeLair(key, biome, tier, null);
    if (lairCache.size > 400) lairCache.clear();
    lairCache.set(key, art);
  }
  return art;
}

export function paintTerrain(
  features: AtlasFeatures,
  lod: Lod,
  cx: number,
  cy: number,
  dens: readonly DenFoot[] = [],
): PixBuf {
  // The Close view has its own painter at the creature sprites' density (ADR-0049),
  // which clears the ground under the page's den lairs.
  return lod === 2
    ? paintCloseTerrain(features, cx, cy, dens)
    : paintFarTerrain(features, lod, cx, cy);
}

function paintFarTerrain(features: AtlasFeatures, lod: Lod, cx: number, cy: number): PixBuf {
  const f = frame(lod, cx, cy);
  const { A, tpp } = f;
  const buf = new PixBuf(CHUNK, CHUNK, f.ox, f.oy);
  // Fields on a padded grid so neighbour tests work across the chunk edge.
  const PAD = 3;
  const GW = CHUNK + PAD * 2;
  const N = GW * GW;
  const F = new Float32Array(N);
  const Hh = new Float32Array(N);
  const M = new Float32Array(N);
  const Mi = new Float32Array(N);
  const Mt = new Float32Array(N);
  const kind = new Uint8Array(N); // 0 sea, 1 land, 2 lake, 3 reef water
  const Bi = new Uint8Array(N);
  const fineAmp = lod === 0 ? 0.6 : 1;
  const gx0 = f.ox - PAD;
  const gy0 = f.oy - PAD;
  for (let y = 0; y < GW; y++)
    for (let x = 0; x < GW; x++) {
      const w = a2w(f, gx0 + x + 0.5, gy0 + y + 0.5);
      const i = y * GW + x;
      const s = sample(w.x, w.y, fineAmp);
      F[i] = s.f;
      Hh[i] = s.h;
      M[i] = s.moist;
      Mi[i] = s.micro;
      Mt[i] = s.mtn;
      Bi[i] = s.bi;
      kind[i] = s.land ? 1 : s.lake ? 2 : s.reefWater ? 3 : 0;
    }
  const gi = (ax: number, ay: number): number => {
    const x = Math.max(0, Math.min(GW - 1, ax - gx0));
    const y = Math.max(0, Math.min(GW - 1, ay - gy0));
    return y * GW + x;
  };
  const K = lod === 0 ? 0.55 : lod === 1 ? 0.5 : 0.35;
  const microAmp = lod === 0 ? 0.22 : lod === 1 ? 0.28 : 0.34;
  for (let y = f.oy; y < f.oy + CHUNK; y++)
    for (let x = f.ox; x < f.ox + CHUNK; x++) {
      const i = gi(x, y);
      const biome = WORLD_BIOMES[Bi[i]!] as BiomeId;
      const k = kind[i]!;
      if (k === 1) {
        const sl = (Hh[gi(x - 1, y - 1)]! - Hh[gi(x + 1, y + 1)]!) / (2.83 * tpp);
        let val =
          0.5 + clamp(sl * K, -0.4, 0.4) + (Hh[i]! - 0.35) * 0.35 + (Mi[i]! - 0.5) * microAmp;
        if (lod === 2) val += (hash2(x >> 1, y >> 1, 7) - 0.5) * 0.18;
        const alt = M[i]! + (bayer(x, y) - 0.5) * 0.1 > 0.6;
        let p = P[biome][alt ? 1 : 0]!;
        const fv = F[i]!;
        if (biome === "highlands" && Hh[i]! > 0.6) {
          p = Hh[i]! > 0.74 && sl > -0.02 ? SNOW : ROCK;
          val += 0.05;
        }
        if (biome === "caverns" && Mt[i]! > 0.5) p = ROCK.map((c) => mix(c, hex("#2a2340"), 0.45));
        let c: RGB;
        if (fv > BEACH_EDGE - 0.012 && biome !== "swamp" && biome !== "caverns")
          c = ramp(SAND, val + 0.1, x, y);
        else if (fv > BEACH_EDGE - 0.01 && biome === "swamp") c = ramp(MUD, val, x, y);
        else if (fv > BEACH_EDGE - 0.01 && biome === "caverns") c = ramp(DARKSHORE, val, x, y);
        else c = ramp(p, val, x, y);
        const coastN =
          kind[gi(x + 1, y)] !== 1 ||
          kind[gi(x - 1, y)] !== 1 ||
          kind[gi(x, y + 1)] !== 1 ||
          kind[gi(x, y - 1)] !== 1;
        if (
          lod > 0 &&
          !coastN &&
          (kind[gi(x + 2, y)] === 2 ||
            kind[gi(x - 2, y)] === 2 ||
            kind[gi(x, y + 2)] === 2 ||
            kind[gi(x, y - 2)] === 2)
        )
          c = mix(c, SAND[2]!, biome === "swamp" ? 0.15 : 0.5);
        if (kind[gi(x, y + 1)] !== 1 && lod >= 1) c = shade(c, 0.72);
        buf.set(x, y, c);
      } else {
        const landN = (dx: number, dy: number): boolean => kind[gi(x + dx, y + dy)] === 1;
        const touching = landN(1, 0) || landN(-1, 0) || landN(0, 1) || landN(0, -1);
        const d = F[i]! - LAND_EDGE;
        let c: RGB;
        if (k === 2) c = ramp(biome === "swamp" ? SWAMPW : LAKEW, 0.5 + (Mi[i]! - 0.5) * 0.6, x, y);
        else if (k === 3 || (biome === "reef" && d < 0.25))
          c = ramp(REEFW, 1 - clamp(d * 3.2) * 0.8 + (Mi[i]! - 0.5) * 0.25, x, y);
        else if (d < 0.14) c = ramp(SHALLOW, 1 - d / 0.14 + (Mi[i]! - 0.5) * 0.3, x, y);
        else
          c = ramp(
            SEA,
            1 - clamp((d - 0.14) / 0.9) + (fbm((x * tpp) / 3, (y * tpp) / 3, 99) - 0.5) * 0.5,
            x,
            y,
          );
        const band = (lvl: number): boolean => {
          const a = F[i]! - LAND_EDGE;
          const r = F[gi(x + 1, y)]! - LAND_EDGE;
          const u = F[gi(x, y + 1)]! - LAND_EDGE;
          return (a - lvl) * (r - lvl) < 0 || (a - lvl) * (u - lvl) < 0;
        };
        if (k === 0 && band(0.07)) c = mix(c, FOAM, 0.35);
        if (k === 0 && band(0.2) && (x + y) % 2 === 0) c = mix(c, FOAM, 0.18);
        if (touching) c = mix(c, FOAM, k === 2 && biome === "swamp" ? 0.35 : 0.85);
        if (lod === 2 && k === 2 && hash2(x >> 2, y >> 2, 31) < 0.04) c = hex("#4f7a3a");
        buf.set(x, y, c);
      }
    }

  // Occupancy mask (chunk + margin) so scenery keeps off rivers, roads and settlements.
  const MARGIN = lod === 2 ? 56 : lod === 1 ? 20 : 10;
  const OW = CHUNK + MARGIN * 2;
  const occ = new Uint8Array(OW * OW);
  const ox0 = f.ox - MARGIN;
  const oy0 = f.oy - MARGIN;
  const mark = (ax: number, ay: number, r: number): void => {
    const x0 = Math.max(0, Math.round(ax) - r - ox0);
    const x1 = Math.min(OW - 1, Math.round(ax) + r - ox0);
    const y0 = Math.max(0, Math.round(ay) - r - oy0);
    const y1 = Math.min(OW - 1, Math.round(ay) + r - oy0);
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) occ[y * OW + x] = 1;
  };
  const occAt = (ax: number, ay: number): boolean => {
    const x = Math.round(ax) - ox0;
    const y = Math.round(ay) - oy0;
    return x >= 0 && y >= 0 && x < OW && y < OW && occ[y * OW + x] === 1;
  };
  const wx0 = (f.ox - MARGIN) * tpp;
  const wy0 = (f.oy - MARGIN) * tpp;
  const wx1 = (f.ox + CHUNK + MARGIN) * tpp;
  const wy1 = (f.oy + CHUNK + MARGIN) * tpp;
  const inChunkRange = (ax: number, ay: number, m: number): boolean =>
    ax >= f.ox - m && ay >= f.oy - m && ax <= f.ox + CHUNK + m && ay <= f.oy + CHUNK + m;

  // Rivers: bank, body, glints.
  const rivers = features.rivers.filter((rv) => near(rv.pts, wx0 - 4, wy0 - 4, wx1 + 4, wy1 + 4));
  for (const pass of [0, 1, 2])
    for (const rv of rivers) {
      const n = rv.pts.length;
      const body = rv.biome === "swamp" ? hex("#4f8a78") : hex(lod === 0 ? "#5fb0e0" : "#3f8fc0");
      const bank = hex("#16303c");
      const hi = hex("#8fd0e8");
      const widthAt = (t: number): number =>
        lod === 0 ? 0.6 + t * 0.6 : lod === 1 ? 0.8 + t * 1.6 : 2.5 + t * 5;
      for (let k = 0; k < n - 1; k++) {
        const a = w2a(f, rv.pts[k]!.x, rv.pts[k]!.y);
        const b = w2a(f, rv.pts[k + 1]!.x, rv.pts[k + 1]!.y);
        if (!inChunkRange(a.x, a.y, MARGIN + 12) && !inChunkRange(b.x, b.y, MARGIN + 12)) continue;
        const L = Math.hypot(b.x - a.x, b.y - a.y);
        const steps = Math.max(1, Math.ceil(L * 2));
        const wv = widthAt(k / n);
        for (let s = 0; s <= steps; s++) {
          const px = a.x + ((b.x - a.x) * s) / steps;
          const py = a.y + ((b.y - a.y) * s) / steps;
          if (pass === 0) {
            if (lod > 0) buf.disc(px, py, wv + 0.8, bank);
            mark(px, py, Math.ceil(wv) + 2);
          } else if (pass === 1) {
            if (lod === 0) buf.set(px, py, body);
            else buf.disc(px, py, wv, body);
          } else if (lod >= 2 && wv > 1.5 && (Math.round(px) + Math.round(py) * 3) % 7 === 0)
            buf.set(px - wv * 0.3, py - wv * 0.3, hi);
        }
      }
    }
  // Roads only mark the mask here; they are painted on their own layer.
  for (const r of features.roads) {
    if (r.kind === "ferry" || !near(r.pts, wx0 - 2, wy0 - 2, wx1 + 2, wy1 + 2)) continue;
    const pts = r.pts.map((p) => w2a(f, p.x, p.y));
    for (let k = 0; k < pts.length - 1; k++) {
      const a = pts[k]!;
      const b = pts[k + 1]!;
      if (!inChunkRange(a.x, a.y, MARGIN + 12)) continue;
      const L = Math.hypot(b.x - a.x, b.y - a.y);
      const steps = Math.max(1, Math.ceil(L));
      for (let s = 0; s <= steps; s++)
        mark(
          a.x + ((b.x - a.x) * s) / steps,
          a.y + ((b.y - a.y) * s) / steps,
          lod === 2 ? 9 : r.kind === "track" ? 1 : 2,
        );
    }
  }
  for (const c of clearings(features, lod)) {
    const a = w2a(f, c.x, c.y);
    if (!inChunkRange(a.x, a.y, MARGIN + c.rx * A + c.up * A)) continue;
    const rx = c.rx * A;
    for (let y = Math.round(a.y - c.up * A); y <= a.y + c.down * A; y++)
      for (let x = Math.round(a.x - rx); x <= a.x + rx; x++) {
        const lx = x - ox0;
        const ly = y - oy0;
        if (lx >= 0 && ly >= 0 && lx < OW && ly < OW) occ[ly * OW + lx] = 1;
      }
  }

  // Wave glyphs in open sea.
  {
    const sp = lod === 0 ? 5 : lod === 1 ? 2.4 : 0.6;
    const p0 = a2w(f, f.ox, f.oy);
    const p1 = a2w(f, f.ox + CHUNK, f.oy + CHUNK);
    for (let gy = Math.floor(p0.y / sp) - 1; gy <= p1.y / sp + 1; gy++)
      for (let gx = Math.floor(p0.x / sp) - 1; gx <= p1.x / sp + 1; gx++) {
        if (hash2(gx, gy, 777) > 0.55) continue;
        const a = w2a(f, (gx + hash2(gx, gy, 778)) * sp, (gy + hash2(gx, gy, 779)) * sp);
        const ax = Math.round(a.x);
        const ay = Math.round(a.y);
        const i = gi(ax, ay);
        if (!buf.inside(ax, ay) && !buf.inside(ax + 5, ay)) continue;
        const s = buf.inside(ax, ay) ? null : sample(ax * tpp, ay * tpp, fineAmp);
        const k = s ? (s.land ? 1 : s.lake ? 2 : s.reefWater ? 3 : 0) : kind[i];
        const fv = s ? s.f : F[i]!;
        if (k !== 0 || fv - LAND_EDGE < 0.12) continue;
        const wc = mix(buf.get(ax, ay), FOAM, 0.35);
        buf.set(ax, ay, wc);
        buf.set(ax + 1, ay - 1, wc);
        buf.set(ax + 2, ay - 1, wc);
        buf.set(ax + 3, ay, wc);
        if (lod > 0) {
          buf.set(ax + 4, ay, wc);
          buf.set(ax + 5, ay - 1, wc);
        }
      }
  }

  // Scenery sprites, y-sorted, drawn by every chunk they overlap.
  type Spr = { y: number; x: number; draw: () => void };
  const sprites: Spr[] = [];
  const sp = lod === 0 ? 1.25 : lod === 1 ? 0.62 : 0.32;
  const p0 = a2w(f, f.ox - MARGIN, f.oy - MARGIN / 2);
  const p1 = a2w(f, f.ox + CHUNK + MARGIN, f.oy + CHUNK + MARGIN);
  for (let gy = Math.floor(p0.y / sp); gy <= p1.y / sp; gy++)
    for (let gx = Math.floor(p0.x / sp); gx <= p1.x / sp; gx++) {
      const wx = (gx + hash2(gx, gy, 11)) * sp;
      const wy = (gy + hash2(gx, gy, 12)) * sp;
      const a = w2a(f, wx, wy);
      const ax = Math.round(a.x);
      const ay = Math.round(a.y);
      const inPad = ax >= gx0 && ay >= gy0 && ax < gx0 + GW && ay < gy0 + GW;
      const s: Sample | null = inPad ? null : sample(wx, wy, fineAmp);
      const i = gi(ax, ay);
      const land = s ? s.land : kind[i] === 1;
      if (!land) continue;
      const fv = s ? s.f : F[i]!;
      const moist = s ? s.moist : M[i]!;
      const mt = s ? s.mtn : Mt[i]!;
      const biome = WORLD_BIOMES[s ? s.bi : Bi[i]!] as BiomeId;
      if (fv > BEACH_EDGE - 0.02 && biome !== "reef") continue;
      if (occAt(ax, ay)) continue;
      const roll = hash2(gx, gy, 13);
      const roll2 = hash2(gx, gy, 14);
      if (
        !(lod === 2 && biome === "jungle") &&
        mt > (biome === "highlands" ? 0.28 : 0.42) &&
        (biome === "highlands" ||
          biome === "caverns" ||
          biome === "jungle" ||
          biome === "bazaar") &&
        ((gx % 2 === 0 && gy % 2 === 0) || mt > 0.7)
      ) {
        const w = (lod === 0 ? 7 : lod === 1 ? 15 : 60) * (0.75 + mt * 0.6) * (0.85 + roll * 0.3);
        const hgt = w * (biome === "bazaar" ? 0.45 : 0.62 + roll2 * 0.15);
        const pm =
          biome === "highlands"
            ? {
                lit: hex("#a3a7ae"),
                mid: hex("#7a7f88"),
                dark: hex("#4f5560"),
                snow: hex("#f4f7fa"),
                snowLine: 0.28 + mt * 0.15,
              }
            : biome === "caverns"
              ? {
                  lit: hex("#5d5570"),
                  mid: hex("#423b54"),
                  dark: hex("#2a2438"),
                  ...(mt > 0.7 ? { snow: hex("#7fe8ea") } : {}),
                  snowLine: 0.12,
                }
              : biome === "bazaar"
                ? { lit: hex("#d27a45"), mid: hex("#a85a32"), dark: hex("#7a3c22"), flat: true }
                : { lit: hex("#4f9a42"), mid: hex("#2f7034"), dark: hex("#1c4a26") };
        sprites.push({
          y: ay,
          x: ax,
          draw: () => S.mountain(buf, ax, ay, Math.round(w), Math.round(hgt), pm),
        });
        continue;
      }
      if (mt > 0.35 && biome !== "swamp") continue;
      const tp = TREE_P[biome];
      const sz = lod === 0 ? 1 : lod === 1 ? 3.2 : 8;
      switch (biome) {
        case "jungle": {
          const clear = fbm(wx / 3.2, wy / 3.2, 4242, 2);
          const dens = 0.08 + 0.92 * sstep(0.36, 0.52, clear);
          const tone = fbm(wx / 6, wy / 6, 4343, 2) + (roll2 - 0.5) * 0.25;
          const tpj = tone < 0.42 ? JUNGLE_DARK : tone > 0.6 ? JUNGLE_LIME : tp;
          if (roll < dens)
            sprites.push({
              y: ay,
              x: ax,
              draw: () =>
                S.roundTree(
                  buf,
                  ax,
                  ay,
                  sz * (0.75 + roll2 * 0.6),
                  roll2 > 0.965 ? JUNGLE_BLOOM : tpj,
                ),
            });
          else if (lod >= 1 && roll < dens + 0.05)
            sprites.push({
              y: ay,
              x: ax,
              draw: () => S.palm(buf, ax, ay, lod === 1 ? 8 : 24, roll2 < 0.5, tp),
            });
          else if (lod === 2 && roll < dens + 0.3)
            sprites.push({ y: ay, x: ax, draw: () => fern(buf, ax, ay) });
          else if (lod === 2 && roll < dens + 0.5)
            sprites.push({ y: ay, x: ax, draw: () => tuft(buf, ax, ay, roll2) });
          break;
        }
        case "swamp":
          if (roll < 0.5)
            sprites.push({
              y: ay,
              x: ax,
              draw: () =>
                roll2 < 0.25 && lod > 0
                  ? S.deadTree(buf, ax, ay, sz * 2.2)
                  : S.willow(buf, ax, ay, sz * (0.8 + roll2 * 0.4), tp),
            });
          else if (lod === 2 && roll < 0.7)
            sprites.push({ y: ay, x: ax, draw: () => tuft(buf, ax, ay, roll2) });
          break;
        case "highlands":
          if (moist > 0.5 && roll < 0.7)
            sprites.push({
              y: ay,
              x: ax,
              draw: () =>
                S.pine(buf, ax, ay, (lod === 0 ? 3 : lod === 1 ? 9 : 26) * (0.8 + roll2 * 0.5), tp),
            });
          else if (roll < 0.06 && lod > 0)
            sprites.push({
              y: ay,
              x: ax,
              draw: () => S.rock(buf, ax, ay, sz * 0.5, hex("#8d9096")),
            });
          else if (lod === 2 && roll < 0.3)
            sprites.push({ y: ay, x: ax, draw: () => tuft(buf, ax, ay, roll2) });
          break;
        case "reef":
          if (roll < 0.35)
            sprites.push({
              y: ay,
              x: ax,
              draw: () =>
                S.palm(
                  buf,
                  ax,
                  ay,
                  (lod === 0 ? 4 : lod === 1 ? 9 : 26) * (0.8 + roll2 * 0.4),
                  roll2 < 0.5,
                  tp,
                ),
            });
          else if (lod === 2 && roll < 0.5)
            sprites.push({ y: ay, x: ax, draw: () => tuft(buf, ax, ay, roll2) });
          break;
        case "bazaar":
          if (moist > 0.66 && roll < 0.6)
            sprites.push({
              y: ay,
              x: ax,
              draw: () => S.palm(buf, ax, ay, lod === 0 ? 4 : lod === 1 ? 8 : 24, roll2 < 0.5, tp),
            });
          else if (roll < 0.05 && lod > 0)
            sprites.push({ y: ay, x: ax, draw: () => S.cactus(buf, ax, ay, lod === 1 ? 6 : 16) });
          else if (roll < 0.09 && lod > 0)
            sprites.push({
              y: ay,
              x: ax,
              draw: () => S.rock(buf, ax, ay, sz * 0.5, hex("#b5774a")),
            });
          break;
        case "caverns":
          if (roll < 0.1)
            sprites.push({
              y: ay,
              x: ax,
              draw: () => S.crystal(buf, ax, ay, lod === 0 ? 3 : lod === 1 ? 7 : 20),
            });
          else if (roll < 0.32)
            sprites.push({
              y: ay,
              x: ax,
              draw: () =>
                S.spire(buf, ax, ay, (lod === 0 ? 4 : lod === 1 ? 9 : 28) * (0.7 + roll2 * 0.6)),
            });
          break;
      }
    }

  // Named places: tiny hamlets in the Region view, unclaimed lairs up close.
  for (const pl of features.places) {
    const a = w2a(f, pl.x, pl.y);
    if (!inChunkRange(a.x, a.y, lod === 2 ? 140 : 24)) continue;
    if (lod === 1) {
      const ax = Math.round(a.x);
      const ay = Math.round(a.y);
      sprites.push({ y: ay, x: ax, draw: () => hamletIcon(buf, ax, ay, pl.biome) });
    } else if (lod === 2) {
      for (const h of hamletLairs(pl)) {
        const ha = w2a(f, h.x, h.y);
        const ax = Math.round(ha.x);
        const ay = Math.round(ha.y);
        sprites.push({
          y: ay,
          x: ax,
          draw: () => {
            const art = hamletLairArt(h.key, pl.biome, h.tier);
            buf.blit(art, ax - art.anchorX, ay - art.anchorY);
          },
        });
      }
    }
  }
  sprites.sort((p, q) => p.y - q.y || p.x - q.x);
  for (const s of sprites) s.draw();
  return buf;
}

/** Region-view hamlet: three tiny lair mounds in the biome's material. */
function hamletIcon(b: PixBuf, x: number, y: number, biome: BiomeId): void {
  const roof = ROOF[biome];
  const out = shade(roof, 0.25);
  for (const [hx, hy, r] of [
    [-3, 0, 2.6],
    [3, 1, 2.2],
    [0, -2, 2.4],
  ] as const) {
    b.disc(x + hx, y + hy, r + 1, out);
  }
  for (const [hx, hy, r] of [
    [0, -2, 2.4],
    [-3, 0, 2.6],
    [3, 1, 2.2],
  ] as const) {
    b.disc(x + hx, y + hy, r, roof);
    b.set(x + hx - 1, y + hy - 1, mix(roof, [255, 240, 210], 0.4));
    b.set(x + hx, y + hy + 1, hex("#1a1210"));
  }
}

function tuft(b: PixBuf, x: number, y: number, r: number): void {
  const d = hex("#3f8a34");
  const l = hex("#8cc25a");
  b.set(x, y, d);
  b.set(x - 1, y - 1, l);
  b.set(x + 1, y - 1, d);
  b.set(x, y - 2, l);
  b.set(x + 2, y, d);
  b.set(x - 2, y, d);
  if (r < 0.3) {
    b.set(x + 3, y - 2, hex("#f2d06b"));
    b.set(x + 4, y - 3, hex("#fff3c0"));
  } else if (r < 0.45) b.set(x - 3, y - 2, hex("#e07a9a"));
}

function fern(b: PixBuf, x: number, y: number): void {
  const c = hex("#2f7a34");
  const l = hex("#5aa846");
  for (const [dx, dy] of [
    [-3, -2],
    [-2, -3],
    [-1, -4],
    [0, -4],
    [1, -3],
    [2, -2],
    [3, -1],
    [-4, -1],
  ] as const)
    b.set(x + dx, y + dy, (dx + dy) % 2 ? c : l);
  b.set(x, y - 1, c);
  b.set(x - 1, y - 2, l);
  b.set(x + 1, y - 2, l);
}

/** Roads, tracks, ferries and sea lanes on a transparent layer (toggled by the Roads chip). */
export function paintRoads(features: AtlasFeatures, lod: Lod, cx: number, cy: number): PixBuf {
  return lod === 2 ? paintCloseRoads(features, cx, cy) : paintFarRoads(features, lod, cx, cy);
}

function paintFarRoads(features: AtlasFeatures, lod: Lod, cx: number, cy: number): PixBuf {
  const f = frame(lod, cx, cy);
  const buf = new PixBuf(CHUNK, CHUNK, f.ox, f.oy);
  const m = 12;
  const inRange = (x: number, y: number): boolean =>
    x >= f.ox - m && y >= f.oy - m && x <= f.ox + CHUNK + m && y <= f.oy + CHUNK + m;
  const drawRoad = (r: Road): void => {
    const minor = r.kind === "track";
    if (minor && lod === 0) return;
    const pts = r.pts.map((p) => w2a(f, p.x, p.y));
    const tan = hex("#d9b878");
    const tanD = hex("#a57f45");
    const edge = hex("#2a1c10");
    for (const pass of [0, 1]) {
      let dist = 0;
      for (let k = 0; k < pts.length - 1; k++) {
        const a = pts[k]!;
        const b = pts[k + 1]!;
        const L = Math.hypot(b.x - a.x, b.y - a.y);
        const steps = Math.max(1, Math.ceil(L * 2));
        if (!inRange(a.x, a.y) && !inRange(b.x, b.y)) {
          dist += L;
          continue;
        }
        for (let s = 0; s < steps; s++) {
          const px = a.x + ((b.x - a.x) * s) / steps;
          const py = a.y + ((b.y - a.y) * s) / steps;
          dist += L / steps;
          if (r.kind === "ferry") {
            if (pass === 1 && Math.floor(dist / 3) % 2 === 0) buf.set(px, py, hex("#b9d6ee"), 0.8);
            continue;
          }
          if (lod === 0) {
            if (pass === 1 && Math.floor(dist) % 3 !== 2) buf.set(px, py, tan);
          } else if (lod === 1) {
            if (minor) {
              if (pass === 1 && Math.floor(dist / 2) % 2 === 0) buf.set(px, py, tanD);
            } else if (pass === 0) buf.disc(px, py, 1.4, edge);
            else buf.disc(px, py, 0.7, Math.floor(dist / 3) % 2 ? tan : tanD);
          } else {
            const wide = minor ? 3.5 : 5.5;
            if (pass === 0) buf.disc(px, py, wide + 1.5, hex("#5a4226"));
            else {
              buf.disc(px, py, wide, hex("#9a7a4a"));
              if (hash2(Math.round(px), Math.round(py), 5) < 0.05) buf.set(px, py, hex("#c9ad7a"));
              if (hash2(Math.round(px), Math.round(py), 6) < 0.03)
                buf.set(px + 1, py, hex("#6e5434"));
            }
          }
        }
      }
    }
  };
  for (const r of features.roads) drawRoad(r);
  if (lod < 2)
    for (const l of features.seaLanes) {
      const a = w2a(f, l.a.x, l.a.y);
      const b = w2a(f, l.b.x, l.b.y);
      const c = w2a(f, l.c.x, l.c.y);
      const L = Math.hypot(b.x - a.x, b.y - a.y);
      for (let s = 0; s <= L * 2; s++) {
        const t = s / (L * 2);
        const px = (1 - t) * (1 - t) * a.x + 2 * (1 - t) * t * c.x + t * t * b.x;
        const py = (1 - t) * (1 - t) * a.y + 2 * (1 - t) * t * c.y + t * t * b.y;
        if (Math.floor(s / (lod === 0 ? 4 : 6)) % 2 === 0) buf.set(px, py, hex("#c9dcf0"), 0.75);
      }
      const sx = Math.round(0.25 * a.x + 0.5 * c.x + 0.25 * b.x);
      const sy = Math.round(0.25 * a.y + 0.5 * c.y + 0.25 * b.y);
      if (!inRange(sx, sy)) continue;
      // A small sailing boat at the lane's midpoint.
      const hull = hex("#6a4224");
      buf.rect(sx - 3, sy, 7, 1, hex("#1e140c"));
      buf.rect(sx - 2, sy + 1, 5, 1, hull);
      buf.rect(sx - 1, sy + 2, 3, 1, hex("#3a2412"));
      buf.rect(sx, sy - 4, 1, 4, hex("#3a2412"));
      buf.rect(sx + 1, sy - 4, 2, 3, hex("#f4ecd8"));
      buf.set(sx + 1, sy - 1, hex("#c9bba0"));
      buf.set(sx - 1, sy - 3, hex("#e9dcc0"));
    }
  return buf;
}

const TRIBE_RGB = TRIBE_IDS.map((id) => hex(TRIBES[id].colour));

/** Tribe territory: a light wash with a dashed border, from the live influence grid. */
export function paintTerritory(grid: InfluenceGrid, lod: Lod, cx: number, cy: number): PixBuf {
  const f = frame(lod, cx, cy);
  const buf = new PixBuf(CHUNK, CHUNK, f.ox, f.oy);
  if (lod === 2) return buf;
  const W = CHUNK + 2;
  const tr = new Int8Array(W * W);
  const land = new Uint8Array(W * W);
  for (let y = 0; y < W; y++)
    for (let x = 0; x < W; x++) {
      const w = a2w(f, f.ox + x - 1 + 0.5, f.oy + y - 1 + 0.5);
      const s = sample(w.x, w.y, lod === 0 ? 0.6 : 1);
      land[y * W + x] = s.land ? 1 : 0;
      tr[y * W + x] = s.land ? territoryAt(grid, w.x, w.y).tribe : -1;
    }
  for (let y = 1; y <= CHUNK; y++)
    for (let x = 1; x <= CHUNK; x++) {
      const i = y * W + x;
      const t = tr[i]!;
      if (!land[i] || t < 0) continue;
      const tc = TRIBE_RGB[t]!;
      const ax = f.ox + x - 1;
      const ay = f.oy + y - 1;
      const edge = [i + 1, i - 1, i + W, i - W].some((j) => land[j] === 1 && tr[j] !== t);
      if (edge) {
        if (Math.floor((ax + ay) / (lod === 0 ? 2 : 3)) % 2 === 0)
          buf.set(ax, ay, mix(tc, [255, 245, 225], 0.35));
      } else buf.set(ax, ay, tc, lod === 0 ? 0.2 : 0.13);
    }
  return buf;
}

/** Explored field (0..1 per fog cell), blurred once per fog change, for cloud painting. */
export interface FogField {
  cols: number;
  rows: number;
  cellTiles: number;
  explored: Float32Array;
}

const S_FOG = hashString("atlas:fog");

/** Fog of war as painted cloud banks over unexplored land (on-device data only). */
export function paintFog(field: FogField, lod: Lod, cx: number, cy: number): PixBuf {
  const f = frame(lod, cx, cy);
  const buf = new PixBuf(CHUNK, CHUNK, f.ox, f.oy);
  const PAD = 5;
  const W = CHUNK + PAD * 2;
  const C = new Float32Array(W * W);
  const exploredAt = (x: number, y: number): number => {
    const gx = x / field.cellTiles - 0.5;
    const gy = y / field.cellTiles - 0.5;
    const c0 = Math.floor(gx);
    const r0 = Math.floor(gy);
    const fx = gx - c0;
    const fy = gy - r0;
    const at = (c: number, r: number): number =>
      c < 0 || r < 0 || c >= field.cols || r >= field.rows
        ? 0
        : field.explored[r * field.cols + c]!;
    return (
      at(c0, r0) * (1 - fx) * (1 - fy) +
      at(c0 + 1, r0) * fx * (1 - fy) +
      at(c0, r0 + 1) * (1 - fx) * fy +
      at(c0 + 1, r0 + 1) * fx * fy
    );
  };
  const cs = lod === 2 ? 0.35 : 1;
  for (let y = 0; y < W; y++)
    for (let x = 0; x < W; x++) {
      const w = a2w(f, f.ox + x - PAD + 0.5, f.oy + y - PAD + 0.5);
      const edge = Math.min(w.x, w.y, WORLD_WIDTH - w.x, WORLD_HEIGHT - w.y);
      const fogv = Math.max(1 - sstep(2, 26, edge), 1 - sstep(0.1, 0.75, exploredAt(w.x, w.y)));
      C[y * W + x] = fogv + (fbm(w.x / (7 * cs), w.y / (5 * cs), S_FOG, 3) - 0.5) * 0.8;
    }
  const cAt = (x: number, y: number): number =>
    C[Math.max(0, Math.min(W - 1, y + PAD)) * W + Math.max(0, Math.min(W - 1, x + PAD))]!;
  for (let y = 0; y < CHUNK; y++)
    for (let x = 0; x < CHUNK; x++) {
      const c = cAt(x, y);
      const ax = f.ox + x;
      const ay = f.oy + y;
      if (c < 0.44) continue;
      if (c < 0.5) {
        if ((ax + ay) % 2 === 0) buf.set(ax, ay, FOG[1]!, 0.65);
        continue;
      }
      let col = ramp([FOG[1]!, FOG[2]!], clamp((c - 0.5) * 1.2), ax, ay);
      if (cAt(x, y - 2) < 0.5 || cAt(x, y - 1) < 0.5) col = FOG[4]!;
      else if (cAt(x, y - 4) < 0.5) col = FOG[3]!;
      else if (cAt(x, y + 2) < 0.5) col = FOG[0]!;
      else if (c > 0.6) {
        const w = a2w(f, ax + 0.5, ay + 0.5);
        const w2 = a2w(f, ax + 0.5, ay - 1.5);
        const n2 = fbm(w.x / (3.2 * cs), w.y / (2 * cs), S_FOG ^ 0x77, 3);
        const n2u = fbm(w2.x / (3.2 * cs), w2.y / (2 * cs), S_FOG ^ 0x77, 3);
        if (n2 > 0.56) col = n2u <= 0.56 ? FOG[4]! : FOG[2]!;
        else if (n2 > 0.5 && n2u <= 0.5) col = FOG[3]!;
      }
      buf.set(ax, ay, col);
    }
  return buf;
}

/** Blurs the fog bitset into an explored field (1 = explored). */
export function fogField(
  cols: number,
  rows: number,
  cellTiles: number,
  revealed: (c: number, r: number) => boolean,
): FogField {
  const raw = new Float32Array(cols * rows);
  for (let r = 0; r < rows; r++)
    for (let c = 0; c < cols; c++) raw[r * cols + c] = revealed(c, r) ? 1 : 0;
  const K = [0.25, 0.5, 0.25];
  let cur = raw;
  for (let pass = 0; pass < 3; pass++) {
    const tmp = new Float32Array(cols * rows);
    for (let r = 0; r < rows; r++)
      for (let c = 0; c < cols; c++) {
        let s = 0;
        for (let k = -1; k <= 1; k++)
          s += (cur[r * cols + Math.max(0, Math.min(cols - 1, c + k))] ?? 0) * K[k + 1]!;
        tmp[r * cols + c] = s;
      }
    const nxt = new Float32Array(cols * rows);
    for (let r = 0; r < rows; r++)
      for (let c = 0; c < cols; c++) {
        let s = 0;
        for (let k = -1; k <= 1; k++)
          s += (tmp[Math.max(0, Math.min(rows - 1, r + k)) * cols + c] ?? 0) * K[k + 1]!;
        nxt[r * cols + c] = s;
      }
    cur = nxt;
  }
  const out = new Float32Array(cols * rows);
  for (let i = 0; i < cols * rows; i++) out[i] = Math.max(cur[i]!, raw[i]! * 0.7);
  return { cols, rows, cellTiles, explored: out };
}
