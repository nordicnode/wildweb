import { baseTypes } from "../../creature-types";
import { type GenomeParts, knownTechniques } from "./learnset";
import { isTechniqueId, TECHNIQUES, type Technique } from "./techniques";

// Creature loadouts (ADR-0113, creature-depth 5.4; learnsets B5 ADR-0195): a
// creature equips 1-4 of the techniques it knows, changeable any time outside
// battle. What it knows is its archetype learnset up to its level, the moves
// its parts unlock and the scrolls it has been taught (learnset.ts).

export const LOADOUT_MIN = 1;
export const LOADOUT_MAX = 4;

export type LoadoutParse = { ok: true; loadout: string[] } | { ok: false };

/**
 * Validates a loadout sent by a player: 1-4 different technique ids, and,
 * when `known` is given, every id must be one the creature knows.
 */
export function parseLoadout(value: unknown, known?: readonly string[]): LoadoutParse {
  if (!Array.isArray(value) || value.length < LOADOUT_MIN || value.length > LOADOUT_MAX) {
    return { ok: false };
  }
  const loadout: string[] = [];
  for (const entry of value) {
    if (
      typeof entry !== "string" ||
      !isTechniqueId(entry) ||
      loadout.includes(entry) ||
      (known !== undefined && !known.includes(entry))
    ) {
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
 * The loadout a creature uses until the player edits it: up to four techniques
 * from what it knows at its level (default 10: the challenge baseline), picking
 * a cheap hit for each of its types, its strongest hit, then filling from the
 * rest of its known list.
 */
export function defaultLoadout(
  speciesId: string,
  techniques: readonly Technique[] = TECHNIQUES,
  level = 10,
  genome?: GenomeParts | null,
  taught?: readonly unknown[],
): string[] {
  const types = baseTypes(speciesId) ?? [];
  const available = new Set(techniques.map((tech) => tech.id));
  const known = knownTechniques({
    speciesId,
    level,
    ...(genome ? { genome } : {}),
    ...(taught ? { taught } : {}),
  }).filter((id) => available.has(id));
  const chosen: string[] = [];
  const add = (id: string) => {
    if (chosen.length < LOADOUT_MAX && !chosen.includes(id) && known.includes(id)) {
      chosen.push(id);
    }
  };
  const knownTechs = known.map((id) => techniques.find((tech) => tech.id === id) as Technique);
  for (const type of types) {
    const cheapest = pickCheapestDamaging(
      knownTechs.filter((tech) => tech.type === type),
      techniques,
    );
    if (cheapest) add(cheapest.id);
  }
  const strongest = pickStrongestDamaging(knownTechs, techniques);
  if (strongest) add(strongest.id);
  for (const id of known) {
    add(id);
  }
  return chosen;
}

/**
 * The loadout shown for a stored row: its saved ids when they still resolve
 * (and, when `known` is given, are still known), else the species default.
 * Lenient on read so old or patched data never breaks a creature card or a
 * battle input.
 */
export function effectiveLoadout(
  stored: unknown,
  speciesId: string,
  known?: readonly string[],
  fallback?: readonly string[],
): string[] {
  if (Array.isArray(stored)) {
    const kept: string[] = [];
    for (const entry of stored) {
      if (
        typeof entry === "string" &&
        isTechniqueId(entry) &&
        !kept.includes(entry) &&
        kept.length < LOADOUT_MAX &&
        (known === undefined || known.includes(entry))
      ) {
        kept.push(entry);
      }
    }
    if (kept.length >= LOADOUT_MIN) {
      return kept;
    }
  }
  return fallback ? fallback.slice(0, LOADOUT_MAX) : defaultLoadout(speciesId);
}

/** What shapes the loadout: a creature's species, level, parts and taught scrolls. */
export interface LoadoutOwner {
  speciesId: string;
  level: number;
  genome?: GenomeParts | null;
  /** Scroll-taught technique ids stored on the creature row. */
  taught?: readonly unknown[];
}

/** The techniques a creature of this shape knows (learnset, parts, taught). */
export function knownFor(owner: LoadoutOwner): string[] {
  return knownTechniques({
    speciesId: owner.speciesId,
    level: owner.level,
    ...(owner.genome ? { genome: owner.genome } : {}),
    ...(owner.taught ? { taught: owner.taught } : {}),
  });
}

/**
 * A creature's playing loadout (ADR-0195): its saved ids that it still knows,
 * else the default for its own level, parts and taught scrolls — never a
 * technique it has not learned.
 */
export function loadoutFor(owner: LoadoutOwner, stored: unknown): string[] {
  const fallback = defaultLoadout(
    owner.speciesId,
    TECHNIQUES,
    owner.level,
    owner.genome ?? null,
    owner.taught,
  );
  return effectiveLoadout(stored, owner.speciesId, knownFor(owner), fallback);
}
