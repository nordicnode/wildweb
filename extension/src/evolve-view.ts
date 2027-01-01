// The plain text an evolution row shows (ADR-0176): pure helpers, no DOM and
// no styling, so the UI side can print them as-is. The world part of each
// condition comes from the World Pulse on the device (weather and phase of the
// biome the player stands in) and is re-derived by the Worker on POST /evolve.
import {
  evolutionName,
  evolutionPreview,
  isEvolved,
  levelForXp,
  TECHNIQUES,
} from "@wildweb/shared";
import type { Creature } from "./api";

export interface EvolutionField {
  biome: string;
  weather: string;
  phase: string;
}

export interface EvolveLine {
  /** The branch key to post: `weather:storm`, `phase:night`, `biome:reef`, `item:mire-totem`. */
  key: string;
  /** The evolved form's name. */
  name: string;
  /** The one-line description: condition, signature move, and what is still missing. */
  text: string;
  /** True when the creature can evolve down this path right now. */
  available: boolean;
}

function techniqueName(id: string): string {
  return TECHNIQUES.find((tech) => tech.id === id)?.name ?? id;
}

/** The name a creature shows once evolved (its base species name while stage 0). */
export function evolvedDisplayName(
  creature: Pick<Creature, "speciesId" | "stage" | "evolution">,
): string {
  return evolutionName(creature.speciesId, creature.evolution ?? null, creature.stage ?? 0);
}

/** True when the creature has already evolved. */
export function creatureEvolved(creature: Pick<Creature, "stage">): boolean {
  return isEvolved(creature.stage);
}

/** The one-line outcome after evolving, in plain words. */
export function evolutionNotice(
  outcome: "evolved" | "already_evolved",
  fromName: string,
  branchName: string,
): string {
  return outcome === "evolved"
    ? `${fromName} evolved into ${branchName}! Its base form stays on record.`
    : `${fromName} already evolved into ${branchName}.`;
}

/** The branch rows for one creature: four paths, each with its status right now. */
export function evolveLines(
  creature: Pick<Creature, "speciesId" | "xp" | "bond" | "heldItem">,
  field: EvolutionField,
): EvolveLine[] {
  const previews = evolutionPreview(creature.speciesId, {
    level: levelForXp(creature.xp ?? 0),
    bond: creature.bond ?? 0,
    heldItem: creature.heldItem ?? null,
    biome: field.biome,
    weather: field.weather,
    phase: field.phase,
  });
  return previews.map((preview) => ({
    key: preview.branch.key,
    name: preview.branch.name,
    text: `${preview.branch.name} — ${preview.branch.condition}; signature move ${techniqueName(preview.branch.signature)}. ${preview.reason}`,
    available: preview.available,
  }));
}

/** The heading a card shows above the branch list, or the done line once evolved. */
export function evolveHeading(
  creature: Pick<Creature, "stage" | "speciesId" | "evolution">,
): string {
  return creatureEvolved(creature)
    ? `Evolved: ${evolvedDisplayName(creature)}. Its base form is kept on record.`
    : "Evolution paths:";
}
