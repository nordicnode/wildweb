// Close-view roads (ADR-0049): outlined dirt paths with worn edges, wheel ruts
// on highways and stepping-stone pebbles, gently meandering (close/paths.ts),
// joined cleanly at junctions (one distance field), and plank bridges with
// rails where a road crosses a river. Drawn on the transparent roads layer.
import { type BiomeId, WORLD_BIOMES } from "@wildweb/shared";
import type { AtlasFeatures } from "../features";
import { ART_PX, CHUNK } from "../lod";
import { hash2 } from "../noise";
import { hex, PixBuf, type RGB } from "../pix";
import type { Ramp } from "../style";
import { sample } from "../terrain";
import { riverField, roadField } from "./paths";
import { isTrail, lairSpurs, SPUR_HALF, type SpurDen, TRAIL_HALF } from "./spurs";

const R = (a: string, b: string, c: string, d: string): Ramp => [hex(a), hex(b), hex(c), hex(d)];

const ROAD: Record<BiomeId, Ramp> = {
  jungle: R("#dcb47a", "#c09660", "#9c7648", "#6a4c30"),
  swamp: R("#b0a074", "#928258", "#726444", "#4a402e"),
  highlands: R("#d0c09c", "#b0a07c", "#8c7e62", "#5c5244"),
  reef: R("#fff2d0", "#ecd8ac", "#cdb486", "#94805e"),
  bazaar: R("#f6dcaa", "#dcbc86", "#b89464", "#806440"),
  caverns: R("#9a92b0", "#7c7494", "#5e5874", "#3e3a50"),
};
const PLANK = R("#c89a62", "#a07446", "#7a5434", "#4c3220");

export function paintCloseRoads(
  features: AtlasFeatures,
  cx: number,
  cy: number,
  dens: readonly SpurDen[] = [],
): PixBuf {
  const A = ART_PX[2];
  const ox = cx * CHUNK;
  const oy = cy * CHUNK;
  const buf = new PixBuf(CHUNK, CHUNK, ox, oy);
  const P = 2;
  const W = CHUNK + P * 2;
  const t = CHUNK / A;
  const spurs = lairSpurs(features, dens, {
    x0: cx * t,
    y0: cy * t,
    x1: (cx + 1) * t,
    y1: (cy + 1) * t,
  });
  const rf = roadField(
    features,
    A,
    ox - P,
    oy - P,
    W,
    W,
    spurs.filter((s) => !isTrail(s)),
    SPUR_HALF,
    spurs.filter(isTrail),
    TRAIL_HALF,
  );
  let any = false;
  for (let i = 0; i < rf.d.length; i++)
    if (rf.d[i]! < 2) {
      any = true;
      break;
    }
  if (!any) {
    paintFerries(features, buf, ox, oy);
    return buf;
  }
  const rv = riverField(features, A, ox - P, oy - P, W, W);
  const biome = WORLD_BIOMES[sample((ox + CHUNK / 2) / A, (oy + CHUNK / 2) / A, 1).bi] as BiomeId;
  const ramp = ROAD[biome];
  const idx = (x: number, y: number): number => (y - oy + P) * W + (x - ox + P);
  for (let y = oy; y < oy + CHUNK; y++)
    for (let x = ox; x < ox + CHUNK; x++) {
      const i = idx(x, y);
      const d = rf.d[i]!;
      if (d >= 1.5) continue;
      const half = rf.track[i] ? 4 : 6;
      const inner = -d; // depth inside the road
      const riverD = rv.d[i]!;
      if (riverD < 2.5) {
        // Bridge: planks across the road direction, rails along its edges.
        const ang = rf.aux[i]!;
        const along = (x + 0.5) * Math.cos(ang) + (y + 0.5) * Math.sin(ang);
        let col: RGB;
        if (d >= 0) col = PLANK[3];
        else if (inner < 1.6) col = Math.floor(along) % 5 === 0 ? PLANK[3] : PLANK[2];
        else {
          const k = Math.floor(along) % 3;
          col = k === 0 ? PLANK[3] : inner > half * 0.5 && k === 1 ? PLANK[0] : PLANK[1];
        }
        buf.set(x, y, col);
        continue;
      }
      if (rf.track[i] === 2) {
        // Den trail (ADR-0066): a light worn line, a soft mid-tone edge, no
        // ruts, the odd darker scuff.
        let col: RGB;
        if (d >= 0.5) col = ramp[2];
        else if (inner < 0.8) col = ramp[1];
        else col = hash2(x >> 1, y >> 1, 5) < 0.1 ? ramp[1] : ramp[0];
        buf.set(x, y, col);
        continue;
      }
      // Path body.
      let col: RGB;
      if (d >= 0.5) col = ramp[3];
      else if (inner < 1.2) col = ramp[2];
      else if (inner < 2.2) col = hash2(x, y, 3) < 0.5 ? ramp[1] : ramp[2];
      else col = ramp[1];
      // Wheel ruts on highways, worn centre on tracks.
      if (!rf.track[i] && inner > 1.8 && Math.abs(inner - half * 0.55) < 0.5) col = ramp[2];
      if (rf.track[i] && inner > half - 0.8) col = ramp[0];
      // Light pebbles and tiny stones.
      if (inner > 1.6 && hash2(x >> 1, y >> 1, 9) < 0.03) {
        col = ramp[0];
        buf.set(x + 1, y + 1, ramp[3]);
      }
      // Lit top-left lip: the road is a shallow worn dip.
      if (inner >= 1.2 && inner < 2 && rf.d[idx(x, y - 2)]! > rf.d[i]! + 1) col = ramp[3];
      buf.set(x, y, col);
    }
  paintFerries(features, buf, ox, oy);
  return buf;
}

function paintFerries(features: AtlasFeatures, buf: PixBuf, ox: number, oy: number): void {
  const A = ART_PX[2];
  for (const r of features.roads) {
    if (r.kind !== "ferry") continue;
    let dist = 0;
    for (let k = 0; k < r.pts.length - 1; k++) {
      const ax = r.pts[k]!.x * A;
      const ay = r.pts[k]!.y * A;
      const bx = r.pts[k + 1]!.x * A;
      const by = r.pts[k + 1]!.y * A;
      const L = Math.hypot(bx - ax, by - ay);
      if (
        Math.max(ax, bx) < ox - 4 ||
        Math.min(ax, bx) > ox + CHUNK + 4 ||
        Math.max(ay, by) < oy - 4 ||
        Math.min(ay, by) > oy + CHUNK + 4
      ) {
        dist += L;
        continue;
      }
      const steps = Math.ceil(L);
      for (let s = 0; s < steps; s++) {
        const px = ax + ((bx - ax) * s) / steps;
        const py = ay + ((by - ay) * s) / steps;
        dist += L / steps;
        if (Math.floor(dist / 6) % 2 === 0 && !sample(px / A, py / A, 1).land) {
          buf.set(px, py, hex("#e8f4ff"), 0.85);
          buf.set(px, py + 1, hex("#e8f4ff"), 0.85);
        }
      }
    }
  }
}
