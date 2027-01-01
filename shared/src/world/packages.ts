import packagesJson from "../../../data/events/packages.json";
import { BIOMES } from "../constants";
import type { BiomeId } from "../types";
import {
  activeEventsAt,
  eventCopy,
  eventPriority,
  type WorldEventCategory,
  type WorldEventRecord,
} from "./events";

// Event packages (audit #15, ADR-0190): every real-world event ships as one
// bundle that pays into the economy — what it drops (a material), its quest
// chain and the cosmetic it unlocks at the Trader. Definitions are curated in
// data/events/packages.json; the Worker re-checks them from the pulse.

export interface EventPackageMaterial {
  id: string;
  name: string;
  description: string;
}

export interface EventPackageCosmeticCost {
  /** Cost in one event material (Starshard on Starfall), when set. */
  material?: string;
  quantity?: number;
  /** Cost in Shells, when set. */
  shells?: number;
}

export interface EventPackageCosmetic {
  /** Title slug stored on profiles.title (ADR-0151). */
  id: string;
  title: string;
  name: string;
  description: string;
  cost: EventPackageCosmeticCost;
}

export interface EventPackageDrop {
  material: string;
  /** Chance in basis points (0..10000) that a qualifying catch drops one. */
  chanceBp: number;
  /** Most drops one event can give one player. */
  maxPerEvent: number;
}

export interface EventPackage {
  id: string;
  name: string;
  category: WorldEventCategory;
  tags: string[];
  material: EventPackageMaterial | null;
  drop: EventPackageDrop | null;
  /** Quest template ids from data/quests.json, in the order they are chained. */
  questChain: string[];
  cosmetic: EventPackageCosmetic | null;
}

const ID_RE = /^[a-z][a-z0-9-]{1,31}$/;
const PACKAGE_ID_RE = /^[a-z][a-z0-9-]{1,31}$/;
const TAG_RE = /^[a-z0-9-]{2,32}$/;
const MATERIAL_ID_RE = /^[a-z][a-z0-9-]{1,31}$/;
const CATEGORY_SET = new Set<string>(["sky", "starfall", "aurora", "festival", "eclipse"]);
const TITLE_RE = /^[a-z][a-z0-9-]{1,31}$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseMaterial(raw: unknown): EventPackageMaterial | null | "bad" {
  if (raw === null) {
    return null;
  }
  if (!isRecord(raw)) {
    return "bad";
  }
  const { id, name, description } = raw;
  if (
    typeof id !== "string" ||
    !MATERIAL_ID_RE.test(id) ||
    typeof name !== "string" ||
    name.trim().length < 1 ||
    name.length > 40 ||
    typeof description !== "string" ||
    description.trim().length < 1 ||
    description.length > 240
  ) {
    return "bad";
  }
  return { id, name: name.trim(), description: description.trim() };
}

function parseDrop(raw: unknown): EventPackageDrop | null | "bad" {
  if (raw === null) {
    return null;
  }
  if (!isRecord(raw)) {
    return "bad";
  }
  const { material, chanceBp, maxPerEvent } = raw;
  if (
    typeof material !== "string" ||
    !MATERIAL_ID_RE.test(material) ||
    typeof chanceBp !== "number" ||
    !Number.isInteger(chanceBp) ||
    chanceBp < 1 ||
    chanceBp > 10_000 ||
    typeof maxPerEvent !== "number" ||
    !Number.isInteger(maxPerEvent) ||
    maxPerEvent < 1 ||
    maxPerEvent > 20
  ) {
    return "bad";
  }
  return { material, chanceBp, maxPerEvent };
}

function parseCost(raw: unknown): EventPackageCosmeticCost | null {
  if (!isRecord(raw)) {
    return null;
  }
  const out: EventPackageCosmeticCost = {};
  if (raw.material !== undefined) {
    if (typeof raw.material !== "string" || !MATERIAL_ID_RE.test(raw.material)) {
      return null;
    }
    out.material = raw.material;
  }
  if (raw.quantity !== undefined) {
    if (
      typeof raw.quantity !== "number" ||
      !Number.isInteger(raw.quantity) ||
      raw.quantity < 1 ||
      raw.quantity > 99
    ) {
      return null;
    }
    out.quantity = raw.quantity;
  }
  if (raw.shells !== undefined) {
    if (
      typeof raw.shells !== "number" ||
      !Number.isInteger(raw.shells) ||
      raw.shells < 1 ||
      raw.shells > 100_000
    ) {
      return null;
    }
    out.shells = raw.shells;
  }
  // Exactly one currency, and a material cost needs its quantity.
  if ((out.material === undefined) === (out.shells === undefined)) {
    return null;
  }
  if (out.material !== undefined && out.quantity === undefined) {
    return null;
  }
  return out;
}

function parseCosmetic(raw: unknown): EventPackageCosmetic | null | "bad" {
  if (raw === null) {
    return null;
  }
  if (!isRecord(raw)) {
    return "bad";
  }
  const { id, title, name, description, cost } = raw;
  const parsedCost = parseCost(cost);
  if (
    typeof id !== "string" ||
    !TITLE_RE.test(id) ||
    typeof title !== "string" ||
    title.trim().length < 1 ||
    title.length > 40 ||
    typeof name !== "string" ||
    name.trim().length < 1 ||
    name.length > 60 ||
    typeof description !== "string" ||
    description.trim().length < 1 ||
    description.length > 240 ||
    parsedCost === null
  ) {
    return "bad";
  }
  return {
    id,
    title: title.trim(),
    name: name.trim(),
    description: description.trim(),
    cost: parsedCost,
  };
}

/** Strict parser for data/events/packages.json; throws on the first bad package. */
export function parseEventPackages(raw: unknown): EventPackage[] {
  if (!isRecord(raw) || raw.version !== 1 || !Array.isArray(raw.packages)) {
    throw new Error("event packages: expected { version: 1, packages: [...] }");
  }
  const out: EventPackage[] = [];
  const seen = new Set<string>();
  for (const [index, entry] of raw.packages.entries()) {
    const where = `event packages[${index}]`;
    if (!isRecord(entry)) {
      throw new Error(`${where}: not an object`);
    }
    const { id, name, category, tags, questChain } = entry;
    if (typeof id !== "string" || !PACKAGE_ID_RE.test(id)) {
      throw new Error(`${where}: bad id`);
    }
    if (seen.has(id)) {
      throw new Error(`${where}: duplicate id ${id}`);
    }
    seen.add(id);
    if (typeof name !== "string" || name.trim().length < 1 || name.length > 40) {
      throw new Error(`${where}: bad name`);
    }
    if (typeof category !== "string" || !CATEGORY_SET.has(category)) {
      throw new Error(`${where}: bad category`);
    }
    if (
      !Array.isArray(tags) ||
      tags.length === 0 ||
      !tags.every((tag) => typeof tag === "string" && TAG_RE.test(tag))
    ) {
      throw new Error(`${where}: bad tags`);
    }
    if (
      !Array.isArray(questChain) ||
      !questChain.every((q) => typeof q === "string" && ID_RE.test(q)) ||
      new Set(questChain).size !== questChain.length
    ) {
      throw new Error(`${where}: bad quest chain`);
    }
    const material = parseMaterial(entry.material ?? null);
    if (material === "bad") {
      throw new Error(`${where}: bad material`);
    }
    const drop = parseDrop(entry.drop ?? null);
    if (drop === "bad") {
      throw new Error(`${where}: bad drop`);
    }
    if (drop !== null && (material === null || drop.material !== material.id)) {
      throw new Error(`${where}: drop must name the package material`);
    }
    const cosmetic = parseCosmetic(entry.cosmetic ?? null);
    if (cosmetic === "bad") {
      throw new Error(`${where}: bad cosmetic`);
    }
    if (cosmetic?.cost.material !== undefined && material?.id !== cosmetic.cost.material) {
      throw new Error(`${where}: cosmetic material cost must name the package material`);
    }
    out.push({
      id,
      name: name.trim(),
      category: category as WorldEventCategory,
      tags: [...tags],
      material,
      drop,
      questChain: [...questChain],
      cosmetic,
    });
  }
  return out;
}

export const EVENT_PACKAGES: readonly EventPackage[] = parseEventPackages(packagesJson);

export function eventPackageById(id: string): EventPackage | null {
  return EVENT_PACKAGES.find((pkg) => pkg.id === id) ?? null;
}

export function eventPackageMaterial(id: string): EventPackageMaterial | null {
  for (const pkg of EVENT_PACKAGES) {
    if (pkg.material?.id === id) {
      return pkg.material;
    }
  }
  return null;
}

/** The package an event belongs to: same category and one of its tags. */
export function eventPackageForEvent(event: WorldEventRecord): EventPackage | null {
  const tag = event.effect.tag ?? event.category;
  for (const pkg of EVENT_PACKAGES) {
    if (pkg.category === event.category && pkg.tags.includes(tag)) {
      return pkg;
    }
  }
  return null;
}

export interface ActiveEventPackage {
  package: EventPackage;
  event: WorldEventRecord;
  /** Plain-words Log title from the curated copy ("Starfall", "Holi"). */
  title: string;
}

/** Active events that carry a package, highest priority first. */
export function activeEventPackages(
  events: readonly WorldEventRecord[] | undefined,
  nowMs: number,
): ActiveEventPackage[] {
  const out: ActiveEventPackage[] = [];
  for (const event of activeEventsAt(events, nowMs)) {
    const pkg = eventPackageForEvent(event);
    if (!pkg) {
      continue;
    }
    out.push({ package: pkg, event, title: eventCopy(event.copyKey)?.title ?? pkg.name });
  }
  out.sort(
    (a, b) =>
      eventPriority(b.event) - eventPriority(a.event) ||
      a.event.startsAt - b.event.startsAt ||
      a.event.id.localeCompare(b.event.id),
  );
  return out;
}

/** True when a roll in [0, 1) hits the package's drop chance. */
export function eventDropHits(drop: Pick<EventPackageDrop, "chanceBp">, roll: number): boolean {
  return roll >= 0 && roll < 1 && Math.floor(roll * 10_000) < drop.chanceBp;
}

/**
 * Event quest templates open to a player right now (ADR-0192): each package's
 * chain opens one quest at a time, so a two-step chain offers only the first
 * template the player has not claimed yet. A package with no chain opens none.
 */
export function openEventQuestTemplates(
  packages: readonly EventPackage[],
  claimed: readonly string[],
): string[] {
  const done = new Set(claimed);
  const open: string[] = [];
  for (const pkg of packages) {
    for (const templateId of pkg.questChain) {
      if (!done.has(templateId)) {
        open.push(templateId);
        break;
      }
    }
  }
  return open;
}

/** Idempotency key for one drop of one event: "<eventId>:<material>:<index>". */
export function eventDropGrantKey(eventId: string, materialId: string, index: number): string {
  return `${eventId}:${materialId}:${index}`;
}

/** Graphics key for an event package's banner and map pin (ADR-0194). */
export function eventPackageIcon(pkg: Pick<EventPackage, "id">): string {
  return `event-${pkg.id}`;
}

/** One map pin per active event package, placed on the event's own biome (ADR-0194). */
export interface EventPackagePin {
  eventId: string;
  packageId: string;
  /** The event's biome, or null when the event spans every biome. */
  biome: BiomeId | null;
  title: string;
  /** Plain-words tooltip: what the event pays. */
  line: string;
  icon: string;
  startsAt: number;
  endsAt: number;
}

export function eventPackagePins(
  events: readonly WorldEventRecord[] | undefined,
  nowMs: number,
): EventPackagePin[] {
  return activeEventPackages(events, nowMs).map((entry) => {
    const biomes = packageDropBiomes(entry.event);
    return {
      eventId: entry.event.id,
      packageId: entry.package.id,
      biome: biomes !== null && biomes.length === 1 ? (biomes[0] ?? null) : null,
      title: entry.title,
      line: packageLogLine(entry),
      icon: eventPackageIcon(entry.package),
      startsAt: entry.event.startsAt,
      endsAt: entry.event.endsAt,
    };
  });
}

/** Plain-words Log line when an event package starts. */
export function packageLogLine(
  entry: Pick<ActiveEventPackage, "package" | "title" | "event">,
): string {
  const { package: pkg, title, event } = entry;
  if (pkg.material !== null && pkg.cosmetic !== null) {
    const cost = pkg.cosmetic.cost;
    const price =
      cost.material !== undefined && cost.quantity !== undefined
        ? `${cost.quantity} ${pkg.material.name}s`
        : cost.shells !== undefined
          ? `${cost.shells} Shells`
          : `${pkg.material.name}s`;
    return `${title} is active: ${pkg.material.name}s drop in ${dropBiomePhrase(event)}. Trade ${price} at the Trader for the ${pkg.cosmetic.title} title.`;
  }
  if (pkg.cosmetic !== null) {
    return `${title} is active: the ${pkg.cosmetic.title} title is at the Trader.`;
  }
  if (pkg.questChain.length > 0) {
    return `${title} is active: event quests are in your quest list.`;
  }
  return `${title} is active.`;
}

function dropBiomePhrase(event: WorldEventRecord): string {
  const biomes = packageDropBiomes(event);
  if (biomes === null) {
    return "every biome";
  }
  const names = biomes.map((biome) => `the ${BIOMES[biome].name}`);
  return names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : names.join("");
}

/** Biomes where a package's material can drop (the event's own biome, or all when null). */
export function packageDropBiomes(event: WorldEventRecord): BiomeId[] | null {
  return event.biome === null ? null : [event.biome];
}
