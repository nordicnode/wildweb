import {
  BIOMES,
  type BiomeId,
  type CreatureSpeciesId,
  releaseBlock,
  releaseConfirmText,
  releaseShells,
  speciesName,
} from "@wildweb/shared";

// Release-to-the-wild control (ADR-0167): a two-step button on a duplicate
// creature's card. Nothing happens until the player presses the second button,
// and the confirm line says exactly what is kept and what is gained. Pure
// DOM-free text helpers live in shared/src/release.ts and are unit-tested.

export interface ReleaseControlOptions {
  creature: {
    id: string;
    speciesId: CreatureSpeciesId;
    status: string;
    isStarter?: boolean;
  };
  /** Display name of the creature (with any variant prefix). */
  name: string;
  /** How many of this species the player owns right now. */
  sameSpeciesCount: number;
  /** The biome the player is on, or null when there is no site. */
  biome: BiomeId | null;
  /** True when the creature shows a variant (pays a little more Shells). */
  variant: boolean;
  /** Called only after the player confirms the release. */
  onConfirm: () => void;
}

function button(label: string, action: string, creatureId: string): HTMLButtonElement {
  const node = document.createElement("button");
  node.type = "button";
  node.textContent = label;
  node.dataset.action = action;
  node.dataset.creature = creatureId;
  return node;
}

/** The release control for one creature card, or null when it cannot be released. */
export function releaseControl(options: ReleaseControlOptions): HTMLElement | null {
  const biome = options.biome;
  if (biome === null) {
    return null;
  }
  if (releaseBlock(options.creature, options.sameSpeciesCount) !== null) {
    return null;
  }
  const box = document.createElement("div");
  box.dataset.release = options.creature.id;
  const open = button("Release to the wild", "release-open", options.creature.id);
  const shells = releaseShells(options.variant);
  open.addEventListener("click", () => {
    const confirm = document.createElement("p");
    confirm.dataset.releaseConfirm = "";
    confirm.textContent = releaseConfirmText({
      name: options.name,
      speciesName: speciesName(options.creature.speciesId),
      biome,
      shells,
    });
    const yes = button(
      `Release ${options.name} to the ${BIOMES[biome].name} (+${shells} Shells)`,
      "release-confirm",
      options.creature.id,
    );
    const cancel = button("Keep it", "release-cancel", options.creature.id);
    yes.addEventListener("click", () => {
      yes.disabled = true;
      cancel.disabled = true;
      options.onConfirm();
    });
    cancel.addEventListener("click", () => {
      box.replaceChildren(open);
    });
    box.replaceChildren(confirm, yes, cancel);
  });
  box.append(open);
  return box;
}
