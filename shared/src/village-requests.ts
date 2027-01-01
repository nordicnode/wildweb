import requestsJson from "../../data/village-requests.json";
import { BIOME_IDS } from "./constants";
import { speciesName } from "./creature-species";
import { biomeForageMaterials, isMaterialId, type MaterialId, materialName } from "./materials";
import { createRng } from "./rng";
import type { BiomeId, SpeciesId } from "./types";
import { type Village, villageFor, villageSeed } from "./village";

// Village requests (living villages, reasons.md slice 2, ADR-0537): one request
// per village per UTC day, derived from the day's pulse seed and the den key
// alone. Three families — a delivery (materials sink), show a creature and
// catch the village patron — and every reward is below Trader value so a
// request is a reason to pass by, not a Shells faucet. The request id, the
// village name and the creatures all come from the den key; nothing here reads
// or returns a domain (ADR-0043).

export type VillageRequestKind = "delivery" | "show" | "catch";

export const REQUEST_KINDS: readonly VillageRequestKind[] = ["delivery", "show", "catch"];

export const VILLAGE_REQUEST_CAPS = parseCaps(requestsJson.caps);

export const VILLAGE_REQUEST_RENOWN = requestsJson.renown;

interface RequestTemplate {
  id: VillageRequestKind;
  weight: number;
  quantity?: number;
  bonus?: number;
  shellsMin: number;
  shellsMax: number;
  templates: readonly string[];
}

function parseCaps(raw: unknown): {
  perDay: number;
  perVillagePerDay: number;
  donationShellsPerDay: number;
} {
  const caps = raw as Record<string, unknown>;
  const perDay = Number(caps.perDay);
  const perVillagePerDay = Number(caps.perVillagePerDay);
  const donationShellsPerDay = Number(caps.donationShellsPerDay);
  if (
    !Number.isInteger(perDay) ||
    perDay < 1 ||
    !Number.isInteger(perVillagePerDay) ||
    perVillagePerDay < 1 ||
    !Number.isInteger(donationShellsPerDay) ||
    donationShellsPerDay < 1
  ) {
    throw new RangeError("data/village-requests.json: caps must be positive integers");
  }
  return { perDay, perVillagePerDay, donationShellsPerDay };
}

const TEMPLATES: readonly RequestTemplate[] = (requestsJson.families as RequestTemplate[]).map(
  (family) => ({
    ...family,
    templates: family.templates.map(String),
  }),
);

interface VillageRequestBase {
  /** Stable id for today: day seed prefix + village token + kind (never a domain). */
  id: string;
  villageId: string;
  villageName: string;
  biome: BiomeId;
  /** Plain words for the player. */
  line: string;
  /** Shells paid on claim, below Trader value (economy gate, ADR-0537). */
  shells: number;
  /** Season Renown paid on claim (within the daily cap). */
  renown: number;
}

export interface DeliveryRequest extends VillageRequestBase {
  kind: "delivery";
  /** The material the village wants (usually from another biome). */
  material: MaterialId;
  materialCount: number;
  /** One of the village's own specialities comes back with the reward. */
  bonusMaterial: MaterialId;
}

export interface ShowRequest extends VillageRequestBase {
  kind: "show";
  speciesId: SpeciesId;
}

export interface CatchRequest extends VillageRequestBase {
  kind: "catch";
  speciesId: SpeciesId;
}

export type VillageRequest = DeliveryRequest | ShowRequest | CatchRequest;

function pickFamily(rng: ReturnType<typeof createRng>): RequestTemplate {
  const total = TEMPLATES.reduce((sum, family) => sum + family.weight, 0);
  let roll = rng.nextFloat() * total;
  for (const family of TEMPLATES) {
    roll -= family.weight;
    if (roll < 0) {
      return family;
    }
  }
  const last = TEMPLATES[TEMPLATES.length - 1];
  if (!last) {
    throw new RangeError("data/village-requests.json: no families");
  }
  return last;
}

function wantedMaterial(
  rng: ReturnType<typeof createRng>,
  village: Village,
  biome: BiomeId,
): MaterialId {
  const elsewhere = BIOME_IDS.filter((other) => other !== biome);
  // 70% another biome so delivery players carry goods along the trade roads.
  const source =
    rng.nextFloat() < 0.7 && elsewhere.length > 0
      ? (elsewhere[rng.nextInt(0, elsewhere.length)] as BiomeId)
      : biome;
  const pool = biomeForageMaterials(source).map((item) => item.id);
  const pick = pool[rng.nextInt(0, pool.length)];
  if (!isMaterialId(pick)) {
    return village.speciality;
  }
  return pick;
}

function fillTemplate(
  line: string,
  values: { village: string; material?: string; species?: string; quantity?: number },
): string {
  return line
    .replaceAll("{village}", values.village)
    .replaceAll("{material}", values.material ?? "")
    .replaceAll("{species}", values.species ?? "")
    .replaceAll("{quantity}", String(values.quantity ?? 1));
}

/**
 * Today's request for a village. Pure: the same day seed, den key and biome give
 * the same request on the device and on the Worker, and no step reads a domain.
 */
export function requestFor(daySeed: string, denKey: string, biome: BiomeId): VillageRequest {
  const village = villageFor(denKey, biome);
  const rng = createRng(`wildweb:village-request:v1:${daySeed}:${villageSeed(denKey)}`);
  const family = pickFamily(rng);
  const shells = rng.nextInt(family.shellsMin, family.shellsMax + 1);
  const line = family.templates[rng.nextInt(0, family.templates.length)] ?? "";
  const id = `${daySeed.slice(0, 8)}-${village.id.slice(0, 8)}-${family.id}`;
  const base: VillageRequestBase = {
    id,
    villageId: village.id,
    villageName: village.name,
    biome,
    line: "",
    shells,
    renown: VILLAGE_REQUEST_RENOWN,
  };
  if (family.id === "delivery") {
    const material = wantedMaterial(rng, village, biome);
    const quantity = Math.max(1, family.quantity ?? 2);
    return {
      ...base,
      kind: "delivery",
      material,
      materialCount: quantity,
      bonusMaterial: village.speciality,
      line: fillTemplate(line, {
        village: village.name,
        material: materialName(material),
        quantity,
      }),
    };
  }
  const speciesId = village.patron;
  return {
    ...base,
    kind: family.id,
    speciesId,
    line: fillTemplate(line, { village: village.name, species: speciesName(speciesId) }),
  };
}

export function isVillageRequestKind(value: unknown): value is VillageRequestKind {
  return typeof value === "string" && (REQUEST_KINDS as readonly string[]).includes(value);
}
