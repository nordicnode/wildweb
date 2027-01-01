// One plain site-card line while a herd is passing through this biome
// (ADR-0185). The words come from the shared herdLine helper; this only
// wraps them in the site card's note style, or renders nothing.
import { type BiomeId, herdLine, type PulseMigration } from "@wildweb/shared";

export function renderHerdLine(
  migrations: readonly PulseMigration[] | undefined | null,
  biome: BiomeId,
  now: number,
): HTMLElement | null {
  const text = herdLine(migrations, biome, now);
  if (!text) {
    return null;
  }
  const line = document.createElement("p");
  line.className = "tend-note";
  line.textContent = text;
  line.dataset.herd = biome;
  return line;
}
