// Close-view fog of war (ADR-0049, reworked by ADR-0074): a soft layered
// mist instead of screen-sized cloud balls. Unexplored terrain stays faintly
// visible under the dithered veil (fog-veil.ts: ~55-70% cover on land, a slight
// biome tint, a thin flat wash on water); small outlined cumulus banks, at most
// about a third of a tile in radius, see-through, gather only along the fog's edge. Four hard tones,
// lit from the top left, as the rest of the Close art. Nothing moves.

import { paintVeil, veilDepth } from "../fog-veil";
import { ART_PX, CHUNK } from "../lod";
import { fbm, hash2, hashString } from "../noise";
import { hex, PixBuf, type RGB } from "../pix";

/** Explored share per cell, row-major (the same field the far views use). */
export interface CloseFogField {
  cols: number;
  rows: number;
  cellTiles: number;
  explored: Float32Array | number[];
}

// Outline, shadow, mid, lit, crown: a dusk blue to match the far views' fog.
const CLOUD: readonly RGB[] = [
  hex("#1e2848"),
  hex("#3a4a78"),
  hex("#5a6c9e"),
  hex("#7c8ec0"),
  hex("#aebce4"),
];
/** Base puff radii (tiles) of the two edge-bank layers; the largest drawn lobe is 1.35x. */
const S_CLUMP = hashString("close:fog:clump");
export const CLOSE_PUFF_R = [0.16, 0.24] as const;
/** Edge banks are drawn see-through so the mist and ground read under them. */
const PUFF_ALPHA = 0.58;

export function paintCloseFog(field: CloseFogField, cx: number, cy: number): PixBuf {
  const A = ART_PX[2];
  const ox = cx * CHUNK;
  const oy = cy * CHUNK;
  const buf = new PixBuf(CHUNK, CHUNK, ox, oy);
  // How deep in the fog a point is: above 0.5 it is under the veil.
  const bank = (wx: number, wy: number): number => veilDepth(field, wx, wy, 0.45);
  // Edge banks: round lobes on a jittered grid, kept only in a band along the
  // fog's edge, so the interior is mist and the border reads as cloud banks
  // rolling in. Lower lobes stand in front of higher ones (heaped cumulus).
  type Puff = { x: number; y: number; r: number };
  const LAYERS = [
    { g: 0.34, r: CLOSE_PUFF_R[0], seed: 301, keep: (d: number) => d >= 0.54 && d < 0.78 },
    { g: 0.52, r: CLOSE_PUFF_R[1], seed: 401, keep: (d: number) => d >= 0.6 && d < 0.86 },
  ] as const;
  const cells = new Map<number, Puff | null>();
  const puffAt = (l: 0 | 1, i: number, j: number): Puff | null => {
    const key = (i * 100003 + j) * 2 + l;
    let p = cells.get(key);
    if (p === undefined) {
      const L = LAYERS[l];
      const x = (i + 0.15 + hash2(i, j, L.seed) * 0.7) * L.g;
      const y = (j + 0.15 + hash2(i, j, L.seed + 1) * 0.7) * L.g;
      const deep = bank(x, y);
      const r = L.r * (0.65 + hash2(i, j, L.seed + 2) * 0.7);
      // Banks come in clumps with gaps of mist between them, not one chain.
      p = L.keep(deep) && fbm(x / 1.7, y / 1.7, S_CLUMP, 2) > 0.53 ? { x, y, r } : null;
      cells.set(key, p);
    }
    return p;
  };
  // Quick reject: no fog anywhere near this chunk.
  const wx0 = ox / A;
  const wy0 = oy / A;
  const span = CHUNK / A;
  let near = false;
  for (let j = -1; j <= 7 && !near; j++)
    for (let i = -1; i <= 7 && !near; i++)
      if (bank(wx0 + (i / 6) * span, wy0 + (j / 6) * span) > 0.36) near = true;
  if (!near) return buf;
  // The veil first, over every fogged pixel; edge banks are drawn over it.
  paintVeil(buf, field, A, 0.45, 2, 4, 0);
  const front = (wx: number, wy: number): { p: Puff; u: number; v: number; d: number } | null => {
    let best: { p: Puff; u: number; v: number; d: number } | null = null;
    for (const l of [0, 1] as const) {
      const g = LAYERS[l].g;
      const gi = Math.floor(wx / g);
      const gj = Math.floor(wy / g);
      for (let j = gj - 2; j <= gj + 2; j++)
        for (let i = gi - 2; i <= gi + 2; i++) {
          const p = puffAt(l, i, j);
          if (!p) continue;
          const u = (wx - p.x) / p.r;
          const v = ((wy - p.y) * 1.8) / p.r;
          const d = u * u + v * v;
          if (d > 1) continue;
          if (!best || p.y > best.p.y) best = { p, u, v, d };
        }
    }
    return best;
  };
  // Neighbours up to 8 px away are read (crowns, bellies), so pad by 8.
  const PAD = 8;
  const W = CHUNK + PAD * 2;
  const hit: ({ p: Puff; u: number; v: number; d: number } | null)[] = new Array(W * W);
  for (let y = 0; y < W; y++)
    for (let x = 0; x < W; x++)
      hit[y * W + x] = front((ox + x - PAD + 0.5) / A, (oy + y - PAD + 0.5) / A);
  const at = (x: number, y: number) =>
    x < -PAD || y < -PAD || x >= CHUNK + PAD || y >= CHUNK + PAD
      ? null
      : (hit[(y + PAD) * W + (x + PAD)] ?? null);
  for (let y = 0; y < CHUNK; y++)
    for (let x = 0; x < CHUNK; x++) {
      const h = at(x, y);
      const ax = ox + x;
      const ay = oy + y;
      if (!h) {
        // A soft shadow cast on the land just below the cloud's belly.
        if (y >= 3 && at(x - 1, y - 3) && !at(x - 1, y - 1)) buf.set(ax, ay, CLOUD[0]!, 0.18);
        continue;
      }
      // Outline: the bank's outer edge, broken in a checker so the bank
      // dissolves into the mist instead of reading as a solid oval.
      const out = !at(x - 1, y) || !at(x + 1, y) || !at(x, y - 1) || !at(x, y + 1);
      if (out && ((ax + ay) & 1) === 0) {
        buf.set(ax, ay, CLOUD[2]!, PUFF_ALPHA * 0.75);
        continue;
      }
      // Contour where this puff overlaps one behind it (its rim in front).
      const rimPx = 1.6 / (h.p.r * A);
      const behind = (o: ReturnType<typeof at>) => o !== null && o.p !== h.p && o.p.y < h.p.y - 0.3;
      if (
        Math.sqrt(h.d) > 1 - rimPx &&
        (behind(at(x, y - 1)) || behind(at(x - 1, y)) || behind(at(x + 1, y)))
      ) {
        buf.set(ax, ay, CLOUD[2]!, PUFF_ALPHA);
        continue;
      }
      // Pixel-art cumulus: a flat lit body, a bright crown hugging each
      // puff's top rim, and the bank's belly cooling toward its lower edge.
      const own = (o: ReturnType<typeof at>) => o !== null && o.p === h.p;
      let t = 3;
      // Only some puffs catch the light on their crown, so the bank is not
      // a row of identical lit ovals.
      const crowned = hash2(Math.round(h.p.x * 8), Math.round(h.p.y * 8), 907) > 0.45;
      if (crowned && (!own(at(x, y - 1)) || !own(at(x - 1, y - 1)))) t = 4;
      // Each puff's lower right turns from the light (volume, not a flat disc).
      if (t === 3 && h.u * 0.5 + h.v * 0.75 > 0.5) t = 2;
      let gap = 0;
      while (gap < 4 && at(x, y + gap + 1)) gap++;
      if (gap < 2) t = Math.min(t, 2);
      else if (gap < 4) t = Math.min(t, 3);
      buf.set(ax, ay, CLOUD[t]!, PUFF_ALPHA);
    }
  return buf;
}
