import { baseTypes } from "../../creature-types";
import { isTechniqueId, TECHNIQUES, type Technique } from "./techniques";

// Creature loadouts (ADR-0113, creature-depth 5.4): a creature equips up to
// four techniques, changeable any time outside battle. Until learnsets and
// scrolls arrive in B5, every launch technique is equippable; the default
// loadout picks a cheap opener and a strong hit for each of the creature's
// types, then fills with the rest of those types (or the cheapest damaging
// techniques for a type with no techniques in the bundle yet).

export const LOADOUT_MIN = 1;
export const LOADOUT_MAX = 4;

export type LoadoutParse = { ok: true; loadout: string[] } | { ok: false };

/** Validates a loadout sent by a player: 1-4 different known technique ids. */
export function parseLoadout(value: unknown): LoadoutParse {
  if (!Array.isArray(value) || value.length < LOADOUT_MIN || value.length > LOADOUT_MAX) {
    return { ok: false };
  }
  const loadout: string[] = [];
  for (const entry of value) {
    if (typeof entry !== "string" || !isTechniqueId(entry) || loadout.includes(entry)) {
      return { ok: false };
    }
    loadout.push(entry);
  }
  return { ok: true, loadout };
}

function pickCheapestDamaging(
  list: readonly Technique[],
  all: readonly Technique[],
): Technique | undefined {
  return [...list]
    .filter((tech) => tech.class !== "status")
    .sort((a, b) => a.stamina - b.stamina || all.indexOf(a) - all.indexOf(b))[0];
}

function pickStrongestDamaging(
  list: readonly Technique[],
  all: readonly Technique[],
): Technique | undefined {
  return [...list]
    .filter((tech) => tech.class !== "status")
    .sort(
      (a, b) => b.power - a.power || a.stamina - b.stamina || all.indexOf(a) - all.indexOf(b),
    )[0];
}

/**
 * The loadout a creature uses until the player edits it: up to four technique
 * ids derived deterministically from its species' types and the technique data.
 */
export function defaultLoadout(
  speciesId: string,
  techniques: readonly Technique[] = TECHNIQUES,
): string[] {
  const types = baseTypes(speciesId) ?? [];
  const chosen: string[] = [];
  const add = (id: string) => {
    if (chosen.length < LOADOUT_MAX && !chosen.includes(id)) {
      chosen.push(id);
    }
  };
  for (const type of types) {
    const ofType = techniques.filter((tech) => tech.type === type);
    const cheapest = pickCheapestDamaging(ofType, techniques);
    const strongest = pickStrongestDamaging(ofType, techniques);
    if (cheapest) add(cheapest.id);
    if (strongest) add(strongest.id);
  }
  for (const type of types) {
    for (const tech of techniques) {
      if (tech.type === type) {
        add(tech.id);
      }
    }
  }
  if (chosen.length < LOADOUT_MAX) {
    const fallback = techniques
      .map((tech, index) => ({ tech, index }))
      .filter((entry) => entry.tech.class !== "status")
      .sort((a, b) => a.tech.stamina - b.tech.stamina || a.index - b.index);
    for (const entry of fallback) {
      add(entry.tech.id);
    }
  }
  if (chosen.length === 0) {
    for (const tech of techniques) {
      add(tech.id);
    }
  }
  return chosen;
}

/**
 * The loadout shown for a stored row: its saved ids when they still resolve,
 * else the species default. Lenient on read so old or patched data never breaks
 * a creature card or a battle input.
 */
export function effectiveLoadout(stored: unknown, speciesId: string): string[] {
  if (Array.isArray(stored)) {
    const kept: string[] = [];
    for (const entry of stored) {
      if (
        typeof entry === "string" &&
        isTechniqueId(entry) &&
        !kept.includes(entry) &&
        kept.length < LOADOUT_MAX
      ) {
        kept.push(entry);
      }
    }
    if (kept.length >= LOADOUT_MIN) {
      return kept;
    }
  }
  return defaultLoadout(speciesId);
}
