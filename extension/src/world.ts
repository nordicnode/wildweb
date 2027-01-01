import {
  BIOMES,
  type BiomeId,
  CONTINENTS,
  type EventBanner,
  eventBanner,
  forecastBiome,
  PHASES,
  type PhaseId,
  parseBustleRegions,
  parsePulse,
  phaseAt,
  phasesAt,
  type WeatherDef,
  type WeatherIcon,
  WORLD_BIOMES,
  WORLD_EVENT_CREDITS,
  type WorldPulse,
  weatherAt,
  worldHour,
} from "@wildweb/shared";
import { PHASE_ART, WEATHER_ART } from "./art";
import type { KeyValueStore } from "./session";

// The living world on the device (ADR-0034). The current World Pulse comes from
// the public `GET /world` (no URL, no token) and is cached in
// chrome.storage.local for its hour. The biome clock needs nothing from the
// server; weather needs the pulse. This module is DOM-free so it is testable.

export const WORLD_PULSE_KEY = "wildweb.worldPulse";
/** Curated credit line for the About panel (E1, ADR-0122). */
export const EVENT_CREDITS = WORLD_EVENT_CREDITS;
/** After a fetch that did not give this hour's pulse, wait this long before asking again. */
export const WORLD_RETRY_MS = 60 * 1000;

export interface StoredPulse {
  pulse: WorldPulse | null;
  /** When the last fetch was attempted (successful or not). */
  attemptedAt: number;
  /** Daily region bustle from GET /world (ADR-0120); absent from older servers. */
  regions?: unknown;
}

export async function readStoredPulse(store: KeyValueStore): Promise<StoredPulse | null> {
  const value = (await store.get(WORLD_PULSE_KEY)) as Partial<StoredPulse> | undefined | null;
  if (typeof value !== "object" || value === null || typeof value.attemptedAt !== "number") {
    return null;
  }
  const stored: StoredPulse = { pulse: parsePulse(value.pulse), attemptedAt: value.attemptedAt };
  if (parseBustleRegions(value.regions) !== null) {
    stored.regions = value.regions;
  }
  return stored;
}

/** The pulse if it belongs to the hour of `nowMs`; spawns and weather only use the current hour's. */
export function currentPulse(
  pulse: WorldPulse | null | undefined,
  nowMs: number,
): WorldPulse | null {
  return pulse && pulse.hour === worldHour(nowMs) ? pulse : null;
}

/**
 * This hour's pulse: from the cache when it has it, otherwise fetched (at most
 * once a minute while the server has not published this hour's pulse yet).
 * Never throws; null when the world is not reachable or not ready.
 */
export async function loadWorldPulse(options: {
  store: KeyValueStore;
  fetchWorld: () => Promise<{ pulse: unknown; regions?: unknown }>;
  now: () => number;
}): Promise<WorldPulse | null> {
  const stored = await readStoredPulse(options.store);
  const nowMs = options.now();
  const cached = currentPulse(stored?.pulse, nowMs);
  if (cached) {
    return cached;
  }
  if (stored && nowMs - stored.attemptedAt >= 0 && nowMs - stored.attemptedAt < WORLD_RETRY_MS) {
    return null;
  }
  let pulse: WorldPulse | null = stored?.pulse ?? null;
  let regions = stored?.regions;
  try {
    const response = await options.fetchWorld();
    pulse = parsePulse(response.pulse) ?? pulse;
    if (response.regions !== undefined) {
      regions = parseBustleRegions(response.regions) !== null ? response.regions : undefined;
    }
  } catch {
    // Keep what we had; the retry delay stops a failing API from being hammered.
  }
  const next: StoredPulse = { pulse, attemptedAt: nowMs };
  if (regions !== undefined) {
    next.regions = regions;
  }
  await options.store.set(WORLD_PULSE_KEY, next);
  return currentPulse(pulse, nowMs);
}

function formatIn(ms: number): string {
  const minutes = Math.max(1, Math.ceil(ms / 60_000));
  if (minutes < 60) {
    return `${minutes} min`;
  }
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest === 0 ? `${hours} h` : `${hours} h ${rest} min`;
}

export interface WeatherView {
  id: string;
  name: string;
  icon: string;
  signature: boolean;
  /** Shown for signature weather. */
  description: string | null;
}

export interface SkyView {
  phase: PhaseId;
  phaseName: string;
  phaseIcon: string;
  /** e.g. "Dusk in the Caverns". */
  title: string;
  /** e.g. "Night falls in 23 min". */
  nextNote: string;
  /** Null while this hour's pulse is not known. */
  weather: WeatherView | null;
}

function weatherView(weather: WeatherDef): WeatherView {
  return {
    id: weather.id,
    name: weather.name,
    icon: WEATHER_ART[weather.icon],
    signature: weather.signature,
    description: weather.signature ? weather.description : null,
  };
}

/** Time of day and weather for the site card. */
export function skyView(biome: BiomeId, nowMs: number, pulse: WorldPulse | null): SkyView {
  const info = phaseAt(biome, nowMs);
  const phaseName = PHASES[info.phase].name;
  const nextName = PHASES[info.next].name;
  const live = currentPulse(pulse, nowMs);
  return {
    phase: info.phase,
    phaseName,
    phaseIcon: PHASE_ART[info.phase],
    title: `${phaseName} in the ${BIOMES[biome].name}`,
    nextNote:
      info.next === "night"
        ? `Night falls in ${formatIn(info.endsAt - nowMs)}`
        : `${nextName} in ${formatIn(info.endsAt - nowMs)}`,
    weather: live ? weatherView(weatherAt(live, biome)) : null,
  };
}

export interface ContinentSky {
  biome: BiomeId;
  name: string;
  phase: PhaseId;
  phaseName: string;
  phaseIcon: string;
  weather: WeatherView | null;
  weatherIcon: WeatherIcon | null;
  /** Where the Hub draws the glyphs, in tiles: the continent's upper-right. */
  glyphX: number;
  glyphY: number;
}

/** Every continent's phase and weather for the Hub map and its legend. */
export function continentSkies(nowMs: number, pulse: WorldPulse | null): ContinentSky[] {
  const phases = phasesAt(nowMs);
  const live = currentPulse(pulse, nowMs);
  return WORLD_BIOMES.map((biome) => {
    const continent = CONTINENTS[biome];
    const weather = live ? weatherAt(live, biome) : null;
    return {
      biome,
      name: BIOMES[biome].name,
      phase: phases[biome],
      phaseName: PHASES[phases[biome]].name,
      phaseIcon: PHASE_ART[phases[biome]],
      weather: weather ? weatherView(weather) : null,
      weatherIcon: weather?.icon ?? null,
      glyphX: continent.cx + Math.round(continent.rx * 0.55),
      glyphY: continent.cy - Math.round(continent.ry * 0.7),
    };
  });
}

/** The real-world event banner for the side panel and Hub (active pulse event or announced calendar event). */
export function eventBannerFor(nowMs: number, pulse: WorldPulse | null): EventBanner | null {
  return eventBanner(nowMs, currentPulse(pulse, nowMs));
}

/** One line per continent for the Hub legend. */
export function skyLegendLine(sky: ContinentSky): string {
  return sky.weather
    ? `${sky.name} · ${sky.phaseName} · ${sky.weather.name}`
    : `${sky.name} · ${sky.phaseName}`;
}

export interface ForecastBlockView {
  block: number;
  /** First hour index of the block. */
  startHour: number;
  name: string;
  weather: WeatherView;
  /** Plain words for when the block starts, e.g. "in 2 h". */
  when: string;
}

export interface ForecastView {
  biome: BiomeId;
  name: string;
  /** The weather right now, null while this hour's pulse is not known. */
  now: WeatherView | null;
  /** The next two weather blocks, in order (ADR-0220). */
  next: ForecastBlockView[];
}

function forecastWhen(currentHour: number, startHour: number): string {
  const hours = Math.max(1, startHour - currentHour);
  return hours === 1 ? "in 1 h" : `in ${hours} h`;
}

/** The forecast ribbon data for every continent: now plus the next two weather blocks. */
export function forecastRibbon(nowMs: number, pulse: WorldPulse | null): ForecastView[] {
  const live = currentPulse(pulse, nowMs);
  const hour = worldHour(nowMs);
  return WORLD_BIOMES.map((biome) => {
    if (!live) {
      return { biome, name: BIOMES[biome].name, now: null, next: [] };
    }
    const forecast = forecastBiome(live, biome);
    return {
      biome,
      name: BIOMES[biome].name,
      now: weatherView(forecast.current.weather),
      next: forecast.next.map((block) => ({
        block: block.block,
        startHour: block.startHour,
        name: block.weather.name,
        weather: weatherView(block.weather),
        when: forecastWhen(hour, block.startHour),
      })),
    };
  });
}

/** One plain-words line for a continent, e.g. "Highlands: Mist now, then Rain in 1 h". */
export function forecastLine(view: ForecastView): string {
  if (!view.now) {
    return `${view.name}: weather shows once this hour's update arrives.`;
  }
  const rest = view.next.map((block) => `${block.name} ${block.when}`);
  return rest.length > 0
    ? `${view.name}: ${view.now.name} now, then ${rest.join(", then ")}`
    : `${view.name}: ${view.now.name} now`;
}
