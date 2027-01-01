import calendar2026 from "../../../data/events/calendar-2026.json";
import calendar2027 from "../../../data/events/calendar-2027.json";
import type { BiomeId } from "../types";
import {
  chooseEventBanner,
  type EventBanner,
  eventCopy,
  type PulseLike,
  parseWorldEventEffect,
  parseWorldEventRecord,
  type WorldEventRecord,
} from "./events";

// Bundled real-world calendar (E1, ADR-0122): moon phases, real solar eclipses,
// solstices/equinoxes, ~10 meteor-shower peaks a year (credited to the IMO) and
// our own curated festival dates. Pure functions over bundled JSON: no fetch,
// no API, no licence. The server copies active events into world_events for
// world_tick(); the client can also show upcoming calendar events days ahead
// without waiting for the pulse.

export const CALENDAR_METEOR_CREDIT = "Source: IMO – imo.net";

const DAY_MS = 24 * 60 * 60 * 1000;

/** Synodic month (new moon to new moon), ms. */
export const MOON_SYNODIC_MS = 29.530588853 * DAY_MS;
/** A known new moon: 2000-01-06 18:14 UTC. */
export const MOON_EPOCH_MS = Date.UTC(2000, 0, 6, 18, 14);

export const MOON_PHASE_IDS = [
  "new",
  "waxing-crescent",
  "first-quarter",
  "waxing-gibbous",
  "full",
  "waning-gibbous",
  "last-quarter",
  "waning-crescent",
] as const;
export type MoonPhaseId = (typeof MOON_PHASE_IDS)[number];

export const MOON_PHASE_NAMES: Readonly<Record<MoonPhaseId, string>> = {
  new: "New moon",
  "waxing-crescent": "Waxing crescent",
  "first-quarter": "First quarter",
  "waxing-gibbous": "Waxing gibbous",
  full: "Full moon",
  "waning-gibbous": "Waning gibbous",
  "last-quarter": "Last quarter",
  "waning-crescent": "Waning crescent",
};

export interface MoonInfo {
  /** 0 = new, 0.25 = first quarter, 0.5 = full, 0.75 = last quarter. */
  fraction: number;
  phase: MoonPhaseId;
  name: string;
  /** Illuminated fraction 0..1. */
  illumination: number;
}

function mod(value: number, by: number): number {
  return ((value % by) + by) % by;
}

/** Moon phase at a UTC instant (pure arithmetic, ±a few hours over the century). */
export function moonPhaseAt(nowMs: number): MoonInfo {
  const fraction = mod((nowMs - MOON_EPOCH_MS) / MOON_SYNODIC_MS, 1);
  const index = Math.round(fraction * 8) % 8;
  const phase = MOON_PHASE_IDS[index] as MoonPhaseId;
  const illumination = (1 - Math.cos(2 * Math.PI * fraction)) / 2;
  return { fraction, phase, name: MOON_PHASE_NAMES[phase], illumination };
}

export type PrincipalMoonPhase = "new" | "first-quarter" | "full" | "last-quarter";

export interface MoonInstant {
  phase: PrincipalMoonPhase;
  at: number;
}

const PRINCIPAL_FRACTIONS: ReadonlyArray<[PrincipalMoonPhase, number]> = [
  ["new", 0],
  ["first-quarter", 0.25],
  ["full", 0.5],
  ["last-quarter", 0.75],
];

/** Exact principal-phase instants within a UTC year (pure synodic arithmetic). */
export function principalMoonInstants(year: number): MoonInstant[] {
  const start = Date.UTC(year, 0, 1);
  const end = Date.UTC(year + 1, 0, 1);
  const firstK = Math.floor((start - MOON_EPOCH_MS) / MOON_SYNODIC_MS) - 1;
  const out: MoonInstant[] = [];
  for (let k = firstK; k <= firstK + 15; k++) {
    for (const [phase, fraction] of PRINCIPAL_FRACTIONS) {
      const at = Math.round(MOON_EPOCH_MS + (k + fraction) * MOON_SYNODIC_MS);
      if (at >= start && at < end) {
        out.push({ phase, at });
      }
    }
  }
  return out.sort((a, b) => a.at - b.at);
}

// ---------------------------------------------------------------------------
// Bundled calendar files

interface RawEclipse {
  id: string;
  startsAt: string;
  endsAt: string;
}

interface RawSeason {
  id: string;
  date: string;
  kind: "solstice" | "equinox";
}

interface RawMeteorShower {
  id: string;
  date: string;
}

interface RawFestival {
  id: string;
  startsAt: string;
  endsAt: string;
  copyKey: string;
}

interface RawCalendar {
  version: number;
  year: number;
  meteorCredit?: string;
  eclipses?: RawEclipse[];
  seasons?: RawSeason[];
  meteorShowers?: RawMeteorShower[];
  festivals?: RawFestival[];
}

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const ISO_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})Z$/;

function parseDateOnly(value: string, where: string): number {
  const match = DATE_RE.exec(value);
  if (!match) {
    throw new Error(`${where}: bad date ${value}`);
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const at = Date.UTC(year, month - 1, day);
  const check = new Date(at);
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day
  ) {
    throw new Error(`${where}: bad date ${value}`);
  }
  return at;
}

function parseIsoUtc(value: string, where: string): number {
  if (!ISO_RE.test(value)) {
    throw new Error(`${where}: bad timestamp ${value}`);
  }
  const at = Date.parse(value);
  if (!Number.isFinite(at)) {
    throw new Error(`${where}: bad timestamp ${value}`);
  }
  return at;
}

function validEvent(raw: Record<string, unknown>, where: string): WorldEventRecord {
  const parsed = parseWorldEventRecord(raw);
  if (!parsed) {
    throw new Error(`${where}: invalid event`);
  }
  if (!eventCopy(parsed.copyKey)) {
    throw new Error(`${where}: missing copy key ${parsed.copyKey}`);
  }
  return parsed;
}

function eclipseEvent(raw: RawEclipse, year: number): WorldEventRecord {
  const where = `calendar-${year} eclipse ${raw.id}`;
  const startsAt = parseIsoUtc(raw.startsAt, where);
  const endsAt = parseIsoUtc(raw.endsAt, where);
  if (endsAt - startsAt !== 3 * 60 * 60 * 1000) {
    throw new Error(`${where}: an eclipse window must be 3 hours`);
  }
  const effect = parseWorldEventEffect({
    weather: "eclipse",
    titanbornOdds: 0.05,
    ambient: "eclipse",
    announceHours: 72,
    priority: 10,
    tag: "eclipse",
  });
  return validEvent(
    {
      id: raw.id,
      kind: "real",
      category: "eclipse",
      source: "sky",
      startsAt,
      endsAt,
      biome: null,
      intensity: 3,
      effect,
      copyKey: "eclipse",
    },
    where,
  );
}

function seasonEvent(raw: RawSeason, year: number): WorldEventRecord {
  const where = `calendar-${year} season ${raw.id}`;
  if (raw.kind !== "solstice" && raw.kind !== "equinox") {
    throw new Error(`${where}: bad kind`);
  }
  const startsAt = parseDateOnly(raw.date, where);
  const effect = parseWorldEventEffect({
    tag: raw.kind,
    announceHours: 48,
    priority: 8,
  });
  return validEvent(
    {
      id: raw.id,
      kind: "real",
      category: "sky",
      source: "sky",
      startsAt,
      endsAt: startsAt + DAY_MS,
      biome: null,
      intensity: 2,
      effect,
      copyKey: raw.kind,
    },
    where,
  );
}

function meteorEvent(raw: RawMeteorShower, year: number): WorldEventRecord {
  const where = `calendar-${year} meteor ${raw.id}`;
  const startsAt = parseDateOnly(raw.date, where);
  const effect = parseWorldEventEffect({
    tag: "starfall",
    material: "starshard",
    ambient: "falling-stars",
    announceHours: 24,
    priority: 8,
  });
  return validEvent(
    {
      id: raw.id,
      kind: "real",
      category: "starfall",
      source: "imo",
      startsAt,
      endsAt: startsAt + DAY_MS,
      biome: "highlands" satisfies BiomeId,
      intensity: 2,
      effect,
      copyKey: "starfall",
    },
    where,
  );
}

function festivalEvent(raw: RawFestival, year: number): WorldEventRecord {
  const where = `calendar-${year} festival ${raw.id}`;
  const startsAt = parseIsoUtc(raw.startsAt, where);
  const endsAt = parseIsoUtc(raw.endsAt, where);
  if (endsAt <= startsAt) {
    throw new Error(`${where}: ends before it starts`);
  }
  const effect = parseWorldEventEffect({
    tag: "festival",
    ambient: "lanterns",
    announceHours: 48,
    priority: 9,
  });
  return validEvent(
    {
      id: raw.id,
      kind: "real",
      category: "festival",
      source: "festival",
      startsAt,
      endsAt,
      biome: "bazaar" satisfies BiomeId,
      intensity: 2,
      effect,
      copyKey: raw.copyKey,
    },
    where,
  );
}

function moonEventsForYear(year: number): WorldEventRecord[] {
  const out: WorldEventRecord[] = [];
  for (const instant of principalMoonInstants(year)) {
    const dayStart = Math.floor(instant.at / DAY_MS) * DAY_MS;
    const date = new Date(dayStart).toISOString().slice(0, 10);
    const base = {
      kind: "real" as const,
      category: "sky" as const,
      source: "sky" as const,
      startsAt: dayStart,
      endsAt: dayStart + DAY_MS,
      biome: null,
      copyKey: "moon-swell",
    };
    if (instant.phase === "full") {
      out.push(
        validEvent(
          {
            ...base,
            id: `moon-full-${date}`,
            intensity: 2,
            effect: {
              tag: "full-moon",
              nightSpawn: { chance: 2 },
              weatherBoost: { reef: { riptide: 3 } },
              priority: 3,
            },
            copyKey: "full-moon",
          },
          `moon full ${date}`,
        ),
      );
    } else if (instant.phase === "new") {
      out.push(
        validEvent(
          {
            ...base,
            id: `moon-new-${date}`,
            intensity: 2,
            effect: {
              tag: "new-moon",
              weatherBoost: { caverns: { glowfall: 4 }, reef: { riptide: 3 } },
              priority: 3,
            },
            copyKey: "new-moon",
          },
          `moon new ${date}`,
        ),
      );
    } else {
      out.push(
        validEvent(
          {
            ...base,
            id: `moon-${instant.phase}-${date}`,
            intensity: 1,
            effect: {
              tag: "moon-swell",
              weatherBoost: { reef: { riptide: 1.5 } },
              priority: 2,
            },
          },
          `moon ${instant.phase} ${date}`,
        ),
      );
    }
  }
  return out;
}

/** Validates one calendar file and expands it to world events. */
export function parseCalendarFile(raw: unknown): WorldEventRecord[] {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new Error("calendar: not an object");
  }
  const data = raw as RawCalendar;
  if (data.version !== 1) {
    throw new Error("calendar: version must be 1");
  }
  if (!Number.isSafeInteger(data.year) || data.year < 2020 || data.year > 2100) {
    throw new Error("calendar: bad year");
  }
  const out: WorldEventRecord[] = [];
  for (const eclipse of data.eclipses ?? []) {
    out.push(eclipseEvent(eclipse, data.year));
  }
  for (const season of data.seasons ?? []) {
    out.push(seasonEvent(season, data.year));
  }
  for (const meteor of data.meteorShowers ?? []) {
    out.push(meteorEvent(meteor, data.year));
  }
  for (const festival of data.festivals ?? []) {
    out.push(festivalEvent(festival, data.year));
  }
  out.push(...moonEventsForYear(data.year));
  return out;
}

function loadCalendar(raw: unknown): WorldEventRecord[] {
  return parseCalendarFile(raw);
}

const ALL_CALENDAR_EVENTS: WorldEventRecord[] = (() => {
  const events = [...loadCalendar(calendar2026), ...loadCalendar(calendar2027)];
  const ids = new Set<string>();
  for (const event of events) {
    if (ids.has(event.id)) {
      throw new Error(`calendar: duplicate event id ${event.id}`);
    }
    ids.add(event.id);
  }
  return events.sort((a, b) => a.startsAt - b.startsAt || a.id.localeCompare(b.id));
})();

/** Every bundled calendar event (2026 and 2027), sorted by start. */
export const CALENDAR_EVENTS: readonly WorldEventRecord[] = ALL_CALENDAR_EVENTS;

export function calendarEventsForYear(year: number): WorldEventRecord[] {
  const start = Date.UTC(year, 0, 1);
  const end = Date.UTC(year + 1, 0, 1);
  return CALENDAR_EVENTS.filter((event) => event.startsAt >= start && event.startsAt < end);
}

export function calendarEventById(id: string): WorldEventRecord | undefined {
  return CALENDAR_EVENTS.find((event) => event.id === id);
}

/** Calendar events active at `nowMs` (startsAt <= now < endsAt). */
export function activeCalendarEvents(nowMs: number): WorldEventRecord[] {
  return CALENDAR_EVENTS.filter((event) => event.startsAt <= nowMs && event.endsAt > nowMs);
}

/** Calendar events starting within `windowMs` after `nowMs` (for announcements). */
export function upcomingCalendarEvents(nowMs: number, windowMs = 7 * DAY_MS): WorldEventRecord[] {
  const until = nowMs + windowMs;
  return CALENDAR_EVENTS.filter((event) => event.startsAt > nowMs && event.startsAt <= until);
}

/**
 * The side-panel/Hub banner: active pulse events first (they include fetched
 * Aurora events), then announced upcoming calendar events.
 */
export function eventBanner(
  nowMs: number,
  pulse: PulseLike | null | undefined,
): EventBanner | null {
  const active = new Map<string, WorldEventRecord>();
  for (const event of activeCalendarEvents(nowMs)) {
    active.set(event.id, event);
  }
  for (const event of pulse?.state?.events ?? []) {
    active.set(event.id, event);
  }
  return chooseEventBanner(nowMs, [...active.values()], upcomingCalendarEvents(nowMs));
}
