// Evolution with branches (creature depth D8 / B6, cohesion audit #10, ADR-0176).
//
// A creature that has grown (level) and bonded (bond) can evolve into one of
// four evolved forms per species, each reached by a different slice of the
// World Pulse: a weather, a time of day, a biome, or a held item. The branches
// are derived deterministically from the species id (no hand-placed content),
// so the same species always offers the same four paths and a stored branch
// key always means the same thing.
//
// Rule 1 (never delete a creature): evolving never changes the creature's
// species or genome. It sets `stage` 1, records the branch and stores the
// prior form in `evolved_from`, so the old form stays valid and readable and
// old genomes keep drawing exactly as before.
//
// The Worker never reads a biome from the client (the client only sends the
// creature and the branch): weather and phase are re-derived from the stored
// pulse in the species' home biome, and a biome branch needs a den action by
// the player in that biome within EVOLUTION.recentDenActionMs, from the
// server's own records (catch attempts, guard posts, challenges). A held
// item is checked for the item branch but never consumed.

import { ITEMS } from "./battle/v2/passives";
import { TECHNIQUES } from "./battle/v2/techniques";
import { BIOME_IDS, BIOMES } from "./constants";
import { speciesBiome, speciesName } from "./creature-species";
import { baseTypes } from "./creature-types";
import { PHASE_IDS, type PhaseId } from "./world/clock";
import { WEATHER_TABLES, weatherDefById } from "./world/weather";

export const EVOLUTION = {
  /** The one evolved stage: 0 base form, 1 evolved. */
  stage: 1,
  /** Stat bonus in basis points at stage 1 (x1.10); stats stay derived on read. */
  statBonusBp: 1100,
  /** Branch key shape stored on the creature row: `kind:value`. */
  keyPattern: /^[a-z]+:[a-z0-9-]{1,32}$/,
  /**
   * How recent a den action in a biome must be to open its biome branch:
   * 24 h, the same day window as MAP_FLIPPED_WINDOW_MS and the quest day.
   */
  recentDenActionMs: 24 * 60 * 60 * 1000,
} as const;

export type EvolutionKind = "weather" | "phase" | "biome" | "item";

export interface EvolutionBranch {
  /** Stable key: `kind:value`, e.g. `weather:storm`. */
  key: string;
  kind: EvolutionKind;
  /** The weather id, phase id, biome id or item id the branch asks for. */
  value: string;
  /** The evolved form's name: "Storm Bognewt". */
  name: string;
  /** Lowest level and bond the creature needs. */
  minLevel: number;
  minBond: number;
  /** The technique that comes with this form (data/techniques.json id). */
  signature: string;
  /** Plain words for the condition (onboarding-v2 glossary: no ids). */
  condition: string;
}

export interface EvolutionBranchTemplate {
  kind: EvolutionKind;
  minLevel: number;
  minBond: number;
}

/** The four paths, in the order they are shown, with their level and bond gates. */
export const EVOLUTION_TEMPLATES: readonly EvolutionBranchTemplate[] = [
  { kind: "weather", minLevel: 16, minBond: 20 },
  { kind: "phase", minLevel: 20, minBond: 30 },
  { kind: "biome", minLevel: 16, minBond: 40 },
  { kind: "item", minLevel: 24, minBond: 60 },
];

const PHASE_WORDS: Readonly<Record<PhaseId, string>> = {
  dawn: "Dawn",
  day: "Day",
  dusk: "Dusk",
  night: "Night",
};

const BIOME_WORDS: Readonly<Record<string, string>> = {
  swamp: "Marsh",
  bazaar: "Bazaar",
  caverns: "Cavern",
  reef: "Reef",
  jungle: "Jungle",
  highlands: "Highland",
};

function hashSeed(text: string): string {
  return `evolution:${text}`;
}

function pick<T>(list: readonly T[], text: string): T {
  let hash = 2166136261;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619) >>> 0;
  }
  return list[hash % list.length] as T;
}

function weatherWord(id: string): string {
  return weatherDefById(id)?.name ?? "Wild";
}

function weatherChoices(speciesId: string): string[] {
  const table = WEATHER_TABLES[speciesBiome(speciesId) ?? "swamp"] ?? [];
  const ids = table.filter((entry) => !entry.signature).map((entry) => entry.id);
  return ids.length > 0 ? [...new Set(ids)] : ["clear"];
}

function itemChoices(): string[] {
  return ITEMS.map((item) => item.id);
}

/** The strongest damaging techniques of the species' first type (signature pool). */
function signaturePool(speciesId: string): string[] {
  const types = baseTypes(speciesId) ?? [];
  const primary = types[0];
  const sorted = TECHNIQUES.filter((tech) => tech.class !== "status")
    .filter((tech) => (primary ? tech.type === primary : true))
    .sort((a, b) => b.power - a.power || a.stamina - b.stamina || a.id.localeCompare(b.id));
  const pool = sorted.map((tech) => tech.id);
  return pool.length > 0 ? pool : TECHNIQUES.map((tech) => tech.id);
}

/** The technique an evolved form brings, picked from its type's strongest pool. */
export function signatureTechnique(speciesId: string, key: string): string | null {
  const pool = signaturePool(speciesId);
  if (key === "") {
    return pool[0] ?? null;
  }
  return pick(pool, `${hashSeed(speciesId)}:signature:${key}`) ?? pool[0] ?? null;
}

function branchName(speciesId: string, kind: EvolutionKind, value: string): string {
  const base = speciesName(speciesId);
  switch (kind) {
    case "weather":
      return `${weatherWord(value)} ${base}`;
    case "phase":
      return `${PHASE_WORDS[value as PhaseId] ?? "Wild"} ${base}`;
    case "biome":
      return `${BIOME_WORDS[value] ?? "Wild"} ${base}`;
    case "item":
      return `Gilded ${base}`;
    default:
      return base;
  }
}

function conditionText(kind: EvolutionKind, value: string): string {
  switch (kind) {
    case "weather":
      return `${weatherWord(value)} weather in its home biome`;
    case "phase":
      return `the ${value === "night" ? "night" : value} phase in its home biome`;
    case "biome":
      return `guarding, catching or challenging at a den in the ${BIOMES[value as keyof typeof BIOMES]?.name ?? value} in the last day`;
    case "item":
      return `holding a ${itemName(value)}`;
    default:
      return "";
  }
}

function itemName(id: string): string {
  return ITEMS.find((item) => item.id === id)?.name ?? id;
}

const branchCache = new Map<string, EvolutionBranch[]>();

/** The four branches a species can evolve into, in a fixed order. */
export function evolutionBranches(speciesId: string): EvolutionBranch[] {
  const cached = branchCache.get(speciesId);
  if (cached) {
    return cached;
  }
  const branches: EvolutionBranch[] = EVOLUTION_TEMPLATES.map((template) => {
    let value: string;
    switch (template.kind) {
      case "weather":
        value = pick(weatherChoices(speciesId), `${hashSeed(speciesId)}:weather`);
        break;
      case "phase":
        value = pick(PHASE_IDS, `${hashSeed(speciesId)}:phase`);
        break;
      case "biome":
        value = pick(BIOME_IDS, `${hashSeed(speciesId)}:biome`);
        break;
      case "item":
        value = pick(itemChoices(), `${hashSeed(speciesId)}:item`);
        break;
    }
    const key = `${template.kind}:${value}`;
    return {
      key,
      kind: template.kind,
      value,
      name: branchName(speciesId, template.kind, value),
      minLevel: template.minLevel,
      minBond: template.minBond,
      signature: signatureTechnique(speciesId, key) ?? "",
      condition: conditionText(template.kind, value),
    };
  });
  branchCache.set(speciesId, branches);
  return branches;
}

export function isEvolutionKey(value: unknown): value is string {
  return typeof value === "string" && EVOLUTION.keyPattern.test(value);
}

export function findEvolutionBranch(speciesId: string, key: string): EvolutionBranch | null {
  return evolutionBranches(speciesId).find((branch) => branch.key === key) ?? null;
}

/** The name a creature shows: its evolved form once it evolved, else its species name. */
export function evolutionName(
  speciesId: string,
  branchKey: string | null | undefined,
  stage?: number | null,
): string {
  if ((stage ?? 0) >= EVOLUTION.stage && branchKey) {
    const branch = findEvolutionBranch(speciesId, branchKey);
    if (branch) {
      return branch.name;
    }
  }
  return speciesName(speciesId);
}

export interface EvolutionContext {
  level: number;
  bond: number;
  heldItem: string | null;
  /**
   * The biome a recent den action puts the player in, for the biome branch.
   * The server derives it from its own records; a client preview may pass
   * where the player stands, but that claim never decides the evolve.
   */
  biome: string;
  /** The weather in the species' home biome, re-derived from the pulse. */
  weather: string;
  /** The phase of day in the species' home biome at the same moment. */
  phase: string;
}

export interface EvolutionPreview {
  branch: EvolutionBranch;
  /** Every gate is met: the evolve button can be used. */
  available: boolean;
  /** Plain-words lines: what is still missing, or "Ready to evolve." */
  reason: string;
}

/** Checks one branch against a creature and the world right now. */
export function branchPreview(branch: EvolutionBranch, ctx: EvolutionContext): EvolutionPreview {
  const missing: string[] = [];
  if (ctx.level < branch.minLevel) {
    missing.push(`reach level ${branch.minLevel} (now ${ctx.level})`);
  }
  if (ctx.bond < branch.minBond) {
    missing.push(`bond ${branch.minBond} (now ${ctx.bond})`);
  }
  if (branch.kind === "weather" && ctx.weather !== branch.value) {
    missing.push(`need ${branch.condition} (now ${weatherWord(ctx.weather)} weather)`);
  }
  if (branch.kind === "phase" && ctx.phase !== branch.value) {
    missing.push(`need ${branch.condition} (now ${ctx.phase})`);
  }
  if (branch.kind === "biome" && ctx.biome !== branch.value) {
    missing.push(`need ${branch.condition}`);
  }
  if (branch.kind === "item" && ctx.heldItem !== branch.value) {
    missing.push(`need ${branch.condition}`);
  }
  return {
    branch,
    available: missing.length === 0,
    reason: missing.length === 0 ? "Ready to evolve." : `Still needs: ${missing.join("; ")}.`,
  };
}

/** The branch list with its status right now (the text preview on the card). */
export function evolutionPreview(speciesId: string, ctx: EvolutionContext): EvolutionPreview[] {
  return evolutionBranches(speciesId).map((branch) => branchPreview(branch, ctx));
}

/** True when a creature row already evolved (stage 1). */
export function isEvolved(stage: number | null | undefined): boolean {
  return (stage ?? 0) >= EVOLUTION.stage;
}

/** The loadout after evolving: the signature joins when there is room. */
export function loadoutWithSignature(
  loadout: readonly string[],
  signature: string | null,
): string[] {
  const kept = [...loadout];
  if (signature && !kept.includes(signature) && kept.length < 4) {
    kept.push(signature);
  }
  return kept;
}
