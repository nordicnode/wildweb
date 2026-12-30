export type Rng = {
  nextFloat: () => number;
  nextInt: (minInclusive: number, maxExclusive: number) => number;
};

function hashSeed(seed: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < seed.length; i++) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

function toUint32(seed: number | string): number {
  if (typeof seed === "string") {
    return hashSeed(seed);
  }
  if (!Number.isFinite(seed)) {
    throw new RangeError(`RNG seed must be finite, got ${seed}`);
  }
  return Math.trunc(seed) >>> 0;
}

export function createRng(seed: number | string): Rng {
  let state = toUint32(seed);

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
