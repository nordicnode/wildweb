import {
  BIOMES,
  type BiomeControlState,
  type BiomeId,
  controllerOf,
  isUnderdog,
  parseBiomeControlState,
  TRIBES,
  type TribeId,
} from "@wildweb/shared";
import type { KeyValueStore } from "./session";

// Weekly biome control in plain words (ADR-0160). The Worker's GET
// /tribes/control answer is public game state; the side panel caches it on the
// device so the toolbar badge can name the controller too.

export const CONTROL_STATE_KEY = "wildweb.biomeControl";

export async function readStoredControl(store: KeyValueStore): Promise<BiomeControlState | null> {
  const raw = await store.get(CONTROL_STATE_KEY);
  if (!raw) {
    return null;
  }
  try {
    return parseBiomeControlState(typeof raw === "string" ? JSON.parse(raw) : raw);
  } catch {
    return null;
  }
}

export async function writeStoredControl(
  store: KeyValueStore,
  state: BiomeControlState,
): Promise<void> {
  await store.set(CONTROL_STATE_KEY, JSON.stringify(state));
}

/** The site card line: who holds this biome, and what it means for the player. */
export function siteControlLine(
  state: BiomeControlState | null,
  biome: BiomeId,
  tribe: TribeId | null,
): string | null {
  if (!state) {
    return null;
  }
  const controller = controllerOf(state, biome);
  const underdog = isUnderdog(state, tribe);
  const lines: string[] = [];
  if (controller !== null) {
    const tribeName = TRIBES[controller].name;
    const biomeName = BIOMES[biome].name;
    lines.push(
      controller === tribe
        ? `Your tribe holds ${biomeName} this week: +10% catch chance here and home advantage in its dens.`
        : `${tribeName} holds ${biomeName} this week: +10% catch chance here for its members.`,
    );
  }
  if (underdog) {
    lines.push("Your tribe is the underdog: +1 max energy while under 25% of held dens.");
  }
  return lines.length > 0 ? lines.join(" ") : null;
}

/** The toolbar badge tooltip: which tribe holds this site's biome this week. */
export function badgeControlTitle(
  state: BiomeControlState | null,
  biome: BiomeId | null,
): string | null {
  if (!state || !biome) {
    return null;
  }
  const controller = controllerOf(state, biome);
  if (controller === null) {
    return null;
  }
  const tribeName = TRIBES[controller].name;
  const biomeName = BIOMES[biome].name;
  return `${biomeName} is held by ${tribeName} this week: +10% catch chance for its members`;
}

/** Short underdog note for the tribe pick and the panel. */
export function underdogNote(
  state: BiomeControlState | null,
  tribe: TribeId | null,
): string | null {
  return isUnderdog(state, tribe)
    ? "Your tribe is the underdog this week: +1 max energy while under 25% of held dens."
    : null;
}
