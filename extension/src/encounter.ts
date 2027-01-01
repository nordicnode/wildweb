import {
  BLIGHT,
  CATCH_CHANCE,
  type CreatureGenome,
  type CreatureSpeciesId,
  creatureName,
  ENCOUNTER,
  isCreatureSpeciesId,
  isHybrid,
  type RarityTier,
  rollWorldSpawn,
  type SiteInfo,
  speciesName,
  taperKeepsSpawn,
  type WildSpawn,
  type WorldPulse,
} from "@wildweb/shared";
import type { CatchResult, DexResponse } from "./api";
import type { CreatureLook } from "./creature-art";
import { creatureTypeChips, speciesTypeChips, type TypeChipView } from "./type-chips";
import { currentPulse } from "./world";

// Wild encounters in the side panel (ADR-0030). The spawn for the current tab is
// computed here, on the device, from the player's id, the site's on-device site
// key (ADR-0043), the UTC hour and that hour's World Pulse (ADR-0034). Nothing is
// sent until the player presses Catch, and then only the site and the slot. This
// module is DOM-free so the panel's logic is testable.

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
  firstWild = false,
): WildSpawn | null {
  const live = currentPulse(pulse, nowMs);
  if (!playerId || !site || !denKey || !live) {
    return null;
  }
  return rollWorldSpawn({
    playerId,
    denKey,
    biome: site.biome,
    pulse: live,
    ...(firstWild ? { firstWild: true } : {}),
  });
}

/** What the encounter card shows for the current tab (ADR-0043 real visits and soft cap). */
export type EncounterState =
  | { kind: "none" }
  | { kind: "settling" }
  | { kind: "pulse" }
  | { kind: "empty" }
  | { kind: "quiet" }
  | { kind: "spawn"; spawn: WildSpawn };

/**
 * The encounter for this tab. A spawn only shows once the site has had a real
 * visit today (`creditedToday`, from visits.ts); past the day's full-odds new wild
 * sites a spawn is shown with the taper's odds (`factor`), never zero. The taper
 * only hides spawns, so every spawn shown is one the server will accept.
 */
export function encounterState(options: {
  playerId: string | null | undefined;
  site: SiteInfo | null;
  siteKey: string | null;
  nowMs: number;
  pulse: WorldPulse | null;
  visit: { creditedToday: boolean; factor: number } | null;
  /** `/me` `firstWildReady`: the guaranteed first wild creature (onboarding O3, ADR-0127). */
  firstWild?: boolean;
}): EncounterState {
  const { playerId, site, siteKey, nowMs, pulse, visit } = options;
  if (!site || !siteKey) {
    return { kind: "none" };
  }
  if (!visit?.creditedToday) {
    return { kind: "settling" };
  }
  if (!currentPulse(pulse, nowMs)) {
    return { kind: "pulse" };
  }
  const spawn = currentSpawn(playerId, site, siteKey, nowMs, pulse, options.firstWild === true);
  if (!spawn) {
    return { kind: "empty" };
  }
  // The guaranteed first wild creature is never hidden by the day's soft cap.
  if (
    spawn.firstWild !== true &&
    !taperKeepsSpawn(playerId ?? "", siteKey, spawn.slot, visit.factor)
  ) {
    return { kind: "quiet" };
  }
  return { kind: "spawn", spawn };
}

/** Key for remembering, per panel session, that a spawn was already tried. */
export function attemptKey(denKey: string, slot: number): string {
  return `${denKey}#${slot}`;
}

export type AttemptOutcome = "caught" | "escaped" | "tried";

export interface EncounterView {
  speciesId: CreatureSpeciesId;
  slot: number;
  title: string;
  /** "Echo Bat", plus "hybrid" / "shiny" / "mutant" tags (ADR-0038). */
  speciesLine: string;
  rarity: RarityTier;
  rarityLabel: string;
  /** What to draw: the spawn's composed genome (ADR-0038). */
  look: CreatureLook;
  /** Its body base's types (ADR-0035). */
  types: TypeChipView[];
  /** Hint at the odds without a number: rarer is harder. */
  oddsHint: string;
  catchLabel: string;
  canCatch: boolean;
  /** Shown instead of (or beside) the Catch button. */
  note: string | null;
  outcome: AttemptOutcome | null;
  /** The Blighted variant (ADR-0037): purple-tinted, harder to catch. */
  blighted: boolean;
  /** "scarce" or "abundant" when the species is off the base here this hour (ADR-0109). */
  abundance: "scarce" | "abundant" | null;
}

function oddsHint(rarity: RarityTier, blighted: boolean): string {
  const chance = CATCH_CHANCE[rarity] * (blighted ? BLIGHT.catchChanceFactor : 1);
  if (chance >= 0.7) {
    return "Easy to catch";
  }
  if (chance >= 0.45) {
    return "Tricky to catch";
  }
  return "Hard to catch";
}

/** Name of a wild creature: its genome's name, else its species name. */
export function spawnName(spawn: {
  speciesId: CreatureSpeciesId;
  genome?: CreatureGenome;
}): string {
  return spawn.genome ? creatureName(spawn.genome) : speciesName(spawn.speciesId);
}

/** The species and any notable genes, e.g. "Echo Bat · shiny hybrid". */
export function speciesLine(spawn: {
  speciesId: CreatureSpeciesId;
  genome?: CreatureGenome;
  abundance?: "scarce" | "abundant";
}): string {
  const tags: string[] = [];
  // A thinned or plentiful species in this biome this hour (ADR-0109).
  if (spawn.abundance) tags.push(spawn.abundance);
  if (spawn.genome?.shiny) tags.push("shiny");
  if (spawn.genome && isHybrid(spawn.genome)) tags.push("hybrid");
  if (spawn.genome && spawn.genome.mutations.length > 0) tags.push("mutant");
  const species = speciesName(spawn.speciesId);
  return tags.length > 0 ? `${species} · ${tags.join(" ")}` : species;
}

export function encounterView(options: {
  spawn: {
    speciesId: CreatureSpeciesId;
    rarity: RarityTier;
    slot: number;
    genome?: CreatureGenome;
    blighted?: boolean;
    abundance?: "scarce" | "abundant";
  };
  energy: number;
  outcome: AttemptOutcome | null;
  busy: boolean;
}): EncounterView {
  const { spawn, energy, outcome } = options;
  const name = spawnName(spawn);
  let note: string | null = null;
  if (outcome === "caught") {
    note = `${name} joined your team!`;
  } else if (outcome === "escaped") {
    note = `The ${name} got away. Another may appear next hour.`;
  } else if (outcome === "tried") {
    note = "You already tried for this one. New wildlife turns up each hour.";
  } else if (energy < ENCOUNTER.catchCost) {
    note = "Not enough energy to catch. It refills 1 every 20 minutes.";
  }
  const blighted = spawn.blighted === true;
  return {
    speciesId: spawn.speciesId,
    slot: spawn.slot,
    title: blighted ? `A Blighted ${name} appeared!` : `A wild ${name} appeared!`,
    speciesLine: speciesLine(spawn),
    rarity: spawn.rarity,
    rarityLabel: RARITY_LABEL[spawn.rarity],
    look: spawn.genome
      ? { speciesId: spawn.speciesId, genome: spawn.genome }
      : { speciesId: spawn.speciesId },
    types: creatureTypeChips(
      spawn.genome ? { speciesId: spawn.speciesId, genome: spawn.genome } : spawn,
    ),
    oddsHint:
      (blighted ? `${oddsHint(spawn.rarity, true)} (Blighted)` : oddsHint(spawn.rarity, false)) +
      (spawn.abundance === "scarce" ? ", half catch XP" : ""),
    abundance: spawn.abundance ?? null,
    catchLabel: `Catch (${ENCOUNTER.catchCost} energy)`,
    canCatch: outcome === null && energy >= ENCOUNTER.catchCost && !options.busy,
    note,
    outcome,
    blighted,
  };
}

/** Message after a catch request. */
export function catchMessage(
  result: Pick<CatchResult, "outcome" | "speciesId" | "rarity" | "genome">,
): string {
  const name = spawnName(result.genome ? { ...result, genome: result.genome } : result);
  return result.outcome === "caught"
    ? `Caught! ${RARITY_LABEL[result.rarity]} ${name} added to your team.`
    : `The ${name} broke free and fled.`;
}

/** The one-time celebration after the guaranteed first wild catch. */
export function firstCatchLine(name: string): string {
  return `Your first wild creature! ${name} joined your team.`;
}

/** Plain words for an event package drop from a catch (ADR-0191). */
export function eventDropMessage(drop: { name: string; balance: number }): string {
  return `A ${drop.name} dropped! You now have ${drop.balance} ${drop.name}${drop.balance === 1 ? "" : "s"}.`;
}

/** Messages for catch errors the panel explains in its own words. */
export function catchErrorMessage(code: string): string | null {
  switch (code) {
    case "no_spawn":
      return "The creature has wandered off. New wildlife turns up each hour.";
    case "already_attempted":
      return "You already tried for this one.";
    case "catch_cap":
      return `You've used today's ${ENCOUNTER.dailyAttemptCap} catch attempts. More tomorrow.`;
    case "roster_full":
      return `Your roster is full (${ENCOUNTER.rosterCap} creatures).`;
    default:
      return null;
  }
}

export type DexState = "caught" | "seen" | "unseen";

export interface DexRow {
  speciesId: CreatureSpeciesId;
  /** Unseen species keep their name hidden. */
  label: string;
  state: DexState;
  /** Drawn by `creatureArt`: founder sprite or the base's founder genome. */
  look: CreatureLook;
  /** Render the sprite as a black silhouette (CSS brightness(0)). */
  silhouette: boolean;
  /** Type chips; empty for unseen species, whose type stays hidden like their name. */
  types: TypeChipView[];
}

export function dexRows(dex: DexResponse | null): DexRow[] {
  const entries = dex?.species ?? [];
  return entries
    .filter((entry) => isCreatureSpeciesId(entry.speciesId))
    .map((entry) => {
      const state: DexState = entry.caught ? "caught" : entry.seen ? "seen" : "unseen";
      return {
        speciesId: entry.speciesId,
        label: state === "unseen" ? "???" : speciesName(entry.speciesId),
        state,
        look: { speciesId: entry.speciesId },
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
