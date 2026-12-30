export type Rng = {
  nextFloat: () => number;
  nextInt: (minInclusive: number, maxExclusive: number) => number;
};

// Seeded RNG (ADR-0011, seed mixing fixed in ADR-0038). The generator is
// mulberry32; its 32-bit state is seeded through a full-avalanche mixer so
// that seeds differing in one character (or one bit) start in unrelated
// states. FNV-1a, used before, only carries a change in the last character
// upwards through one multiply, so sibling seeds such as `egg:1`/`egg:2`
// started in structurally related states.

/** murmur3's fmix32 finaliser: every input bit flips each output bit with p ~ 1/2. */
function mix32(x: number): number {
  let h = x >>> 0;
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return h >>> 0;
}

/**
 * Hashes a string seed to 32 bits with full avalanche: a multiply-xorshift
 * absorb step per UTF-16 unit (so every character reaches the low bits too),
 * the length, then the fmix32 finaliser.
 */
export function hashSeedString(seed: string): number {
  let h = (0x9e3779b9 ^ seed.length) >>> 0;
  for (let i = 0; i < seed.length; i++) {
    h = Math.imul(h ^ seed.charCodeAt(i), 0x5bd1e995);
    h ^= h >>> 15;
  }
  return mix32(h);
}

/** The generator's initial state for a seed (exported for the statistics tests). */
export function seedState(seed: number | string): number {
  if (typeof seed === "string") {
    return hashSeedString(seed);
  }
  if (!Number.isFinite(seed)) {
    throw new RangeError(`RNG seed must be finite, got ${seed}`);
  }
  // SplitMix-style: add the golden-ratio increment, then avalanche, so
  // sequential integer seeds (1, 2, 3...) do not start next to each other.
  return mix32((Math.trunc(seed) >>> 0) + 0x9e3779b9);
}

function mulberry32(initial: number): Rng {
  let state = initial >>> 0;

  const nextFloat = (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  const nextInt = (minInclusive: number, maxExclusive: number): number => {
    if (!Number.isInteger(minInclusive) || !Number.isInteger(maxExclusive)) {
      throw new RangeError("nextInt bounds must be integers");
    }
    if (maxExclusive <= minInclusive) {
      throw new RangeError("nextInt requires maxExclusive > minInclusive");
    }
    const span = maxExclusive - minInclusive;
    return minInclusive + Math.floor(nextFloat() * span);
  };

  return { nextFloat, nextInt };
}

/** The game RNG: mulberry32 seeded through `seedState`. Same seed, same sequence everywhere. */
export function createRng(seed: number | string): Rng {
  return mulberry32(seedState(seed));
}

// --- legacy ------------------------------------------------------------------

function legacyHash(seed: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < seed.length; i++) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/**
 * The pre-ADR-0038 RNG (FNV-1a string hash, raw integer seeds), kept bit for
 * bit so battle v1 results and stored battles replay exactly (ADR-0031). Its
 * seeds are 128 random bits, so the weak seed hash never mattered there. New
 * code uses `createRng`.
 */
export function createLegacyRng(seed: number | string): Rng {
  if (typeof seed === "string") {
    return mulberry32(legacyHash(seed));
  }
  if (!Number.isFinite(seed)) {
    throw new RangeError(`RNG seed must be finite, got ${seed}`);
  }
  return mulberry32(Math.trunc(seed) >>> 0);
}
