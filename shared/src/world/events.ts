import copyJson from "../../../data/events/copy.json";
import type { RarityTier, SpawnModifiers } from "../encounter";
import type { BiomeId } from "../types";
import { WORLD_BIOMES } from "../worldmap";
import type { PhaseId } from "./clock";
import { HOUR_MS } from "./clock";

// Real-world events (E1, ADR-0122). The server folds curated calendar events and
// a few numbers-only public feeds into public.world_events; world_tick() copies
// the active rows into pulse.state.events, so weather, spawns and catch checks
// are pure functions of the stored pulse. Copy comes only from
// data/events/copy.json (copy_key); feed text is never shown or stored.

export const EVENT_CATEGORIES = ["sky", "starfall", "aurora", "festival", "eclipse"] as const;
export type WorldEventCategory = (typeof EVENT_CATEGORIES)[number];

export const EVENT_SOURCES = ["sky", "imo", "noaa-swpc", "festival"] as const;
export type WorldEventSource = (typeof EVENT_SOURCES)[number];

export const EVENT_AMBIENTS = ["aurora", "falling-stars", "lanterns", "eclipse"] as const;
export type WorldEventAmbient = (typeof EVENT_AMBIENTS)[number];

export const EVENT_WEATHER_IDS = ["eclipse"] as const;
export type EventWeatherId = (typeof EVENT_WEATHER_IDS)[number];

export const WORLD_EVENT_CREDITS =
  "World events use the sky calendar and curated festival dates, meteor shower peaks credited to Source: IMO – imo.net, and NOAA SWPC planetary K-index data (public domain; not endorsed by NOAA).";

export interface WorldEventEffect {
  /** Weather forced in every biome (string) or in named biomes. */
  weather?: string | Partial<Record<BiomeId, string>>;
  /** Signature-weather chance multipliers per biome and weather id. */
  weatherBoost?: Partial<Record<BiomeId, Partial<Record<string, number>>>>;
  /** Spawn multipliers applied for the whole event. */
  spawn?: SpawnModifiers;
  /** Spawn multipliers applied only in biomes whose web clock says night. */
  nightSpawn?: SpawnModifiers;
  /** Counter tag for event quests; defaults to the category. */
  tag?: string;
  /** Material id hint (e.g. Starshard on Starfall nights). */
  material?: string;
  /** Ambient effect hook for the client (Hark's layer draws these). */
  ambient?: WorldEventAmbient;
  /** Hours before the start that the banner announces the event. */
  announceHours?: number;
  /** Chance (0..1) that a catch during this event grants the Titanborn variant. */
  titanbornOdds?: number;
  /** Banner ordering; higher wins. */
  priority?: number;
}

export interface WorldEventRecord {
  id: string;
  kind: "real";
  category: WorldEventCategory;
  source: WorldEventSource;
  /** UTC epoch ms. */
  startsAt: number;
  endsAt: number;
  biome: BiomeId | null;
  intensity: number;
  effect: WorldEventEffect;
  copyKey: string;
}

export interface EventCopy {
  title: string;
  banner: string;
  rumour: string | null;
}

const ID_RE = /^[a-z0-9-]{2,64}$/;
const TAG_RE = /^[a-z0-9-]{2,32}$/;
const WEATHER_RE = /^[a-z0-9-]{2,24}$/;
const COPY_KEY_RE = /^[a-z0-9-]{2,60}$/;
const BIOME_SET = new Set<string>(WORLD_BIOMES);
const CATEGORY_SET = new Set<string>(EVENT_CATEGORIES);
const SOURCE_SET = new Set<string>(EVENT_SOURCES);
const AMBIENT_SET = new Set<string>(EVENT_AMBIENTS);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function positive(value: unknown, max: number): value is number {
  return isFiniteNumber(value) && value > 0 && value <= max;
}

function parseSpawnModifiers(raw: unknown): SpawnModifiers | null {
  if (!isRecord(raw)) {
    return null;
  }
  const out: SpawnModifiers = {};
  if (raw.chance !== undefined) {
    if (!positive(raw.chance, 10)) {
      return null;
    }
    out.chance = raw.chance;
  }
  if (raw.tiers !== undefined) {
    if (!isRecord(raw.tiers)) {
      return null;
    }
    const tiers: Partial<Record<RarityTier, number>> = {};
    for (const [key, value] of Object.entries(raw.tiers)) {
      if (key !== "common" && key !== "uncommon" && key !== "rare") {
        return null;
      }
      if (!positive(value, 10)) {
        return null;
      }
      tiers[key] = value;
    }
    if (Object.keys(tiers).length > 0) {
      out.tiers = tiers;
    }
  }
  if (raw.species !== undefined) {
    if (!isRecord(raw.species)) {
      return null;
    }
    const species: Partial<Record<string, number>> = {};
    for (const [key, value] of Object.entries(raw.species)) {
      if (!ID_RE.test(key) || !positive(value, 10)) {
        return null;
      }
      species[key] = value;
    }
    if (Object.keys(species).length > 0) {
      out.species = species as NonNullable<SpawnModifiers["species"]>;
    }
  }
  return out;
}

function parseWeatherMap(raw: unknown): string | Partial<Record<BiomeId, string>> | null {
  if (typeof raw === "string") {
    return WEATHER_RE.test(raw) ? raw : null;
  }
  if (!isRecord(raw)) {
    return null;
  }
  const out: Partial<Record<BiomeId, string>> = {};
  for (const [biome, value] of Object.entries(raw)) {
    if (!BIOME_SET.has(biome) || typeof value !== "string" || !WEATHER_RE.test(value)) {
      return null;
    }
    out[biome as BiomeId] = value;
  }
  return out;
}

function parseWeatherBoost(
  raw: unknown,
): Partial<Record<BiomeId, Partial<Record<string, number>>>> | null {
  if (!isRecord(raw)) {
    return null;
  }
  const out: Partial<Record<BiomeId, Partial<Record<string, number>>>> = {};
  for (const [biome, value] of Object.entries(raw)) {
    if (!BIOME_SET.has(biome) || !isRecord(value)) {
      return null;
    }
    const boost: Partial<Record<string, number>> = {};
    for (const [weather, multiplier] of Object.entries(value)) {
      if (!WEATHER_RE.test(weather) || !positive(multiplier, 10)) {
        return null;
      }
      boost[weather] = multiplier;
    }
    out[biome as BiomeId] = boost;
  }
  return out;
}

/** Validates one event's effect; unknown fields are dropped. */
export function parseWorldEventEffect(raw: unknown): WorldEventEffect | null {
  if (!isRecord(raw)) {
    return null;
  }
  const out: WorldEventEffect = {};
  if (raw.weather !== undefined) {
    const weather = parseWeatherMap(raw.weather);
    if (!weather) {
      return null;
    }
    out.weather = weather;
  }
  if (raw.weatherBoost !== undefined) {
    const boost = parseWeatherBoost(raw.weatherBoost);
    if (!boost) {
      return null;
    }
    out.weatherBoost = boost;
  }
  if (raw.spawn !== undefined) {
    const spawn = parseSpawnModifiers(raw.spawn);
    if (!spawn) {
      return null;
    }
    out.spawn = spawn;
  }
  if (raw.nightSpawn !== undefined) {
    const spawn = parseSpawnModifiers(raw.nightSpawn);
    if (!spawn) {
      return null;
    }
    out.nightSpawn = spawn;
  }
  if (raw.tag !== undefined) {
    if (typeof raw.tag !== "string" || !TAG_RE.test(raw.tag)) {
      return null;
    }
    out.tag = raw.tag;
  }
  if (raw.material !== undefined) {
    if (typeof raw.material !== "string" || !ID_RE.test(raw.material)) {
      return null;
    }
    out.material = raw.material;
  }
  if (raw.ambient !== undefined) {
    if (typeof raw.ambient !== "string" || !AMBIENT_SET.has(raw.ambient)) {
      return null;
    }
    out.ambient = raw.ambient as WorldEventAmbient;
  }
  if (raw.announceHours !== undefined) {
    if (!isFiniteNumber(raw.announceHours) || raw.announceHours < 0 || raw.announceHours > 168) {
      return null;
    }
    out.announceHours = raw.announceHours;
  }
  if (raw.titanbornOdds !== undefined) {
    if (!isFiniteNumber(raw.titanbornOdds) || raw.titanbornOdds < 0 || raw.titanbornOdds > 1) {
      return null;
    }
    out.titanbornOdds = raw.titanbornOdds;
  }
  if (raw.priority !== undefined) {
    if (!isFiniteNumber(raw.priority) || raw.priority < 0 || raw.priority > 100) {
      return null;
    }
    out.priority = raw.priority;
  }
  return out;
}

/** Validates a world event from a feed, the database or the pulse; malformed is null. */
export function parseWorldEventRecord(raw: unknown): WorldEventRecord | null {
  if (!isRecord(raw) || raw.kind !== "real") {
    return null;
  }
  const id = raw.id;
  const category = raw.category;
  const source = raw.source;
  const startsAt = raw.startsAt;
  const endsAt = raw.endsAt;
  const biome = raw.biome;
  const intensity = raw.intensity;
  const copyKey = raw.copyKey;
  if (typeof id !== "string" || !ID_RE.test(id)) {
    return null;
  }
  if (typeof category !== "string" || !CATEGORY_SET.has(category)) {
    return null;
  }
  if (typeof source !== "string" || !SOURCE_SET.has(source)) {
    return null;
  }
  if (
    typeof startsAt !== "number" ||
    typeof endsAt !== "number" ||
    !Number.isSafeInteger(startsAt) ||
    !Number.isSafeInteger(endsAt) ||
    endsAt <= startsAt
  ) {
    return null;
  }
  if (biome !== null && (typeof biome !== "string" || !BIOME_SET.has(biome))) {
    return null;
  }
  if (
    typeof intensity !== "number" ||
    !Number.isSafeInteger(intensity) ||
    intensity < 1 ||
    intensity > 5
  ) {
    return null;
  }
  if (typeof copyKey !== "string" || !COPY_KEY_RE.test(copyKey)) {
    return null;
  }
  const effect = parseWorldEventEffect(raw.effect);
  if (!effect) {
    return null;
  }
  return {
    id,
    kind: "real",
    category: category as WorldEventCategory,
    source: source as WorldEventSource,
    startsAt,
    endsAt,
    biome: biome as BiomeId | null,
    intensity,
    effect,
    copyKey,
  };
}

/** At most this many events ride in one pulse. */
export const MAX_PULSE_EVENTS = 16;

/** Validates the pulse's events array; malformed entries are dropped. */
export function parsePulseEvents(raw: unknown): WorldEventRecord[] | null {
  if (raw === undefined) {
    return null;
  }
  if (!Array.isArray(raw)) {
    return null;
  }
  const out: WorldEventRecord[] = [];
  const seen = new Set<string>();
  for (const entry of raw) {
    const event = parseWorldEventRecord(entry);
    if (event && !seen.has(event.id)) {
      seen.add(event.id);
      out.push(event);
      if (out.length >= MAX_PULSE_EVENTS) {
        break;
      }
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Curated copy

export function parseEventCopy(raw: unknown): Record<string, EventCopy> {
  if (!isRecord(raw) || raw.version !== 1 || !isRecord(raw.events)) {
    throw new Error("data/events/copy.json: version must be 1 with an events map");
  }
  const out: Record<string, EventCopy> = {};
  for (const [key, value] of Object.entries(raw.events)) {
    if (!COPY_KEY_RE.test(key)) {
      throw new Error(`data/events/copy.json: bad copy key ${key}`);
    }
    if (!isRecord(value)) {
      throw new Error(`data/events/copy.json ${key}: not an object`);
    }
    const title = value.title;
    const banner = value.banner;
    const rumour = value.rumour;
    if (typeof title !== "string" || title.length < 2 || title.length > 60) {
      throw new Error(`data/events/copy.json ${key}: title must be 2-60 characters`);
    }
    if (typeof banner !== "string" || banner.length < 5 || banner.length > 200) {
      throw new Error(`data/events/copy.json ${key}: banner must be 5-200 characters`);
    }
    if (rumour !== undefined && (typeof rumour !== "string" || rumour.length > 240)) {
      throw new Error(`data/events/copy.json ${key}: bad rumour`);
    }
    out[key] = {
      title,
      banner,
      ...(typeof rumour === "string" && rumour.length > 0 ? { rumour } : { rumour: null }),
    };
  }
  return out;
}

export const EVENT_COPY: Readonly<Record<string, EventCopy>> = parseEventCopy(copyJson);

export function eventCopy(copyKey: string): EventCopy | null {
  return EVENT_COPY[copyKey] ?? null;
}

// ---------------------------------------------------------------------------
// Pulse effect helpers (weather, spawns, quest tags)

function activeAt(event: WorldEventRecord, nowMs: number): boolean {
  return event.startsAt <= nowMs && event.endsAt > nowMs;
}

/** Events active at `nowMs`, highest priority first (deterministic). */
export function activeEventsAt(
  events: readonly WorldEventRecord[] | undefined,
  nowMs: number,
): WorldEventRecord[] {
  return (events ?? [])
    .filter((event) => activeAt(event, nowMs))
    .sort(
      (a, b) =>
        eventPriority(b) - eventPriority(a) || a.startsAt - b.startsAt || a.id.localeCompare(b.id),
    );
}

export function eventPriority(event: WorldEventRecord): number {
  if (event.effect.priority !== undefined) {
    return event.effect.priority;
  }
  switch (event.category) {
    case "eclipse":
      return 10;
    case "festival":
      return 9;
    case "starfall":
      return 8;
    case "aurora":
      return 7;
    case "sky":
      return 1;
  }
}

export function eventAppliesToBiome(
  event: WorldEventRecord,
  biome: BiomeId | null | undefined,
): boolean {
  return event.biome === null || biome === undefined || biome === null || event.biome === biome;
}

/** Forced weather id for a biome from the pulse events, if any. */
export function eventWeatherId(
  events: readonly WorldEventRecord[] | undefined,
  biome: BiomeId,
): string | null {
  let best: { id: string; priority: number; intensity: number } | null = null;
  for (const event of events ?? []) {
    const weather = event.effect.weather;
    const id =
      typeof weather === "string"
        ? eventAppliesToBiome(event, biome)
          ? weather
          : undefined
        : weather && typeof weather === "object"
          ? weather[biome]
          : undefined;
    if (!id) {
      continue;
    }
    const priority = eventPriority(event);
    if (
      !best ||
      priority > best.priority ||
      (priority === best.priority && event.intensity > best.intensity)
    ) {
      best = { id, priority, intensity: event.intensity };
    }
  }
  return best?.id ?? null;
}

/** Signature-weather chance multipliers from the pulse events for a biome. */
export function eventWeatherBoosts(
  events: readonly WorldEventRecord[] | undefined,
  biome: BiomeId,
): Record<string, number> {
  const out: Record<string, number> = {};
  for (const event of events ?? []) {
    const boosts = event.effect.weatherBoost?.[biome];
    if (!boosts) {
      continue;
    }
    for (const [weather, multiplier] of Object.entries(boosts)) {
      if (typeof multiplier !== "number" || !Number.isFinite(multiplier)) {
        continue;
      }
      out[weather] = Math.min(10, (out[weather] ?? 1) * multiplier);
    }
  }
  return out;
}

function mergeModifiersInto(out: SpawnModifiers, mods: SpawnModifiers): void {
  if (mods.chance !== undefined) {
    out.chance = (out.chance ?? 1) * mods.chance;
  }
  for (const [tier, value] of Object.entries(mods.tiers ?? {})) {
    out.tiers ??= {};
    const key = tier as RarityTier;
    out.tiers[key] = (out.tiers[key] ?? 1) * (value ?? 1);
  }
  for (const [species, value] of Object.entries(mods.species ?? {})) {
    out.species ??= {};
    const key = species as keyof NonNullable<SpawnModifiers["species"]>;
    out.species[key] = (out.species[key] ?? 1) * (value ?? 1);
  }
}

/** Spawn multipliers from active events for a biome and phase. */
export function eventSpawnModifiers(
  events: readonly WorldEventRecord[] | undefined,
  biome: BiomeId,
  phase: PhaseId,
): SpawnModifiers {
  const out: SpawnModifiers = {};
  for (const event of events ?? []) {
    if (!eventAppliesToBiome(event, biome)) {
      continue;
    }
    if (event.effect.spawn) {
      mergeModifiersInto(out, event.effect.spawn);
    }
    if (phase === "night" && event.effect.nightSpawn) {
      mergeModifiersInto(out, event.effect.nightSpawn);
    }
  }
  return out;
}

/** Counter tags for a catch in `biome` while events are active. */
export function eventTagsFor(
  events: readonly WorldEventRecord[] | undefined,
  biome: BiomeId | null,
): string[] {
  const out: string[] = [];
  for (const event of events ?? []) {
    if (!eventAppliesToBiome(event, biome)) {
      continue;
    }
    const tag = event.effect.tag ?? event.category;
    if (TAG_RE.test(tag) && !out.includes(tag)) {
      out.push(tag);
    }
  }
  return out;
}

/** Event condition tags active anywhere (for quest template eligibility). */
export function eventConditionTags(events: readonly WorldEventRecord[] | undefined): string[] {
  return eventTagsFor(events, null);
}

/** Best Titanborn grant chance from active events in a biome, or 0. */
export function eventTitanbornOdds(
  events: readonly WorldEventRecord[] | undefined,
  biome: BiomeId | null,
): number {
  let best = 0;
  for (const event of events ?? []) {
    if (!eventAppliesToBiome(event, biome)) {
      continue;
    }
    const odds = event.effect.titanbornOdds ?? 0;
    if (odds > best) {
      best = odds;
    }
  }
  return best;
}

// ---------------------------------------------------------------------------
// Banner

export interface EventBanner {
  id: string;
  title: string;
  /** One-line banner text with the curated copy and a countdown. */
  text: string;
  /** e.g. "2 h", "3 days". */
  countdown: string;
  state: "active" | "upcoming";
  startsAt: number;
  endsAt: number;
  biome: BiomeId | null;
  category: WorldEventCategory;
  copyKey: string;
  ambient: WorldEventAmbient | null;
  priority: number;
}

/** Human countdown ("45 min", "3 h", "2 days"). */
export function formatEventCountdown(ms: number): string {
  const safe = Math.max(0, ms);
  if (safe < HOUR_MS) {
    return `${Math.max(1, Math.ceil(safe / 60_000))} min`;
  }
  if (safe < 48 * HOUR_MS) {
    const hours = Math.round(safe / HOUR_MS);
    return `${hours} h`;
  }
  return `${Math.ceil(safe / (24 * HOUR_MS))} days`;
}

export interface PulseLike {
  state?: { events?: readonly WorldEventRecord[] };
}

function bannerForEvent(
  event: WorldEventRecord,
  copy: EventCopy,
  state: "active" | "upcoming",
  nowMs: number,
): EventBanner {
  const countdown =
    state === "active"
      ? formatEventCountdown(event.endsAt - nowMs)
      : formatEventCountdown(event.startsAt - nowMs);
  const text =
    state === "active"
      ? `${copy.title} — ${copy.banner} Ends in ${countdown}.`
      : `${copy.title} in ${countdown} — ${copy.banner}`;
  return {
    id: event.id,
    title: copy.title,
    text,
    countdown,
    state,
    startsAt: event.startsAt,
    endsAt: event.endsAt,
    biome: event.biome,
    category: event.category,
    copyKey: event.copyKey,
    ambient: event.effect.ambient ?? null,
    priority: eventPriority(event),
  };
}

/**
 * Picks the banner event: an active pulse event wins (highest priority); if none
 * is active, the nearest announced upcoming calendar event is shown.
 */
export function chooseEventBanner(
  nowMs: number,
  pulseEvents: readonly WorldEventRecord[] | undefined,
  upcoming: readonly WorldEventRecord[],
): EventBanner | null {
  const active = activeEventsAt(pulseEvents, nowMs);
  for (const event of active) {
    const copy = eventCopy(event.copyKey);
    if (copy) {
      return bannerForEvent(event, copy, "active", nowMs);
    }
  }
  const announced = upcoming
    .filter((event) => {
      if (event.startsAt <= nowMs) {
        return false;
      }
      const announceHours = event.effect.announceHours ?? 0;
      return announceHours > 0 && event.startsAt - nowMs <= announceHours * HOUR_MS;
    })
    .sort(
      (a, b) =>
        eventPriority(b) - eventPriority(a) || a.startsAt - b.startsAt || a.id.localeCompare(b.id),
    );
  for (const event of announced) {
    const copy = eventCopy(event.copyKey);
    if (copy) {
      return bannerForEvent(event, copy, "upcoming", nowMs);
    }
  }
  return null;
}
