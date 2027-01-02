import {
  type BiomeId,
  BUSTLE,
  type BustleComputedRegion,
  type BustleHistoryEntry,
  type BustleTrendSource,
  bustleRadarTrend,
  bustleSiteTier,
  classifySite,
  computeBustleRegions,
  encodeBustleRegions,
  normalizeHostname,
  sumWikimediaViews,
  type WikimediaArticle,
  WORLD_BIOMES,
} from "@wildweb/shared";
import type { Hono } from "hono";
import type { AppEnv } from "./app";
import { errorResponse } from "./errors";
import type { Logger } from "./logging";

// Region bustle pipeline (L1, ADR-0120, docs/design/bustle.md). The daily 00:00
// UTC cron fetches Tranco's top-10k list and Wikimedia's top-article pageviews
// (optional Radar trending when a token is configured later); hourly ticks
// classify ~420 Tranco domains each in Postgres-backed batches. No Workers KV
// writes, no new cron, no player domain or browsing data anywhere.

export const TRANCO_LATEST_URL = "https://tranco-list.eu/api/lists/date/latest";
export const TRANCO_DOWNLOAD_BASE = "https://tranco-list.eu/download/";
export const WIKIMEDIA_TOP_BASE =
  "https://wikimedia.org/api/rest_v1/metrics/pageviews/top/en.wikipedia/all-access/";
export const RADAR_TRENDING_URL =
  "https://api.cloudflare.com/client/v4/radar/ranking/top?name=trending&limit=100";
export const BUSTLE_USER_AGENT = "Wildweb/0.1 (+https://github.com/wildweb-dev/wildweb)";

export const BUSTLE_SITES_CACHE_CONTROL = "public, max-age=86400, stale-while-revalidate=3600";

export interface BustleStoreFetchInput {
  day: number;
  listId: string;
  raw: string;
  views: Partial<Record<BiomeId, number>>;
  radar: Partial<Record<BiomeId, BustleTrendSource>>;
  now: number;
}

export type BustleStoreFetchResult =
  { outcome: "stored"; day: number; total: number } | { outcome: "invalid"; reason: string };

export interface BustleBatchRow {
  rank: number;
  domain: string;
}

export type BustleNextBatchResult =
  | { outcome: "batch"; day: number; offset: number; total: number; rows: BustleBatchRow[] }
  | { outcome: "finalize"; day: number; offset: number; total: number; rows: [] }
  | { outcome: "none" };

export interface BustleApplyRow {
  rank: number;
  domain: string;
  biome: BiomeId | null;
  tier: number;
}

export interface BustleApplyBatchInput {
  day: number;
  offset: number;
  rows: BustleApplyRow[];
  now: number;
}

export type BustleApplyBatchResult =
  | { outcome: "applied" | "done"; day: number; processed: number; total: number; done: boolean }
  | { outcome: "not_found" };

export interface BustleHistoryRecord {
  views: Partial<Record<BiomeId, number>>;
  radar: Partial<Record<BiomeId, BustleTrendSource>>;
  history: BustleHistoryEntry[];
}

export interface BustlePublishInput {
  day: number;
  regions: BustleComputedRegion[];
  now: number;
}

export type BustlePublishResult =
  | { outcome: "published"; day: number; etag: string; sites: number; bytes: number }
  | { outcome: "not_found" };

export interface BustleRegionRowRecord {
  biome: BiomeId;
  bustleByte: number;
  festival: boolean;
  quiet: boolean;
}

export interface BustleRegionsRecord {
  day: number;
  rows: BustleRegionRowRecord[];
}

export interface BustleSitesRecord {
  day: number;
  etag: string;
  body: string;
}

export interface BustleRepository {
  bustleStoreFetch(input: BustleStoreFetchInput): Promise<BustleStoreFetchResult>;
  bustleNextBatch(limit: number): Promise<BustleNextBatchResult>;
  bustleApplyBatch(input: BustleApplyBatchInput): Promise<BustleApplyBatchResult>;
  bustleRegionBases(day: number): Promise<Partial<Record<BiomeId, number>>>;
  bustleHistory(day: number): Promise<BustleHistoryRecord>;
  bustlePublishDay(input: BustlePublishInput): Promise<BustlePublishResult>;
  bustleRegions(): Promise<BustleRegionsRecord | null>;
  bustleSites(): Promise<BustleSitesRecord | null>;
}

export function bustleDayOf(nowMs: number): number {
  return Math.floor(nowMs / 86_400_000);
}

function datePathUtc(nowMs: number): string {
  const date = new Date(nowMs);
  const year = date.getUTCFullYear();
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  const day = String(date.getUTCDate()).padStart(2, "0");
  return `${year}/${month}/${day}`;
}

async function responseJson(response: Response): Promise<unknown> {
  if (!response.ok) {
    throw new Error(`HTTP ${response.status}`);
  }
  return response.json();
}

export interface TrancoFetchResult {
  listId: string;
  raw: string;
}

/** Fetches the latest Tranco list id then its top-10k CSV (2 subrequests, no token). */
export async function fetchTrancoTop(fetchImpl: typeof fetch = fetch): Promise<TrancoFetchResult> {
  const latestResponse = await fetchImpl(TRANCO_LATEST_URL, {
    headers: { Accept: "application/json", "User-Agent": BUSTLE_USER_AGENT },
  });
  const latest = (await responseJson(latestResponse)) as Record<string, unknown> | null;
  const listId = typeof latest?.list_id === "string" ? latest.list_id.trim() : "";
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(listId) || latest?.available === false) {
    throw new Error("tranco_list_unavailable");
  }
  const csvResponse = await fetchImpl(`${TRANCO_DOWNLOAD_BASE}${listId}/10000`, {
    headers: { Accept: "text/csv", "User-Agent": BUSTLE_USER_AGENT },
  });
  if (!csvResponse.ok) {
    throw new Error(`tranco_http_${csvResponse.status}`);
  }
  const raw = await csvResponse.text();
  if (raw.trim().length === 0) {
    throw new Error("tranco_empty");
  }
  return { listId, raw };
}

/** Fetches yesterday's Wikimedia top-article pageviews (CC0, User-Agent, no token). */
export async function fetchWikimediaTop(
  nowMs: number,
  fetchImpl: typeof fetch = fetch,
): Promise<WikimediaArticle[]> {
  const yesterday = nowMs - 86_400_000;
  const url = `${WIKIMEDIA_TOP_BASE}${datePathUtc(yesterday)}`;
  const response = await fetchImpl(url, {
    headers: { Accept: "application/json", "User-Agent": BUSTLE_USER_AGENT },
  });
  const data = (await responseJson(response)) as {
    items?: Array<{ articles?: Array<{ article?: unknown; views?: unknown }> }>;
  } | null;
  const articles = data?.items?.[0]?.articles;
  if (!Array.isArray(articles)) {
    throw new Error("wikimedia_invalid");
  }
  const out: WikimediaArticle[] = [];
  for (const row of articles) {
    if (typeof row?.article === "string" && typeof row.views === "number") {
      out.push({ article: row.article, views: row.views });
    }
  }
  return out;
}

export interface RadarTrendRow {
  domain: string;
  rank: number | null;
  pctRankChange: number;
}

/** Optional Cloudflare Radar trending domains; only called once a token is set. */
export async function fetchRadarTrending(
  token: string,
  fetchImpl: typeof fetch = fetch,
): Promise<RadarTrendRow[]> {
  const response = await fetchImpl(RADAR_TRENDING_URL, {
    headers: {
      Accept: "application/json",
      Authorization: `Bearer ${token}`,
      "User-Agent": BUSTLE_USER_AGENT,
    },
  });
  const data = (await responseJson(response)) as {
    result?: { top_0?: Array<Record<string, unknown>> };
  } | null;
  const rows = data?.result?.top_0;
  if (!Array.isArray(rows)) {
    throw new Error("radar_invalid");
  }
  const out: RadarTrendRow[] = [];
  for (const row of rows) {
    const domain = typeof row?.domain === "string" ? row.domain.trim().toLowerCase() : "";
    const pctRaw = row?.pctRankChange ?? row?.pct_rank_change;
    const pct = typeof pctRaw === "number" ? pctRaw : Number.NaN;
    if (!domain || !Number.isFinite(pct)) {
      continue;
    }
    const rank = typeof row.rank === "number" && row.rank > 0 ? row.rank : null;
    out.push({ domain, rank, pctRankChange: pct });
  }
  return out;
}

/** Traffic-weighted Radar trend z-score per region (optional source). */
export function radarRegionTrends(
  rows: readonly RadarTrendRow[],
): Partial<Record<BiomeId, BustleTrendSource>> {
  const sums = new Map<BiomeId, { weighted: number; weight: number }>();
  for (const row of rows) {
    const site = classifySite(row.domain);
    if (!site) {
      continue;
    }
    const weight = row.rank && row.rank > 0 ? 1 / row.rank : 1;
    const z = bustleRadarTrend(row.pctRankChange);
    const current = sums.get(site.biome) ?? { weighted: 0, weight: 0 };
    current.weighted += z * weight;
    current.weight += weight;
    sums.set(site.biome, current);
  }
  const out: Partial<Record<BiomeId, BustleTrendSource>> = {};
  for (const [biome, value] of sums) {
    if (value.weight > 0) {
      out[biome] = { z: value.weighted / value.weight, weight: value.weight };
    }
  }
  return out;
}

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : "UnknownError";
}

function safeCount(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.floor(value) : 0;
}

function safeBiomeRecord<T>(value: unknown): Partial<Record<BiomeId, T>> {
  const out: Partial<Record<BiomeId, T>> = {};
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return out;
  }
  for (const biome of WORLD_BIOMES) {
    const item = (value as Record<string, unknown>)[biome];
    if (item !== undefined) {
      out[biome] = item as T;
    }
  }
  return out;
}

function parseViews(value: unknown): Partial<Record<BiomeId, number>> {
  const out: Partial<Record<BiomeId, number>> = {};
  const raw = safeBiomeRecord<unknown>(value);
  for (const biome of WORLD_BIOMES) {
    if (raw[biome] !== undefined) {
      out[biome] = safeCount(raw[biome]);
    }
  }
  return out;
}

function parseRadar(value: unknown): Partial<Record<BiomeId, BustleTrendSource>> {
  const out: Partial<Record<BiomeId, BustleTrendSource>> = {};
  const raw = safeBiomeRecord<unknown>(value);
  for (const biome of WORLD_BIOMES) {
    const item = raw[biome];
    if (typeof item !== "object" || item === null) {
      continue;
    }
    const z = (item as Record<string, unknown>).z;
    const weight = (item as Record<string, unknown>).weight;
    if (typeof z === "number" && Number.isFinite(z) && typeof weight === "number" && weight > 0) {
      out[biome] = { z, weight };
    }
  }
  return out;
}

function parseHistory(value: unknown): BustleHistoryEntry[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const out: BustleHistoryEntry[] = [];
  for (const row of value) {
    if (typeof row !== "object" || row === null) {
      continue;
    }
    const record = row as Record<string, unknown>;
    const day = record.day;
    const biome = record.biome;
    const views = record.views;
    const byte = record.bustle_byte ?? record.bustleByte;
    if (
      typeof day === "number" &&
      Number.isSafeInteger(day) &&
      typeof biome === "string" &&
      (WORLD_BIOMES as readonly string[]).includes(biome) &&
      typeof views === "number" &&
      Number.isFinite(views) &&
      typeof byte === "number" &&
      Number.isFinite(byte)
    ) {
      out.push({
        day,
        biome: biome as BiomeId,
        views: safeCount(views),
        bustleByte: Math.min(255, Math.max(0, Math.round(byte))),
      });
    }
  }
  return out;
}

export interface BustleBatchOutcome {
  day: number;
  processed: number;
  total: number;
  done: boolean;
  published: BustlePublishResult | null;
}

async function publishBustleDay(
  repository: Pick<BustleRepository, "bustleRegionBases" | "bustleHistory" | "bustlePublishDay">,
  day: number,
  nowMs: number,
  logger: Logger,
): Promise<BustlePublishResult> {
  const [bases, historyRecord] = await Promise.all([
    repository.bustleRegionBases(day),
    repository.bustleHistory(day),
  ]);
  const computed = computeBustleRegions({
    day,
    sums: safeBiomeRecord<number>(bases),
    views: parseViews(historyRecord.views),
    history: parseHistory(historyRecord.history),
    radar: parseRadar(historyRecord.radar),
  });
  const published = await repository.bustlePublishDay({ day, regions: computed, now: nowMs });
  if (published.outcome === "published") {
    logger.info("bustle_publish", {
      day,
      sites: published.sites,
      bytes: published.bytes,
    });
  } else {
    logger.error("bustle_publish_missing", { day });
  }
  return published;
}

/**
 * Processes one hourly batch (~420 domains) of the oldest unfinished day and
 * publishes the day once the last batch is done. Returns null when idle.
 */
export async function runBustleBatch(
  repository: Pick<
    BustleRepository,
    | "bustleNextBatch"
    | "bustleApplyBatch"
    | "bustleRegionBases"
    | "bustleHistory"
    | "bustlePublishDay"
  >,
  nowMs: number,
  logger: Logger,
): Promise<BustleBatchOutcome | null> {
  const batch = await repository.bustleNextBatch(BUSTLE.batchSize);
  if (batch.outcome === "none") {
    return null;
  }
  if (batch.outcome === "finalize") {
    const published = await publishBustleDay(repository, batch.day, nowMs, logger);
    return {
      day: batch.day,
      processed: batch.offset,
      total: batch.total,
      done: true,
      published,
    };
  }
  const rows: BustleApplyRow[] = batch.rows.map((row) => {
    const site = classifySite(row.domain);
    const domain = site?.domain ?? normalizeHostname(row.domain) ?? row.domain;
    return {
      rank: row.rank,
      domain,
      biome: site?.biome ?? null,
      tier: bustleSiteTier(row.rank),
    };
  });
  const applied = await repository.bustleApplyBatch({
    day: batch.day,
    offset: batch.offset,
    rows,
    now: nowMs,
  });
  if (applied.outcome === "not_found") {
    logger.error("bustle_batch_missing", { day: batch.day });
    return {
      day: batch.day,
      processed: batch.offset,
      total: batch.total,
      done: false,
      published: null,
    };
  }
  logger.info("bustle_batch", {
    day: batch.day,
    processed: applied.processed,
    total: applied.total,
    done: applied.done,
  });
  let published: BustlePublishResult | null = null;
  if (applied.done) {
    published = await publishBustleDay(repository, batch.day, nowMs, logger);
  }
  return {
    day: batch.day,
    processed: applied.processed,
    total: applied.total,
    done: applied.done,
    published,
  };
}

export interface BustleDailyOutcome {
  day: number;
  total: number;
  batch: BustleBatchOutcome | null;
}

/**
 * Daily 00:00 UTC tick: fetch Tranco + Wikimedia (+ optional Radar when a token
 * is provided), store the day's raw fetch, and process the first ~420-domain
 * batch so 24 ticks finish all 10,000 domains before the next daily tick.
 */
export async function runBustleDaily(
  repository: Pick<
    BustleRepository,
    | "bustleStoreFetch"
    | "bustleNextBatch"
    | "bustleApplyBatch"
    | "bustleRegionBases"
    | "bustleHistory"
    | "bustlePublishDay"
  >,
  nowMs: number,
  logger: Logger,
  fetchImpl: typeof fetch = fetch,
  radarToken: string | undefined = undefined,
): Promise<BustleDailyOutcome | null> {
  const day = bustleDayOf(nowMs);
  let tranco: TrancoFetchResult;
  try {
    tranco = await fetchTrancoTop(fetchImpl);
  } catch (error) {
    logger.error("bustle_source_failed", { source: "tranco", name: errorName(error) });
    return null;
  }
  let articles: WikimediaArticle[] = [];
  try {
    articles = await fetchWikimediaTop(nowMs, fetchImpl);
  } catch (error) {
    logger.error("bustle_source_failed", { source: "wikimedia", name: errorName(error) });
  }
  let radar: Partial<Record<BiomeId, BustleTrendSource>> = {};
  if (radarToken) {
    try {
      radar = radarRegionTrends(await fetchRadarTrending(radarToken, fetchImpl));
    } catch (error) {
      logger.error("bustle_source_failed", { source: "radar", name: errorName(error) });
    }
  }
  const views = sumWikimediaViews(articles);
  const stored = await repository.bustleStoreFetch({
    day,
    listId: tranco.listId,
    raw: tranco.raw,
    views,
    radar,
    now: nowMs,
  });
  if (stored.outcome !== "stored") {
    logger.error("bustle_fetch_invalid", { day, reason: stored.reason });
    return null;
  }
  logger.info("bustle_fetch", {
    day,
    total: stored.total,
    articles: articles.length,
    radarRegions: Object.keys(radar).length,
  });
  const batch = await runBustleBatch(repository, nowMs, logger);
  return { day, total: stored.total, batch };
}

export interface BustleRouteContext {
  resolveRepository: (env: AppEnv["Bindings"]) => Pick<BustleRepository, "bustleSites"> | null;
}

/** Fixed public URL for the compact sites tier table (no query, no auth). */
export function registerBustleRoutes(app: Hono<AppEnv>, ctx: BustleRouteContext): void {
  app.get(BUSTLE.sitesPath, async (c) => {
    const repository = ctx.resolveRepository(c.env);
    if (!repository) {
      return errorResponse(c, 500, "internal_error", "Repository unavailable");
    }
    const publication = await repository.bustleSites();
    if (!publication) {
      c.header("Cache-Control", "no-store");
      return errorResponse(c, 404, "not_found", "The sites table is not published yet");
    }
    const ifNoneMatch = c.req.header("if-none-match");
    if (ifNoneMatch && ifNoneMatch.trim() === publication.etag) {
      return c.body(null, 304, {
        ETag: publication.etag,
        "Cache-Control": BUSTLE_SITES_CACHE_CONTROL,
      });
    }
    c.header("Content-Type", "text/plain; charset=utf-8");
    c.header("Cache-Control", BUSTLE_SITES_CACHE_CONTROL);
    c.header("ETag", publication.etag);
    c.header("X-Bustle-Day", String(publication.day));
    return c.body(publication.body);
  });
}

/** Encodes the latest published region rows for GET /world, or the 0.5 default. */
export async function worldRegionsPayload(
  repository: Pick<BustleRepository, "bustleRegions">,
): Promise<ReturnType<typeof encodeBustleRegions>> {
  const record = await repository.bustleRegions();
  if (!record) {
    return encodeBustleRegions(0, []);
  }
  return encodeBustleRegions(record.day, record.rows);
}

/** Reads the latest regions record without throwing on an old/missing table. */
export async function safeWorldRegions(
  repository: Pick<BustleRepository, "bustleRegions">,
): Promise<ReturnType<typeof encodeBustleRegions>> {
  try {
    return await worldRegionsPayload(repository);
  } catch {
    return encodeBustleRegions(0, []);
  }
}
