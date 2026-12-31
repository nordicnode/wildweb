import { parseWildDenKey } from "./den-key";
import type { BiomeId } from "./types";
import { biomeOfDenKey, type MapPoint, mapPositionFor, WORLD_SEED } from "./worldmap";

// Placement for den keys whose biome is not inside the key itself (ADR-0135):
// stable wild den keys are `wilds:<hash>` and carry their biome on the den row,
// so callers pass the biome they know from the cache, snapshot or classification.
// Legacy wild keys and curated domains still resolve their biome on their own.

export function biomeForDenKey(denKey: string, biome?: BiomeId | null): BiomeId | null {
  if (biome) {
    return biome;
  }
  return biomeOfDenKey(denKey) ?? parseWildDenKey(denKey)?.biome ?? null;
}

export function denPosition(
  denKey: string,
  biome?: BiomeId | null,
  seed: string = WORLD_SEED,
): MapPoint | null {
  const resolved = biomeForDenKey(denKey, biome);
  return resolved ? mapPositionFor(denKey, resolved, seed) : null;
}
