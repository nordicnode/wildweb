import {
  CATCH_CHANCE,
  ENCOUNTER,
  type RarityTier,
  rollWorldSpawn,
  type SiteInfo,
  SPECIES,
  type SpeciesId,
  type WorldPulse,
} from "@wildweb/shared";
import type { CatchResult, DexResponse } from "./api";
import { CREATURE_ART } from "./art";
import { speciesTypeChips, type TypeChipView } from "./type-chips";
import { currentPulse } from "./world";

// Wild encounters in the side panel (ADR-0030). The spawn for the current tab is
// computed here, on the device, from the player's id, the site's den key, the
// UTC hour and that hour's World Pulse (ADR-0034). Nothing is sent until the player presses Catch, and then only the den
// key and the slot. This module is DOM-free so the panel's logic is testable.

export const RARITY_LABEL: Readonly<Record<RarityTier, string>> = {
  common: "Common",
  uncommon: "Uncommon",
  rare: "Rare",
};

/**
 * The spawn on this site for this player right now, or null. Needs the current
 * hour's World Pulse: without it (offline, or the hour just turned) nothing shows.
 */
export function currentSpawn(
  playerId: string | null | undefined,
  site: SiteInfo | null,
  denKey: string | null,
  nowMs: number,
  pulse: WorldPulse | null,
) {
  const live = currentPulse(pulse, nowMs);
  if (!playerId || !site || !denKey || !live) {
    return null;
  }
  return rollWorldSpawn({ playerId, denKey, biome: site.biome, pulse: live });
}

/** Key for remembering, per panel session, that a spawn was already tried. */
export function attemptKey(denKey: string, slot: number): string {
  return `${denKey}#${slot}`;
}

export type AttemptOutcome = "caught" | "escaped" | "tried";

export interface EncounterView {
  speciesId: SpeciesId;
  slot: number;
  title: string;
  rarity: RarityTier;
  rarityLabel: string;
  art: string;
  /** Hint at the odds without a number: rarer is harder. */
  oddsHint: string;
  catchLabel: string;
  canCatch: boolean;
  /** Shown instead of (or beside) the Catch button. */
  note: string | null;
  outcome: AttemptOutcome | null;
}

function oddsHint(rarity: RarityTier): string {
  const chance = CATCH_CHANCE[rarity];
  if (chance >= 0.7) {
    return "Easy to catch";
  }
  if (chance >= 0.45) {
    return "Tricky to catch";
  }
  return "Hard to catch";
}

export function encounterView(options: {
  spawn: { speciesId: SpeciesId; rarity: RarityTier; slot: number };
  energy: number;
  outcome: AttemptOutcome | null;
  busy: boolean;
}): EncounterView {
  const { spawn, energy, outcome } = options;
  const name = SPECIES[spawn.speciesId].name;
  let note: string | null = null;
  if (outcome === "caught") {
    note = `${name} joined your roster!`;
  } else if (outcome === "escaped") {
    note = `The ${name} got away. Another may appear next hour.`;
  } else if (outcome === "tried") {
    note = "You already tried for this one. Spawns change every hour.";
  } else if (energy < ENCOUNTER.catchCost) {
    note = "Not enough energy to catch. It refills 1 every 20 minutes.";
  }
  return {
    speciesId: spawn.speciesId,
    slot: spawn.slot,
    title: `A wild ${name} appeared!`,
    rarity: spawn.rarity,
    rarityLabel: RARITY_LABEL[spawn.rarity],
    art: CREATURE_ART[spawn.speciesId],
    oddsHint: oddsHint(spawn.rarity),
    catchLabel: `Catch (${ENCOUNTER.catchCost} energy)`,
    canCatch: outcome === null && energy >= ENCOUNTER.catchCost && !options.busy,
    note,
    outcome,
  };
}

/** Message after a catch request. */
export function catchMessage(
  result: Pick<CatchResult, "outcome" | "speciesId" | "rarity">,
): string {
  const name = SPECIES[result.speciesId].name;
  return result.outcome === "caught"
    ? `Caught! ${RARITY_LABEL[result.rarity]} ${name} added to your roster.`
    : `The ${name} broke free and fled.`;
}

/** Messages for catch errors the panel explains in its own words. */
export function catchErrorMessage(code: string): string | null {
  switch (code) {
    case "no_spawn":
      return "The creature has wandered off. Spawns change every hour.";
    case "already_attempted":
      return "You already tried for this one.";
    case "catch_cap":
      return `You've used today's ${ENCOUNTER.dailyAttemptCap} catch attempts. More tomorrow (UTC).`;
    case "roster_full":
      return `Your roster is full (${ENCOUNTER.rosterCap} creatures).`;
    default:
      return null;
  }
}

export type DexState = "caught" | "seen" | "unseen";

export interface DexRow {
  speciesId: SpeciesId;
  /** Unseen species keep their name hidden. */
  label: string;
  state: DexState;
  art: string;
  /** Render the sprite as a black silhouette (CSS brightness(0)). */
  silhouette: boolean;
  /** Type chips; empty for unseen species, whose type stays hidden like their name. */
  types: TypeChipView[];
}

export function dexRows(dex: DexResponse | null): DexRow[] {
  const entries = dex?.species ?? [];
  return entries
    .filter((entry) => Object.hasOwn(SPECIES, entry.speciesId))
    .map((entry) => {
      const state: DexState = entry.caught ? "caught" : entry.seen ? "seen" : "unseen";
      return {
        speciesId: entry.speciesId,
        label: state === "unseen" ? "???" : SPECIES[entry.speciesId].name,
        state,
        art: CREATURE_ART[entry.speciesId],
        silhouette: state === "unseen",
        types: state === "unseen" ? [] : speciesTypeChips(entry.speciesId),
      };
    });
}

export function dexSummary(dex: DexResponse | null): string {
  if (!dex) {
    return "Dex";
  }
  return `Dex · ${dex.caught} caught · ${dex.seen} seen of ${dex.total}`;
}

/** Marks a species seen (and caught) locally after a catch, so the dex updates without a refetch. */
export function applyCatchToDex(dex: DexResponse | null, result: CatchResult): DexResponse | null {
  if (!dex) {
    return dex;
  }
  const species = dex.species.map((entry) => {
    if (entry.speciesId !== result.speciesId) {
      return entry;
    }
    const caught = result.outcome === "caught";
    return {
      ...entry,
      seen: true,
      caught: entry.caught || caught,
      timesSeen: entry.timesSeen + 1,
      timesCaught: entry.timesCaught + (caught ? 1 : 0),
      owned: entry.owned + (caught ? 1 : 0),
    };
  });
  return {
    ...dex,
    species,
    seen: species.filter((entry) => entry.seen).length,
    caught: species.filter((entry) => entry.caught).length,
  };
}
