import { type AttackTypeId, BP, type TypeId } from "../../type-chart";
import type { BiomeId } from "../../types";
import { type PhaseId, phaseAt } from "../../world/clock";
import type { WorldPulse } from "../../world/pulse";
import { weatherAt } from "../../world/weather";
import type { BattleWeatherId, TerrainId } from "./techniques";

// Battle field rules (ADR-0115, creature-depth 7.5 / 7.6): ambient weather
// from the living world, technique weather, den homeground terrain and the
// fixed battle weather and terrain tables. Pure and data-driven where the
// design gives numbers; status interactions live in data/statuses.json.

export interface BattleFieldV2 {
  biome: BiomeId;
  /** World weather id at the den's site (from the World Pulse). */
  weather: string;
  phase: PhaseId;
  homeground?: BiomeId;
}

export interface AmbientWeather {
  id: BattleWeatherId;
  /** Overrides the weather's boosted type (Gold Rain boosts Gilt, not Crystal). */
  boostType?: TypeId;
}

/** World weathers map to battle weathers (design 7.5). */
export const AMBIENT_WEATHER_MAP: Readonly<Record<string, AmbientWeather>> = {
  drizzle: { id: "drizzle" },
  downpour: { id: "drizzle" },
  swell: { id: "drizzle" },
  damp: { id: "drizzle" },
  thunderhead: { id: "thunderhead" },
  "canopy-storm": { id: "thunderhead" },
  humid: { id: "swelter" },
  bustle: { id: "swelter" },
  snow: { id: "snow" },
  gale: { id: "gusts" },
  riptide: { id: "gusts" },
  mist: { id: "haze" },
  haze: { id: "haze" },
  echo: { id: "haze" },
  glowfall: { id: "shimmer" },
  aurora: { id: "shimmer" },
  "gold-rain": { id: "shimmer", boostType: "gilt" },
  clear: { id: "clear" },
  calm: { id: "clear" },
  still: { id: "clear" },
  bloom: { id: "clear" },
};

/** The battle weather a world weather id maps to (unknown ids read as clear). */
export function ambientWeatherFor(worldWeather: string): AmbientWeather {
  return AMBIENT_WEATHER_MAP[worldWeather] ?? { id: "clear" };
}

export interface WeatherRule {
  boostType?: TypeId;
  weakType?: TypeId;
}

/** Damage types each battle weather raises and lowers (design 7.5). */
export const WEATHER_RULES: Readonly<Record<BattleWeatherId, WeatherRule>> = {
  drizzle: { boostType: "tide", weakType: "ember" },
  thunderhead: { boostType: "storm" },
  swelter: { boostType: "ember", weakType: "frost" },
  snow: { boostType: "frost" },
  gusts: { boostType: "gale" },
  haze: { boostType: "mind" },
  shimmer: { boostType: "crystal" },
  clear: {},
};

/** Ambient weather is mild (±10%); technique weather is strong (±30%). */
export const WEATHER_PCT = { ambient: 10, technique: 30 } as const;

export function weatherDamageBp(
  weatherId: BattleWeatherId,
  boostType: TypeId | undefined,
  attackType: AttackTypeId,
  strength: "ambient" | "technique",
): number {
  const rule = WEATHER_RULES[weatherId];
  const boosted = boostType ?? rule.boostType;
  const pct = strength === "ambient" ? WEATHER_PCT.ambient : WEATHER_PCT.technique;
  if (boosted !== undefined && attackType === boosted) {
    return BP + pct * 100;
  }
  if (rule.weakType !== undefined && attackType === rule.weakType) {
    return BP - pct * 100;
  }
  return BP;
}

/** Each biome's homeground terrain (design 7.6). */
export const BIOME_TERRAIN: Readonly<Record<BiomeId, TerrainId>> = {
  swamp: "mirefield",
  bazaar: "gilded-floor",
  caverns: "glowcave",
  reef: "tidepool",
  jungle: "overgrowth",
  highlands: "windswept",
};

export interface TerrainRule {
  boostTypes: readonly TypeId[];
  /** Boost of the technique version (5 turns). */
  techniquePct: number;
  /** Mild homeground boost. */
  ambientPct: number;
}

export const TERRAIN_RULES: Readonly<Record<TerrainId, TerrainRule>> = {
  mirefield: { boostTypes: ["mire"], techniquePct: 30, ambientPct: 10 },
  "gilded-floor": { boostTypes: ["gilt"], techniquePct: 30, ambientPct: 10 },
  glowcave: { boostTypes: ["crystal", "circuit"], techniquePct: 20, ambientPct: 10 },
  tidepool: { boostTypes: ["tide"], techniquePct: 30, ambientPct: 10 },
  overgrowth: { boostTypes: ["verdant"], techniquePct: 30, ambientPct: 10 },
  windswept: { boostTypes: ["gale"], techniquePct: 30, ambientPct: 10 },
};

export function terrainDamageBp(
  terrainId: TerrainId,
  attackType: AttackTypeId,
  homeground: boolean,
): number {
  const rule = TERRAIN_RULES[terrainId];
  if (!(rule.boostTypes as readonly string[]).includes(attackType)) {
    return BP;
  }
  return BP + (homeground ? rule.ambientPct : rule.techniquePct) * 100;
}

/** Terrain side effects beyond damage (design 7.6). */
export const TERRAIN_EFFECTS = {
  glowcaveAccuracyBp: 11_000,
  overgrowthHealDivisor: 16,
  tidepoolHealDivisor: 16,
  mirefieldEntryStage: { stat: "wits", delta: -1 },
  mirefieldEntryImmunityType: "mire",
  windsweptStatusImmunity: { type: "frost", status: "buffeted" },
  gildedFloorBlockedStatus: "tarnished",
} as const;

/** Builds the v2 field input for a den fight from the World Pulse and clock. */
export function battleFieldFromWorld(
  pulse: WorldPulse,
  biome: BiomeId,
  nowMs: number,
): BattleFieldV2 {
  return {
    biome,
    weather: weatherAt(pulse, biome).id,
    phase: phaseAt(biome, nowMs).phase,
    homeground: biome,
  };
}
