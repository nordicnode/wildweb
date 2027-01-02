import {
  getItem,
  getTechnique,
  ITEMS,
  isItemId,
  isTechniqueId,
  knownFor,
  levelForXp,
  loadoutFor,
  scrollsToLearn,
  speciesTypes,
  type Technique,
  type TechniqueEffect,
  typeDisplay,
} from "@wildweb/shared";
import type { Creature } from "./api";

// Moves picker helpers (task #125, ADR-0113/0195): tap-to-pick from the moves
// this creature knows. Pure, so they are unit-tested without a DOM. The
// server stays in charge: it re-checks every saved move against what the
// creature knows, so the picker only ever offers known moves and a save can
// never equip one it has not learned. No move id is ever shown to a player.

export const MOVE_PICK_MAX = 4;

type KnownCreature = Pick<Creature, "speciesId" | "xp" | "known" | "genome" | "taught">;

/**
 * The moves this creature knows: the server's own list when it sent one,
 * else the same shared rule the server uses (learnset at its level, the
 * moves its parts unlock, and scrolls it was taught).
 */
export function creatureKnownMoveIds(creature: KnownCreature): string[] {
  if (creature.known !== undefined) {
    const out: string[] = [];
    for (const id of creature.known) {
      if (isTechniqueId(id) && !out.includes(id)) out.push(id);
    }
    return out;
  }
  return knownFor({
    speciesId: creature.speciesId,
    level: levelForXp(creature.xp ?? 0),
    genome: creature.genome ?? null,
    taught: creature.taught ?? [],
  });
}

function words(id: string): string {
  return id
    .split("-")
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

function effectWords(effect: TechniqueEffect): string {
  switch (effect.kind) {
    case "status": {
      const who =
        effect.target === "self"
          ? "itself"
          : effect.target === "allies"
            ? "its team"
            : effect.target === "foes"
              ? "the other team"
              : "the target";
      if (effect.chance !== undefined && effect.chance < 100) {
        return `${effect.chance}% chance to leave ${who} ${effect.status}`;
      }
      return `Leaves ${who} ${effect.status}`;
    }
    case "stage": {
      const who =
        effect.target === "self"
          ? "its own"
          : effect.target === "allies"
            ? "its team's"
            : "the target's";
      return `${effect.delta > 0 ? "Raises" : "Lowers"} ${who} ${words(effect.stat)}`;
    }
    case "terrain":
      return `Turns the ground to ${words(effect.set)} for ${effect.turns} turns`;
    case "weather":
      return `Calls ${words(effect.set)} weather for ${effect.turns} turns`;
    case "buff":
      return `Charges up its next ${effect.type ? `${typeDisplay(effect.type).name} ` : ""}move by ${effect.pct}%`;
    case "drain":
      return `Heals for ${effect.pct}% of the damage done`;
    case "high-crit":
      return "Often lands a heavy hit";
    case "recoil":
      return "Hurts the user a little too";
    case "steal-stage":
      return "Steals the target's raised stats";
    case "veil":
      return `Puts up ${words(effect.name)} for ${effect.turns} turns`;
    case "hazard":
      return `Scatters ${words(effect.name)} on the other side`;
    case "heal":
      return `Heals ${effect.pct}% of its health`;
    case "cleanse":
      return effect.all ? "Clears every bad effect" : "Clears a bad effect";
    case "multi-hit":
      return `Hits ${effect.hits} times`;
    case "conditional-power":
      return `Hits ${effect.pct}% harder at the right moment`;
    case "break":
      return "Breaks through guarding and dodging";
    case "brace":
      return "Braces against the next hit";
    case "cover":
      return "Steps in to cover its team";
    case "taunt":
      return `Draws attacks to itself for ${effect.turns} turns`;
    case "reset-field":
      return "Clears weather, ground and walls";
    case "restore-stamina":
      return `Gets ${effect.pct}% of its stamina back`;
  }
}

/** One plain-words line for a move ("40 power · 20% chance to leave the target poisoned"). */
export function moveEffectLine(id: string): string | null {
  const tech = getTechnique(id);
  if (!tech) return null;
  const parts: string[] = [];
  if (tech.power > 0) parts.push(`${tech.power} power`);
  for (const effect of tech.effects) parts.push(effectWords(effect));
  if (parts.length === 0) parts.push("A steady move with no extra effect");
  return parts.join(" · ");
}

/** Stamina cost as pips: one pip per 4 stamina, at most 6, none when free. */
export function staminaPips(stamina: number): number {
  if (stamina <= 0) return 0;
  return Math.min(6, Math.ceil(stamina / 4));
}

export interface MovePickerOption {
  id: string;
  name: string;
  /** Move type, for the type chip. */
  type: Technique["type"];
  typeName: string;
  stamina: number;
  pips: number;
  effect: string;
  selected: boolean;
}

/** The picker's rows: only this creature's known moves, in known order. */
export function movePickerOptions(
  creature: KnownCreature,
  draft: readonly string[],
): MovePickerOption[] {
  const options: MovePickerOption[] = [];
  for (const id of creatureKnownMoveIds(creature)) {
    const tech = getTechnique(id);
    if (!tech) continue;
    options.push({
      id: tech.id,
      name: tech.name,
      type: tech.type,
      typeName: typeDisplay(tech.type).name,
      stamina: tech.stamina,
      pips: staminaPips(tech.stamina),
      effect: moveEffectLine(tech.id) ?? "",
      selected: draft.includes(tech.id),
    });
  }
  return options;
}

/**
 * Tap a move to add or remove it. Null when the tap cannot be taken: a move
 * this creature does not know, or a fifth move when four are already picked.
 */
export function toggleMovePick(
  draft: readonly string[],
  id: string,
  known: readonly string[],
): string[] | null {
  if (draft.includes(id)) return draft.filter((entry) => entry !== id);
  if (!known.includes(id) || draft.length >= MOVE_PICK_MAX) return null;
  return [...draft, id];
}

export type MovePickCheck = { ok: true; loadout: string[] } | { ok: false; error: string };

/** Plain-words check before saving: 1 to 4 different moves it knows. */
export function validateMovePick(
  draft: readonly string[],
  known: readonly string[],
): MovePickCheck {
  if (draft.length < 1) return { ok: false, error: "Pick at least one move." };
  if (draft.length > MOVE_PICK_MAX) {
    return { ok: false, error: "Pick up to 4 moves. Tap one to take it out first." };
  }
  if (new Set(draft).size !== draft.length || draft.some((id) => !known.includes(id))) {
    return { ok: false, error: "Pick moves this creature knows." };
  }
  return { ok: true, loadout: [...draft] };
}

/** Names of the equipped moves for the card line ("Sludge Spit, Mudslap"). */
export function formatLoadoutText(ids: readonly string[]): string {
  const names: string[] = [];
  for (const id of ids) {
    const tech = getTechnique(id);
    if (tech && !names.includes(tech.name)) names.push(tech.name);
  }
  return names.length > 0 ? names.join(", ") : "None yet";
}

/** Technique names for a known list, or "None yet" when empty. */
export function knownTechniqueNames(known: readonly string[] | undefined): string {
  return formatLoadoutText(known ?? []);
}

/** Owned scrolls that can teach this creature a technique it does not know yet. */
export function teachableScrolls(
  creature: Pick<Creature, "speciesId" | "known">,
  scrollsOwned: readonly unknown[],
): Array<{ id: string; technique: string; name: string }> {
  return scrollsToLearn(speciesTypes(creature.speciesId), creature.known ?? [], scrollsOwned);
}

/** The playing loadout of a creature: its known-only saved ids, else its own default. */
export function creatureLoadout(
  creature: Pick<Creature, "speciesId" | "loadout" | "xp" | "known" | "genome" | "taught">,
): string[] {
  return loadoutFor(
    {
      speciesId: creature.speciesId,
      level: levelForXp(creature.xp ?? 0),
      genome: creature.genome ?? null,
      taught: creature.taught ?? [],
    },
    creature.loadout ?? null,
  );
}

// Held item picker helpers (ADR-0116): one item id or name, or blank/None.
export type ItemTextParse = { ok: true; item: string | null } | { ok: false; error: string };

function resolveItem(token: string): string | null {
  const lower = token.trim().toLowerCase();
  if (lower.length === 0) {
    return null;
  }
  if (isItemId(lower)) {
    return lower;
  }
  const spaced = lower.replaceAll("-", " ");
  const match = ITEMS.find(
    (item) => item.name.toLowerCase() === lower || item.name.toLowerCase() === spaced,
  );
  return match ? match.id : null;
}

/** Parses the item editor: an item id or name; blank or "None" clears the slot. */
export function parseItemText(text: string): ItemTextParse {
  const trimmed = text.trim();
  if (trimmed.length === 0 || /^(none|no item|null)$/i.test(trimmed)) {
    return { ok: true, item: null };
  }
  const resolved = resolveItem(trimmed);
  if (resolved === null) {
    return { ok: false, error: `Unknown item: ${trimmed}.` };
  }
  return { ok: true, item: resolved };
}

/** Display name of a held item for the card line ("Storm Totem" or "None"). */
export function formatItemText(item: string | null | undefined): string {
  if (!item) {
    return "None";
  }
  return getItem(item)?.name ?? item;
}

/** Id for the text input ("" when no item is held). */
export function formatItemInput(item: string | null | undefined): string {
  return item ?? "";
}

/** The held item id on a creature, or null when none (or an older server). */
export function creatureItem(creature: Pick<Creature, "heldItem">): string | null {
  return typeof creature.heldItem === "string" && creature.heldItem.length > 0
    ? creature.heldItem
    : null;
}

/** Catalogue lines for the item picker: "Storm Totem (storm-totem) · ...". */
export function itemCatalogueLines(): string[] {
  return ITEMS.map((item) => `${item.name} (${item.id}) · ${item.description}`);
}
