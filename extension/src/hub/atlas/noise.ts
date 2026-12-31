// Noise for the painted atlas (ADR-0044). The lattice hash, value noise and fbm
// are the world generator's own (shared/src/worldmap.ts), so every field here
// agrees with sampleWorldTile and placeDen. Ridged noise and the small RNG are
// atlas-only.
import { fbm, hash2, hashString, valueNoise } from "@wildweb/shared";

export { fbm, hash2, hashString, valueNoise };

/** Ridged noise in [0, 1]: 1 on ridge lines. */
export function ridged(x: number, y: number, salt: number, octaves = 4): number {
  let sum = 0;
  let amp = 0.5;
  let freq = 1;
  let norm = 0;
  let weight = 1;
  for (let o = 0; o < octaves; o++) {
    let n = 1 - Math.abs(valueNoise(x * freq, y * freq, salt + o * 0x51ed) * 2 - 1);
    n = n * n * weight;
    weight = Math.min(1, n * 1.6);
    sum += amp * n;
    norm += amp;
    amp *= 0.5;
    freq *= 2.1;
  }
  return sum / norm;
}

/** Mulberry32: a tiny seeded RNG for deterministic art choices. */
export function mulberry(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const clamp = (v: number, a = 0, b = 1): number => (v < a ? a : Math.min(v, b));

export function sstep(e0: number, e1: number, x: number): number {
  const t = clamp((x - e0) / (e1 - e0));
  return t * t * (3 - 2 * t);
}
