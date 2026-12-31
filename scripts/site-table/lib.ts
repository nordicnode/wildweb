// Pure parts of the site table builder (ADR-0130): parsing the sources, the
// category mapping, combining votes, the Radar cache and the final table. No
// network and no file system here, so tests can build a table from fixed inputs.

import { gunzipSync } from "node:zlib";
import { registrableDomainOf } from "../../shared/src/public-suffix.ts";
import {
  encodeSiteTable,
  encodeSiteValue,
  SITE_TABLE_CLASSES,
  SITE_TABLE_SOURCE,
  type SiteCategory,
  type SiteConfidence,
  type SiteTableEntry,
  siteTableHash,
} from "../../shared/src/site-table.ts";

export type Target = SiteCategory | "infra";
export type SourceName = "radar" | "wikidata" | "ut1";
/** Fixed source priority for ties: Radar, then Wikidata, then UT1. */
export const SOURCE_ORDER: readonly SourceName[] = ["radar", "wikidata", "ut1"];

const TARGETS: ReadonlySet<string> = new Set([...SITE_TABLE_CLASSES, "sensitive", "infra"]);

export type CategoryMappingJson = {
  version: number;
  ut1: Record<string, string | null>;
  wikidata: Record<string, [string, string]>;
  radar: Record<string, string | null>;
  radarPatterns: Array<[string, string]>;
  infrastructureDomains: string[];
};

export type CategoryMapping = {
  ut1: ReadonlyMap<string, Target>;
  wikidata: ReadonlyMap<string, Target>;
  radarTarget: (name: string) => Target | null;
  infrastructure: ReadonlySet<string>;
};

function asTarget(value: string | null | undefined, where: string): Target | null {
  if (value === null || value === undefined) {
    return null;
  }
  if (!TARGETS.has(value)) {
    throw new Error(`site-categories.json: unknown target "${value}" at ${where}`);
  }
  return value as Target;
}

export function loadMapping(json: CategoryMappingJson): CategoryMapping {
  const ut1 = new Map<string, Target>();
  for (const [cat, t] of Object.entries(json.ut1)) {
    const target = asTarget(t, `ut1.${cat}`);
    if (target) {
      ut1.set(cat, target);
    }
  }
  const wikidata = new Map<string, Target>();
  for (const [qid, [t]] of Object.entries(json.wikidata)) {
    const target = asTarget(t, `wikidata.${qid}`);
    if (target) {
      wikidata.set(qid, target);
    }
  }
  const radarExact = new Map<string, Target | null>();
  for (const [name, t] of Object.entries(json.radar)) {
    radarExact.set(name.toLowerCase(), asTarget(t, `radar.${name}`));
  }
  const patterns = json.radarPatterns.map(
    ([re, t]) => [new RegExp(re, "i"), asTarget(t, `radarPatterns ${re}`)] as const,
  );
  const radarTarget = (name: string): Target | null => {
    const key = name.toLowerCase();
    if (radarExact.has(key)) {
      return radarExact.get(key) ?? null;
    }
    for (const [re, t] of patterns) {
      if (re.test(name)) {
        return t;
      }
    }
    return null;
  };
  return { ut1, wikidata, radarTarget, infrastructure: new Set(json.infrastructureDomains) };
}

const HOST_RE = /^[a-z0-9.-]+$/;

/** Registrable domain of a list entry, or null (IPs, single labels, odd characters). */
export function siteOf(host: string): string | null {
  const h = host.trim().toLowerCase().replace(/\.$/, "");
  if (h.length === 0 || !HOST_RE.test(h) || /^[0-9.]+$/.test(h)) {
    return null;
  }
  return registrableDomainOf(h);
}

/**
 * Tranco CSV (`rank,host` lines) -> registrable domains in rank order, each once,
 * infrastructure domains dropped.
 */
export function reduceTranco(
  csv: string,
  infrastructure: ReadonlySet<string>,
  limit = Number.POSITIVE_INFINITY,
): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const line of csv.split("\n")) {
    const comma = line.indexOf(",");
    if (comma < 0) {
      continue;
    }
    const site = siteOf(line.slice(comma + 1));
    if (site === null || seen.has(site) || infrastructure.has(site)) {
      continue;
    }
    seen.add(site);
    out.push(site);
    if (out.length >= limit) {
      break;
    }
  }
  return out;
}

/** Files of a (gzipped) tar archive; enough of ustar for the UT1 tarball. */
export function* tarEntries(archive: Uint8Array): Generator<{ name: string; data: Uint8Array }> {
  const tar = archive[0] === 0x1f && archive[1] === 0x8b ? gunzipSync(archive) : archive;
  const decoder = new TextDecoder();
  let off = 0;
  let longName: string | null = null;
  while (off + 512 <= tar.length) {
    const header = tar.subarray(off, off + 512);
    if (header.every((b) => b === 0)) {
      break;
    }
    const field = (start: number, len: number) =>
      decoder.decode(header.subarray(start, start + len)).replace(/\0.*$/s, "");
    const size = Number.parseInt(field(124, 12).trim() || "0", 8);
    const type = field(156, 1);
    const prefix = field(345, 155);
    let name = longName ?? (prefix ? `${prefix}/${field(0, 100)}` : field(0, 100));
    longName = null;
    const data = tar.subarray(off + 512, off + 512 + size);
    off += 512 + Math.ceil(size / 512) * 512;
    if (type === "L") {
      longName = decoder.decode(data).replace(/\0.*$/s, "");
      continue;
    }
    if (type === "0" || type === "") {
      name = name.replace(/^\.\//, "");
      yield { name, data };
    }
  }
}

export type Votes = Map<string, Target[]>;

function addVote(votes: Votes, domain: string, target: Target): void {
  const list = votes.get(domain);
  if (list) {
    list.push(target);
  } else {
    votes.set(domain, [target]);
  }
}

/**
 * UT1 `blacklists/<category>/domains` files -> votes. Only entries that are
 * exactly a registrable domain count: a listed subdomain (sites.example.com)
 * says nothing about the whole site.
 */
export function ut1Votes(
  files: Iterable<{ name: string; data: Uint8Array }>,
  mapping: CategoryMapping,
): Votes {
  const votes: Votes = new Map();
  const decoder = new TextDecoder();
  for (const { name, data } of files) {
    const m = /(?:^|\/)([^/]+)\/domains$/.exec(name);
    if (!m) {
      continue;
    }
    const target = mapping.ut1.get(m[1] as string);
    if (!target) {
      continue;
    }
    for (const line of decoder.decode(data).split("\n")) {
      const host = line.trim().toLowerCase();
      if (host.length === 0 || host.startsWith("#")) {
        continue;
      }
      const site = siteOf(host);
      if (site !== null && site === host) {
        addVote(votes, site, target);
      }
    }
  }
  return votes;
}

const WD_URL_RE = /^<https?:\/\/([^/:?#>]+)(?::\d+)?(\/(?:[a-z]{2}(?:[-_][a-z]{2})?\/?)?)?>$/i;
const WD_CLASS_RE = /\/entity\/(Q\d+)>$/;

/**
 * One line of the Wikidata TSV (`?url ?class`, P856 official website and P31
 * instance of) -> the site and class, when the URL is the site's home page.
 */
export function parseWikidataLine(line: string): { site: string; qid: string } | null {
  const tab = line.indexOf("\t");
  if (tab < 0) {
    return null;
  }
  const url = WD_URL_RE.exec(line.slice(0, tab));
  const cls = WD_CLASS_RE.exec(line.slice(tab + 1).trim());
  if (!url || !cls) {
    return null;
  }
  const host = (url[1] as string).toLowerCase();
  const site = siteOf(host);
  if (site === null || (host !== site && host !== `www.${site}`)) {
    return null;
  }
  return { site, qid: cls[1] as string };
}

export function wikidataVotes(
  lines: Iterable<string>,
  mapping: CategoryMapping,
  wanted?: ReadonlySet<string>,
): Votes {
  const votes: Votes = new Map();
  for (const line of lines) {
    addWikidataLine(votes, line, mapping, wanted);
  }
  return votes;
}

export function addWikidataLine(
  votes: Votes,
  line: string,
  mapping: CategoryMapping,
  wanted?: ReadonlySet<string>,
): void {
  const parsed = parseWikidataLine(line);
  if (!parsed || (wanted && !wanted.has(parsed.site))) {
    return;
  }
  const target = mapping.wikidata.get(parsed.qid);
  if (target) {
    addVote(votes, parsed.site, target);
  }
}

/**
 * One source's vote from its categories for a domain: sensitive if any category
 * is sensitive, else the most frequent biome (ties: SITE_TABLE_CLASSES order).
 * Infra and unmapped categories do not vote.
 */
export function sourceVote(targets: readonly (Target | null)[] | undefined): SiteCategory | null {
  if (!targets || targets.length === 0) {
    return null;
  }
  if (targets.includes("sensitive")) {
    return "sensitive";
  }
  let best: SiteCategory | null = null;
  let bestCount = 0;
  for (const biome of SITE_TABLE_CLASSES) {
    const n = targets.filter((t) => t === biome).length;
    if (n > bestCount) {
      best = biome;
      bestCount = n;
    }
  }
  return best;
}

/**
 * Combines the sources' votes: sensitive when any source says so (never
 * playable beats playable); otherwise the biome most sources name, ties broken
 * by SOURCE_ORDER. High confidence when at least two sources agree.
 */
export function combineVotes(
  votes: Partial<Record<SourceName, SiteCategory | null>>,
): { category: SiteCategory; confidence: SiteConfidence } | null {
  const named = SOURCE_ORDER.map((s) => votes[s] ?? null).filter(
    (v): v is SiteCategory => v !== null,
  );
  if (named.length === 0) {
    return null;
  }
  const sensitive = named.filter((v) => v === "sensitive").length;
  if (sensitive > 0) {
    return { category: "sensitive", confidence: sensitive >= 2 ? "high" : "low" };
  }
  let best = named[0] as SiteCategory;
  let bestCount = 0;
  for (const v of named) {
    const n = named.filter((x) => x === v).length;
    if (n > bestCount) {
      best = v;
      bestCount = n;
    }
  }
  return { category: best, confidence: bestCount >= 2 ? "high" : "low" };
}

// ---- Cloudflare Radar cache ----

/** domain -> when it was last asked (YYYY-MM-DD) and the category names Radar gave. */
export type RadarCache = Map<string, { checked: string; categories: string[] }>;

/** Cache file: one `domain<TAB>YYYY-MM-DD<TAB>cat|cat` line per domain, sorted. */
export function parseRadarCache(text: string): RadarCache {
  const cache: RadarCache = new Map();
  for (const line of text.split("\n")) {
    const [domain, checked, cats] = line.split("\t");
    if (!domain || !checked || domain.startsWith("#")) {
      continue;
    }
    cache.set(domain, { checked, categories: cats ? cats.split("|").filter(Boolean) : [] });
  }
  return cache;
}

export function serializeRadarCache(cache: RadarCache): string {
  const lines = [...cache.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([d, e]) => `${d}\t${e.checked}\t${e.categories.join("|")}`);
  return `# Cloudflare Radar content categories (CC BY-NC 4.0), domain/checked/categories\n${lines.join("\n")}\n`;
}

/** Category names from a `/radar/ranking/domain/{domain}` response body. */
export function parseRadarResponse(body: unknown): string[] {
  const result = (body as { result?: Record<string, unknown> } | null)?.result;
  if (!result || typeof result !== "object") {
    return [];
  }
  const names: string[] = [];
  for (const [key, value] of Object.entries(result)) {
    if (!key.startsWith("details")) {
      continue;
    }
    const cats = (value as { categories?: Array<{ name?: unknown }> } | null)?.categories;
    for (const c of cats ?? []) {
      if (typeof c?.name === "string" && !names.includes(c.name)) {
        names.push(c.name);
      }
    }
  }
  return names;
}

export const RADAR_RECHECK_DAYS = 56;

function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
}

/**
 * Which domains to ask Radar about this run: never-asked domains in rank order
 * first, then ones last asked RADAR_RECHECK_DAYS or more ago, oldest first (so
 * each domain is re-checked about every 8 weeks once the cache is full).
 */
export function radarQueue(seed: readonly string[], cache: RadarCache, today: string): string[] {
  const fresh: string[] = [];
  const stale: Array<[string, string]> = [];
  for (const d of seed) {
    const e = cache.get(d);
    if (!e) {
      fresh.push(d);
    } else if (daysBetween(e.checked, today) >= RADAR_RECHECK_DAYS) {
      stale.push([e.checked, d]);
    }
  }
  stale.sort(([a, da], [b, db]) => (a < b ? -1 : a > b ? 1 : da < db ? -1 : 1));
  return [...fresh, ...stale.map(([, d]) => d)];
}

// ---- The table ----

export type BuildInputs = {
  /** Seed domains in rank order (reduceTranco output). */
  seed: readonly string[];
  ut1: Votes;
  wikidata: Votes;
  radar?: RadarCache;
  mapping: CategoryMapping;
  /** UTC build date, YYYY-MM-DD. */
  date: string;
};

export type BuildStats = {
  date: string;
  seed: number;
  entries: number;
  bytes: number;
  collisionsDropped: number;
  byCategory: Record<string, number>;
  highConfidence: number;
  coverage: Record<string, number>;
  sources: string[];
  unmappedRadar: Record<string, number>;
};

export function buildSiteTable(inputs: BuildInputs): { bytes: Uint8Array; stats: BuildStats } {
  const { seed, mapping } = inputs;
  const radarVotes: Votes = new Map();
  const unmappedRadar: Record<string, number> = {};
  if (inputs.radar) {
    for (const [domain, entry] of inputs.radar) {
      const targets: Target[] = [];
      for (const name of entry.categories) {
        const t = mapping.radarTarget(name);
        if (t) {
          targets.push(t);
        } else {
          unmappedRadar[name] = (unmappedRadar[name] ?? 0) + 1;
        }
      }
      radarVotes.set(domain, targets);
    }
  }
  const byHash = new Map<number, { rank: number; value: number }>();
  const byCategory: Record<string, number> = {};
  let high = 0;
  let collisionsDropped = 0;
  const inTable: boolean[] = [];
  seed.forEach((domain, rank) => {
    const combined = combineVotes({
      radar: sourceVote(radarVotes.get(domain)),
      wikidata: sourceVote(inputs.wikidata.get(domain)),
      ut1: sourceVote(inputs.ut1.get(domain)),
    });
    inTable[rank] = false;
    if (!combined) {
      return;
    }
    const hash = siteTableHash(domain);
    if (byHash.has(hash)) {
      // Two seed domains share a hash: the higher-ranked one keeps the slot.
      collisionsDropped++;
      return;
    }
    byHash.set(hash, { rank, value: encodeSiteValue(combined.category, combined.confidence) });
    inTable[rank] = true;
    byCategory[combined.category] = (byCategory[combined.category] ?? 0) + 1;
    if (combined.confidence === "high") {
      high++;
    }
  });
  const entries: SiteTableEntry[] = [...byHash.entries()].map(([hash, e]) => ({
    hash,
    value: e.value,
  }));
  let sources = SITE_TABLE_SOURCE.tranco;
  const sourceNames = ["tranco"];
  if (inputs.ut1.size > 0) {
    sources |= SITE_TABLE_SOURCE.ut1;
    sourceNames.push("ut1");
  }
  if (inputs.wikidata.size > 0) {
    sources |= SITE_TABLE_SOURCE.wikidata;
    sourceNames.push("wikidata");
  }
  if (inputs.radar && inputs.radar.size > 0) {
    sources |= SITE_TABLE_SOURCE.radar;
    sourceNames.push("radar");
  }
  const buildDate = Number(inputs.date.replaceAll("-", ""));
  const bytes = encodeSiteTable(entries, { buildDate, sources });
  const coverage: Record<string, number> = {};
  for (const n of [1_000, 10_000, 100_000, 1_000_000]) {
    if (seed.length * 1.1 >= n || n === 1_000) {
      const top = inTable.slice(0, Math.min(n, seed.length));
      coverage[`top${n}`] = Number(
        (top.filter(Boolean).length / Math.max(1, top.length)).toFixed(4),
      );
    }
  }
  return {
    bytes,
    stats: {
      date: inputs.date,
      seed: seed.length,
      entries: entries.length,
      bytes: bytes.length,
      collisionsDropped,
      byCategory,
      highConfidence: high,
      coverage,
      sources: sourceNames,
      unmappedRadar,
    },
  };
}
