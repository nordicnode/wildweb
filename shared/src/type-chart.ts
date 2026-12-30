import typesJson from "../../data/types.json";
import type { BiomeId } from "./types";

// Creature types and the effectiveness chart (ADR-0035, creature-depth D1).
// The content lives in data/types.json; this module validates it once at load
// and exposes a pure, integer-friendly lookup for battle engine v2.
// Battle sim v1 (battle.ts) does not read types.

export const TYPE_IDS = [
  "mire",
  "storm",
  "gilt",
  "ember",
  "crystal",
  "circuit",
  "tide",
  "mind",
  "verdant",
  "feral",
  "gale",
  "frost",
] as const;

/** One of the twelve creature types (two per biome). */
export type TypeId = (typeof TYPE_IDS)[number];
/** Typeless techniques: x1 against everything, never STAB. Never a creature's type. */
export type PlainTypeId = "plain";
/** Event-only corruption type for Blighted variants and titan phases. Never a player creature's type. */
export type BlightTypeId = "blight";
/** Any type a technique can carry. */
export type AttackTypeId = TypeId | PlainTypeId | BlightTypeId;
/** Any type a combatant can have (players: TypeId only; event foes may add Blight). */
export type DefenderTypeId = TypeId | BlightTypeId;
/** Every id that has an icon and a colour. */
export type AnyTypeId = TypeId | PlainTypeId | BlightTypeId;

/** A creature's typing: mono or dual. */
export type CreatureTypes = readonly [TypeId] | readonly [TypeId, TypeId];

/** Signature statuses (one per type) plus Frost's escalation, Frozen. */
export type SignatureStatusId =
  | "poisoned"
  | "shocked"
  | "tarnished"
  | "scorched"
  | "fractured"
  | "glitched"
  | "soaked"
  | "asleep"
  | "snared"
  | "rattled"
  | "buffeted"
  | "chilled"
  | "frozen";

const STATUS_IDS: ReadonlySet<string> = new Set<SignatureStatusId>([
  "poisoned",
  "shocked",
  "tarnished",
  "scorched",
  "fractured",
  "glitched",
  "soaked",
  "asleep",
  "snared",
  "rattled",
  "buffeted",
  "chilled",
  "frozen",
]);

const BIOME_IDS: readonly BiomeId[] = ["swamp", "bazaar", "caverns", "reef", "jungle", "highlands"];

export type TypeInfo = {
  id: TypeId;
  name: string;
  biome: BiomeId;
  colour: string;
  flavour: string;
  /** The status this type's techniques inflict; the type is immune to it. */
  signatureStatus: SignatureStatusId;
  /** Status immunities (signature status, plus Frozen for Frost). There are no type immunities. */
  statusImmunities: readonly SignatureStatusId[];
  /** Defending types this type hits for x2. */
  strong: readonly TypeId[];
  /** Defending types that take x0.5 from this type. */
  resisted: readonly TypeId[];
};

export type TypeMultipliers = {
  strong: number;
  neutral: number;
  resisted: number;
  dualCapHigh: number;
  dualCapLow: number;
  blightAttack: number;
  blightDefence: number;
};

export type TypeChart = {
  version: number;
  multipliers: TypeMultipliers;
  types: Readonly<Record<TypeId, TypeInfo>>;
  plain: { id: PlainTypeId; name: string; colour: string; flavour: string };
  blight: { id: BlightTypeId; name: string; colour: string; flavour: string };
};

/** Number of strong / resisted / weak-to / resists entries every type has. */
export const TYPE_CHART_DEGREE = 3;

class TypeChartError extends Error {
  override name = "TypeChartError";
}

function fail(message: string): never {
  throw new TypeChartError(`data/types.json: ${message}`);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function str(value: unknown, where: string): string {
  if (typeof value !== "string" || value.trim() === "") {
    fail(`${where} must be a non-empty string`);
  }
  return value;
}

function colour(value: unknown, where: string): string {
  const text = str(value, where);
  if (!/^#[0-9a-f]{6}$/.test(text)) {
    fail(`${where} must be a lowercase #rrggbb colour`);
  }
  return text;
}

function positive(value: unknown, where: string): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    fail(`${where} must be a positive number`);
  }
  return value;
}

function isTypeId(value: unknown): value is TypeId {
  return typeof value === "string" && (TYPE_IDS as readonly string[]).includes(value);
}

function typeList(value: unknown, where: string): TypeId[] {
  if (!Array.isArray(value)) {
    fail(`${where} must be an array`);
  }
  const ids = value.map((entry, i) => {
    if (!isTypeId(entry)) {
      fail(`${where}[${i}] is not a type id: ${String(entry)}`);
    }
    return entry;
  });
  if (new Set(ids).size !== ids.length) {
    fail(`${where} has duplicates`);
  }
  if (ids.length !== TYPE_CHART_DEGREE) {
    fail(`${where} must list exactly ${TYPE_CHART_DEGREE} types`);
  }
  return ids;
}

function extraType<T extends "plain" | "blight">(value: unknown, id: T) {
  if (!isRecord(value) || value.id !== id) {
    fail(`${id} must be an object with id "${id}"`);
  }
  return {
    id,
    name: str(value.name, `${id}.name`),
    colour: colour(value.colour, `${id}.colour`),
    flavour: str(value.flavour, `${id}.flavour`),
  };
}

/**
 * Validates raw chart JSON and returns a typed chart, or throws a
 * TypeChartError naming the first problem. Enforces: exactly the twelve type
 * ids, a biome per type with two types per biome, distinct colours, a
 * signature status per type that the type is immune to, strong/resisted lists
 * of three that never overlap, and the even-chart invariant (every type is
 * weak to three types and resists three). Each type resists itself.
 */
export function parseTypeChart(raw: unknown): TypeChart {
  if (!isRecord(raw)) {
    fail("root must be an object");
  }
  if (typeof raw.version !== "number" || !Number.isInteger(raw.version) || raw.version < 1) {
    fail("version must be a positive integer");
  }
  const m = raw.multipliers;
  if (!isRecord(m)) {
    fail("multipliers must be an object");
  }
  const multipliers: TypeMultipliers = {
    strong: positive(m.strong, "multipliers.strong"),
    neutral: positive(m.neutral, "multipliers.neutral"),
    resisted: positive(m.resisted, "multipliers.resisted"),
    dualCapHigh: positive(m.dualCapHigh, "multipliers.dualCapHigh"),
    dualCapLow: positive(m.dualCapLow, "multipliers.dualCapLow"),
    blightAttack: positive(m.blightAttack, "multipliers.blightAttack"),
    blightDefence: positive(m.blightDefence, "multipliers.blightDefence"),
  };
  if (multipliers.neutral !== 1) {
    fail("multipliers.neutral must be 1");
  }
  if (!(multipliers.resisted < 1 && multipliers.strong > 1)) {
    fail("multipliers.resisted must be < 1 and multipliers.strong > 1");
  }
  if (
    multipliers.dualCapHigh > multipliers.strong * multipliers.strong ||
    multipliers.dualCapHigh < multipliers.strong ||
    multipliers.dualCapLow < multipliers.resisted * multipliers.resisted ||
    multipliers.dualCapLow > multipliers.resisted
  ) {
    fail("dual caps must sit between a single and a double multiplier");
  }

  if (!Array.isArray(raw.types)) {
    fail("types must be an array");
  }
  const types = {} as Record<TypeId, TypeInfo>;
  const colours = new Set<string>();
  for (const [i, entry] of raw.types.entries()) {
    const where = `types[${i}]`;
    if (!isRecord(entry)) {
      fail(`${where} must be an object`);
    }
    if (!isTypeId(entry.id)) {
      fail(`${where}.id is not a known type id: ${String(entry.id)}`);
    }
    const id = entry.id;
    if (types[id]) {
      fail(`${where}.id ${id} is duplicated`);
    }
    if (!BIOME_IDS.includes(entry.biome as BiomeId)) {
      fail(`${where}.biome is not a biome id: ${String(entry.biome)}`);
    }
    const signature = str(entry.signatureStatus, `${where}.signatureStatus`);
    if (!STATUS_IDS.has(signature)) {
      fail(`${where}.signatureStatus is unknown: ${signature}`);
    }
    if (!Array.isArray(entry.statusImmunities)) {
      fail(`${where}.statusImmunities must be an array`);
    }
    const immunities = entry.statusImmunities.map((s, j) => {
      if (typeof s !== "string" || !STATUS_IDS.has(s)) {
        fail(`${where}.statusImmunities[${j}] is unknown: ${String(s)}`);
      }
      return s as SignatureStatusId;
    });
    if (!immunities.includes(signature as SignatureStatusId)) {
      fail(`${where} must be immune to its signature status ${signature}`);
    }
    const strong = typeList(entry.strong, `${where}.strong`);
    const resisted = typeList(entry.resisted, `${where}.resisted`);
    if (strong.some((t) => resisted.includes(t))) {
      fail(`${where} lists a type as both strong and resisted`);
    }
    if (!resisted.includes(id)) {
      fail(`${where} must resist itself`);
    }
    const hex = colour(entry.colour, `${where}.colour`);
    if (colours.has(hex)) {
      fail(`${where}.colour ${hex} is used by another type`);
    }
    colours.add(hex);
    types[id] = {
      id,
      name: str(entry.name, `${where}.name`),
      biome: entry.biome as BiomeId,
      colour: hex,
      flavour: str(entry.flavour, `${where}.flavour`),
      signatureStatus: signature as SignatureStatusId,
      statusImmunities: immunities,
      strong,
      resisted,
    };
  }
  for (const id of TYPE_IDS) {
    if (!types[id]) {
      fail(`type ${id} is missing`);
    }
  }
  for (const biome of BIOME_IDS) {
    const count = TYPE_IDS.filter((id) => types[id].biome === biome).length;
    if (count !== 2) {
      fail(`biome ${biome} must have exactly 2 types, has ${count}`);
    }
  }
  const signatures = new Set(TYPE_IDS.map((id) => types[id].signatureStatus));
  if (signatures.size !== TYPE_IDS.length) {
    fail("every type needs its own signature status");
  }
  for (const def of TYPE_IDS) {
    const weakTo = TYPE_IDS.filter((atk) => types[atk].strong.includes(def)).length;
    const resists = TYPE_IDS.filter((atk) => types[atk].resisted.includes(def)).length;
    if (weakTo !== TYPE_CHART_DEGREE || resists !== TYPE_CHART_DEGREE) {
      fail(
        `type ${def} is weak to ${weakTo} and resists ${resists}; both must be ${TYPE_CHART_DEGREE}`,
      );
    }
  }
  const plain = extraType(raw.plain, "plain");
  const blight = extraType(raw.blight, "blight");
  for (const extra of [plain, blight]) {
    if (colours.has(extra.colour)) {
      fail(`${extra.id}.colour ${extra.colour} is used by another type`);
    }
    colours.add(extra.colour);
  }
  return { version: raw.version, multipliers, types, plain, blight };
}

/** The bundled, validated chart. Throws at import if data/types.json is invalid. */
export const TYPE_CHART: TypeChart = parseTypeChart(typesJson);

/** Basis points: x1 = 10,000 (engine v2 integer maths). */
export const BP = 10_000;

function toBp(multiplier: number): number {
  return Math.round(multiplier * BP);
}

/** Single-type multiplier in basis points for one attack type against one defending type. */
export function typeCellBp(
  attack: AttackTypeId,
  defender: DefenderTypeId,
  chart: TypeChart = TYPE_CHART,
): number {
  const m = chart.multipliers;
  if (defender === "blight") {
    // Blight takes x1.25 from every attack, Plain and Blight included.
    return toBp(m.blightDefence);
  }
  if (attack === "blight") {
    return toBp(m.blightAttack);
  }
  if (attack === "plain") {
    return toBp(m.neutral);
  }
  const row = chart.types[attack];
  if (row.strong.includes(defender)) {
    return toBp(m.strong);
  }
  if (row.resisted.includes(defender)) {
    return toBp(m.resisted);
  }
  return toBp(m.neutral);
}

function checkDefenders(defenderTypes: readonly DefenderTypeId[]): void {
  if (defenderTypes.length < 1 || defenderTypes.length > 2) {
    throw new RangeError("a defender has one or two types");
  }
  if (defenderTypes.length === 2 && defenderTypes[0] === defenderTypes[1]) {
    throw new RangeError("a dual type needs two different types");
  }
}

/**
 * Effectiveness in basis points (x2 = 20,000). Dual types multiply (integer,
 * floored after the multiply); the result is clamped to [dualCapLow,
 * dualCapHigh] (x0.33 .. x3). There are no immunities: the result is never 0.
 */
export function effectivenessBp(
  attackType: AttackTypeId,
  defenderTypes: readonly DefenderTypeId[],
  chart: TypeChart = TYPE_CHART,
): number {
  checkDefenders(defenderTypes);
  let bp = BP;
  for (const defender of defenderTypes) {
    bp = Math.floor((bp * typeCellBp(attackType, defender, chart)) / BP);
  }
  const high = toBp(chart.multipliers.dualCapHigh);
  const low = toBp(chart.multipliers.dualCapLow);
  return Math.min(high, Math.max(low, bp));
}

/** Effectiveness as a plain multiplier (x2 = 2, double weakness capped at 3, double resistance floored at 0.33). */
export function effectiveness(
  attackType: AttackTypeId,
  defenderTypes: readonly DefenderTypeId[],
  chart: TypeChart = TYPE_CHART,
): number {
  return effectivenessBp(attackType, defenderTypes, chart) / BP;
}

/** Display info (name and colour) for any type id, including Plain and Blight. */
export function typeDisplay(
  id: AnyTypeId,
  chart: TypeChart = TYPE_CHART,
): { id: AnyTypeId; name: string; colour: string } {
  if (id === "plain" || id === "blight") {
    const extra = chart[id];
    return { id, name: extra.name, colour: extra.colour };
  }
  const info = chart.types[id];
  return { id, name: info.name, colour: info.colour };
}

/** True when a creature of these types ignores the given status (signature-status immunity). */
export function isImmuneToStatus(
  types: readonly TypeId[],
  status: SignatureStatusId,
  chart: TypeChart = TYPE_CHART,
): boolean {
  return types.some((t) => chart.types[t].statusImmunities.includes(status));
}
