// Close-view fog of war (ADR-0049): billowing cloud banks drawn like the rest
// of the Close art, hard-edged and outlined, four tones lit from the top left,
// each bank a mass of round puffs with lit crowns, shaded bellies and a soft
// shadow cast on the ground below. No dither and no checkerboard edges.
import { WORLD_HEIGHT, WORLD_WIDTH } from "@wildweb/shared";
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
  hex("#8a9cc8"),
  hex("#c4d0ee"),
];
const S_BANK = hashString("close:fog:bank");

const sstep = (a: number, b: number, x: number): number => {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

export function paintCloseFog(field: CloseFogField, cx: number, cy: number): PixBuf {
  const A = ART_PX[2];
  const ox = cx * CHUNK;
  const oy = cy * CHUNK;
  const buf = new PixBuf(CHUNK, CHUNK, ox, oy);
  const explored = (x: number, y: number): number => {
    const gx = x / field.cellTiles - 0.5;
    const gy = y / field.cellTiles - 0.5;
    const c0 = Math.floor(gx);
    const r0 = Math.floor(gy);
    const fx = gx - c0;
    const fy = gy - r0;
    const at = (c: number, r: number): number =>
      c < 0 || r < 0 || c >= field.cols || r >= field.rows
        ? 0
        : (field.explored[r * field.cols + c] as number);
    return (
      at(c0, r0) * (1 - fx) * (1 - fy) +
      at(c0 + 1, r0) * fx * (1 - fy) +
      at(c0, r0 + 1) * (1 - fx) * fy +
      at(c0 + 1, r0 + 1) * fx * fy
    );
  };
  // How deep in the fog a point is (tiles): above 0.5 it is under cloud.
  const bank = (wx: number, wy: number): number => {
    const edge = Math.min(wx, wy, WORLD_WIDTH - wx, WORLD_HEIGHT - wy);
    const fogv = Math.max(1 - sstep(2, 26, edge), 1 - sstep(0.1, 0.75, explored(wx, wy)));
    return fogv + (fbm(wx / 2.6, wy / 1.9, S_BANK, 3) - 0.5) * 0.45;
  };
  // Puffs: round lobes on a jittered grid; a lobe exists where its centre is
  // under the bank. Lower lobes stand in front of higher ones, like clusters
  // in a tree crown, so the bank reads as heaped cumulus.
  const G = 1.0; // grid step in tiles
  const R0 = 0.82;
  type Puff = { x: number; y: number; r: number };
  const cells = new Map<number, Puff | null>();
  const puffAt = (i: number, j: number): Puff | null => {
    const key = i * 100003 + j;
    let p = cells.get(key);
    if (p === undefined) {
      const x = (i + 0.15 + hash2(i, j, 301) * 0.7) * G;
      const y = (j + 0.15 + hash2(i, j, 302) * 0.7) * G;
      const deep = bank(x, y);
      const r = R0 * (0.75 + hash2(i, j, 303) * 0.65) * (deep > 0.8 ? 1.2 : 1);
      p = deep >= 0.5 ? { x, y, r } : null;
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
      if (bank(wx0 + (i / 6) * span, wy0 + (j / 6) * span) > 0.3) near = true;
  if (!near) return buf;
  const front = (wx: number, wy: number): { p: Puff; u: number; v: number; d: number } | null => {
    const gi = Math.floor(wx / G);
    const gj = Math.floor(wy / G);
    let best: { p: Puff; u: number; v: number; d: number } | null = null;
    for (let j = gj - 2; j <= gj + 2; j++)
      for (let i = gi - 2; i <= gi + 2; i++) {
        const p = puffAt(i, j);
        if (!p) continue;
        const u = (wx - p.x) / p.r;
        const v = ((wy - p.y) * 1.2) / p.r;
        const d = u * u + v * v;
        if (d > 1) continue;
        if (!best || p.y > best.p.y) best = { p, u, v, d };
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
        if (y >= 3 && at(x - 1, y - 3) && !at(x - 1, y - 1)) buf.set(ax, ay, CLOUD[0]!, 0.3);
        continue;
      }
      // Outline: the bank's outer edge.
      const out = !at(x - 1, y) || !at(x + 1, y) || !at(x, y - 1) || !at(x, y + 1);
      if (out) {
        buf.set(ax, ay, CLOUD[0]!);
        continue;
      }
      // Contour where this puff overlaps one behind it (its rim in front).
      const rimPx = 1.6 / (h.p.r * A);
      const behind = (o: ReturnType<typeof at>) => o !== null && o.p !== h.p && o.p.y < h.p.y - 0.3;
      if (
        Math.sqrt(h.d) > 1 - rimPx &&
        (behind(at(x, y - 1)) || behind(at(x - 1, y)) || behind(at(x + 1, y)))
      ) {
        buf.set(ax, ay, CLOUD[1]!);
        continue;
      }
      // Pixel-art cumulus: a flat lit body, a bright crown hugging each
      // puff's top rim, and the bank's belly cooling toward its lower edge.
      const own = (o: ReturnType<typeof at>) => o !== null && o.p === h.p;
      let t = 3;
      if (!own(at(x, y - 2)) || !own(at(x - 2, y - 1))) t = 4;
      else if (!own(at(x, y - 5)) && h.u < 0.3) t = 4;
      // Each puff's lower right turns from the light (volume, not a flat disc).
      if (t === 3 && h.u * 0.5 + h.v * 0.75 > 0.5) t = 2;
      let gap = 0;
      while (gap < 7 && at(x, y + gap + 1)) gap++;
      if (gap < 3) t = 1;
      else if (gap < 7) t = Math.min(t, 2);
      buf.set(ax, ay, CLOUD[t]!);
    }
  return buf;
}
