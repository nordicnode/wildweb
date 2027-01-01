import {
  activeCalendarEvents,
  CALENDAR_EVENTS,
  eventMarksBetween,
  HOUR_MS,
  parseWorldEventRecord,
  type WorldEventRecord,
  type WorldEventSource,
} from "@wildweb/shared";
import { BUSTLE_USER_AGENT } from "./bustle";
import { configuredEventSourcesOff } from "./config";
import type { Logger } from "./logging";
import type { WorldEventsRepository } from "./repository";

// Real-world events sync (E1, ADR-0122). Runs in the hourly cron BEFORE
// world_tick so the new pulse copies active events into state.events. Calendar
// events (sky, IMO meteor peaks, curated festivals) are pure bundled data;
// NOAA SWPC's planetary K-index forecast is one numbers-only public-domain
// fetch an hour. Feed text never reaches the database, logs or the client.

export const NOAA_KP_URL =
  "https://services.swpc.noaa.gov/products/noaa-planetary-k-index-forecast.json";

export const KP_BLOCK_MS = 3 * HOUR_MS;
export const KP_STRONG_THRESHOLD = 7;
export const KP_AURORA_THRESHOLD = 5;

export interface KpRow {
  /** UTC epoch ms of the 3-hour block start. */
  blockStart: number;
  kp: number;
}

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : "UnknownError";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseUtcTimestamp(value: string): number | null {
  const trimmed = value.trim();
  if (!/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2})?(Z)?$/.test(trimmed)) {
    return null;
  }
  const iso = trimmed.replace(" ", "T");
  const withZone = iso.endsWith("Z") ? iso : `${iso}Z`;
  const at = Date.parse(withZone);
  return Number.isFinite(at) ? at : null;
}

/** Parses NOAA SWPC's JSON array to numbers only (time block + Kp). */
export function parseNoaaKpForecast(raw: unknown): KpRow[] {
  if (!Array.isArray(raw)) {
    throw new Error("noaa_kp_invalid");
  }
  const byBlock = new Map<number, number>();
  for (const entry of raw) {
    if (!isRecord(entry)) {
      continue;
    }
    const timeTag = entry.time_tag;
    const kp = entry.kp;
    if (typeof timeTag !== "string" || typeof kp !== "number" || !Number.isFinite(kp)) {
      continue;
    }
    if (kp < 0 || kp > 9) {
      continue;
    }
    const at = parseUtcTimestamp(timeTag);
    if (at === null) {
      continue;
    }
    const blockStart = Math.floor(at / KP_BLOCK_MS) * KP_BLOCK_MS;
    byBlock.set(blockStart, kp);
  }
  return [...byBlock.entries()]
    .map(([blockStart, kp]) => ({ blockStart, kp }))
    .sort((a, b) => a.blockStart - b.blockStart);
}

/** One numbers-only NOAA SWPC planetary K-index forecast fetch. */
export async function fetchNoaaKpForecast(fetchImpl: typeof fetch = fetch): Promise<KpRow[]> {
  const response = await fetchImpl(NOAA_KP_URL, {
    headers: { Accept: "application/json", "User-Agent": BUSTLE_USER_AGENT },
  });
  if (!response.ok) {
    throw new Error(`noaa_kp_http_${response.status}`);
  }
  return parseNoaaKpForecast(await response.json());
}

function gScale(kp: number): number {
  if (kp >= 9) return 5;
  if (kp >= 8) return 4;
  if (kp >= 7) return 3;
  if (kp >= 6) return 2;
  return 1;
}

/**
 * Aurora events for the 3-hour block containing `nowMs`: G1+ forces Aurora in
 * the Highlands; G3+ adds Glowfall in the Caverns. One event row covers both
 * biomes so the banner shows one story.
 */
export function auroraEventsFor(nowMs: number, rows: readonly KpRow[]): WorldEventRecord[] {
  const row = rows.find(
    (candidate) => candidate.blockStart <= nowMs && nowMs < candidate.blockStart + KP_BLOCK_MS,
  );
  if (!row || row.kp < KP_AURORA_THRESHOLD) {
    return [];
  }
  const strong = row.kp >= KP_STRONG_THRESHOLD;
  const startsAt = row.blockStart;
  const endsAt = row.blockStart + KP_BLOCK_MS;
  const event = parseWorldEventRecord({
    id: `noaa-kp-${Math.floor(startsAt / HOUR_MS)}`,
    kind: "real",
    category: "aurora",
    source: "noaa-swpc",
    startsAt,
    endsAt,
    biome: "highlands",
    intensity: gScale(row.kp),
    effect: {
      weather: strong ? { highlands: "aurora", caverns: "glowfall" } : { highlands: "aurora" },
      ambient: "aurora",
      tag: "aurora",
      priority: 7,
    },
    copyKey: strong ? "aurora-glowfall" : "aurora",
  });
  return event ? [event] : [];
}

export interface WorldEventsSyncOptions {
  fetchImpl?: typeof fetch | undefined;
  /** Raw EVENT_SOURCES_OFF value (comma-separated source names). */
  sourcesOff?: string | undefined;
}

export interface WorldEventsSyncResult {
  counts: Partial<Record<WorldEventSource, number>>;
  skipped: WorldEventSource[];
  failed: WorldEventSource[];
}

const CALENDAR_SOURCES = ["sky", "imo", "festival"] as const;

/**
 * Syncs all four real-world event sources for `nowMs`. Each source is replaced
 * atomically in public.world_events; a source in EVENT_SOURCES_OFF is cleared.
 * A failed NOAA fetch logs only the error name and leaves the previous rows in
 * place so an active Aurora event is not dropped mid-block.
 */
export async function runWorldEventsSync(
  repository: Pick<WorldEventsRepository, "worldEventsReplaceSource">,
  nowMs: number,
  logger: Logger,
  options: WorldEventsSyncOptions = {},
): Promise<WorldEventsSyncResult> {
  const off = configuredEventSourcesOff(
    options.sourcesOff === undefined ? undefined : { EVENT_SOURCES_OFF: options.sourcesOff },
  );
  const fetchImpl = options.fetchImpl ?? fetch;
  const result: WorldEventsSyncResult = { counts: {}, skipped: [], failed: [] };
  const calendar = activeCalendarEvents(nowMs);

  for (const source of CALENDAR_SOURCES) {
    if (off.has(source)) {
      result.skipped.push(source);
      try {
        await repository.worldEventsReplaceSource(source, [], nowMs);
        result.counts[source] = 0;
      } catch (error) {
        result.failed.push(source);
        logger.error("world_events_source_failed", { source, name: errorName(error) });
      }
      continue;
    }
    const events = calendar.filter((event) => event.source === source);
    try {
      const count = await repository.worldEventsReplaceSource(source, events, nowMs);
      result.counts[source] = count;
    } catch (error) {
      result.failed.push(source);
      logger.error("world_events_source_failed", { source, name: errorName(error) });
    }
  }

  if (off.has("noaa-swpc")) {
    result.skipped.push("noaa-swpc");
    try {
      await repository.worldEventsReplaceSource("noaa-swpc", [], nowMs);
      result.counts["noaa-swpc"] = 0;
    } catch (error) {
      result.failed.push("noaa-swpc");
      logger.error("world_events_source_failed", { source: "noaa-swpc", name: errorName(error) });
    }
  } else {
    try {
      const rows = await fetchNoaaKpForecast(fetchImpl);
      const events = auroraEventsFor(nowMs, rows);
      const count = await repository.worldEventsReplaceSource("noaa-swpc", events, nowMs);
      result.counts["noaa-swpc"] = count;
    } catch (error) {
      result.failed.push("noaa-swpc");
      logger.error("world_events_source_failed", { source: "noaa-swpc", name: errorName(error) });
    }
  }

  logger.info("world_events_sync", {
    sky: result.counts.sky ?? 0,
    imo: result.counts.imo ?? 0,
    "noaa-swpc": result.counts["noaa-swpc"] ?? 0,
    festival: result.counts.festival ?? 0,
    skipped: result.skipped.length,
    failed: result.failed.length,
  });
  return result;
}

export interface EventMarkRepository {
  activityEventAdd(input: {
    playerId: string | null;
    kind: "event_start" | "event_end";
    tribe: null;
    data: Record<string, unknown>;
    now: number;
  }): Promise<number>;
}

/**
 * Records the world Log rows for events that started or ended in the hour the
 * hourly tick just covered (Backlog B-07, ADR-0330). The window is half-open,
 * so a boundary instant is recorded once. Best effort: a failed Log write never
 * fails the cron.
 */
export async function recordEventBoundaries(
  repository: EventMarkRepository,
  nowMs: number,
  logger: Logger,
): Promise<number> {
  const marks = eventMarksBetween(CALENDAR_EVENTS, nowMs - HOUR_MS, nowMs);
  let written = 0;
  for (const mark of marks) {
    try {
      await repository.activityEventAdd({
        playerId: null,
        kind: mark.kind,
        tribe: null,
        data: mark.title ? { title: mark.title } : {},
        now: mark.at,
      });
      written += 1;
    } catch (error) {
      logger.error("event_boundary_log_failed", { name: errorName(error) });
    }
  }
  return written;
}
