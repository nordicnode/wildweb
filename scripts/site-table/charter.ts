// Builds the living villages Charter (ADR-0521, docs/design/living-villages/villages.md §1):
// the season-sealed list of chartered sites, written to data/charter.json.
//
//   node --import ./scripts/art/ts-hooks.mjs scripts/site-table/charter.ts \
//     --ranks <tranco csv|zip> [--site-table data/site-table.bin] \
//     [--ut1 <blacklists.tgz>] [--radar-cache <tsv>] [--deny <json>] \
//     [--previous data/charter.json] [--out data/charter.json] \
//     [--season N] [--date YYYY-MM-DD]
//
// Inputs: the top-10k rank list (`rank,host` lines, one per Tranco host; pass the
// season's 28-day median rank in the same shape), the site table (biome and
// confidence), the curated list (`data/domains.json`) and the 24 landmarks
// (`LANDMARKS` in shared/src/worldmap.ts). A site is chartered when it is
// curated, or in the top 10k with a high-confidence non-sensitive biome and not
// on the infrastructure list; the takedown denylist removes it entirely. A site
// chartered earlier in the same year stays chartered (append-only, tier may
// drop). Categories come from the Radar cache and UT1 labels through the
// `villageCategory` block in data/site-categories.json, else "none".

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { BIOMES } from "../../shared/src/constants.ts";
import { createRng } from "../../shared/src/rng.ts";
import { decodeSiteTable, lookupSite, type SiteLookup } from "../../shared/src/site-table.ts";
import type { BiomeId } from "../../shared/src/types.ts";
import {
  CHARTER_FORMAT,
  type Charter,
  type CharterEntry,
  parseCharter,
  serializeCharter,
} from "../../shared/src/village/charter.ts";
import {
  rankBucketFor,
  sealTier,
  VILLAGE_CATEGORIES,
  VILLAGE_CATEGORY_NONE,
  type VillageCategory,
  type VillageTier,
} from "../../shared/src/village/tier.ts";
import { LANDMARKS } from "../../shared/src/worldmap.ts";
import { parseRadarCache, siteOf, tarEntries } from "./lib.ts";

const REPO_ROOT = fileURLToPath(new URL("../..", import.meta.url));
const TRANCO_URL = "https://tranco-list.eu/top-1m.csv.zip";
const UT1_URL = "https://dsi.ut-capitole.fr/blacklists/download/blacklists.tar.gz";
export const CHARTER_RANK_LIMIT = 10_000;

export interface VillageCategoryMapping {
  radar: Record<string, string>;
  ut1: Record<string, string>;
}

export interface BuildCharterInput {
  /** Registrable domain -> season median rank (smallest rank wins). */
  ranks: ReadonlyMap<string, number>;
  /** Site table lookup: biome and confidence for a registrable domain. */
  lookup: (domain: string) => SiteLookup;
  /** Curated domain -> biome (data/domains.json). */
  curated: Readonly<Record<string, BiomeId>>;
  /** The 24 capital domains (LANDMARKS). */
  capitals: ReadonlySet<string>;
  /** CDN, ads and tracker domains that are never chartered. */
  infrastructure: ReadonlySet<string>;
  /** Takedown denylist (data/charter-deny.json): never chartered. */
  deny?: ReadonlySet<string>;
  /** Domain -> signature category from Radar and UT1 labels. */
  categories?: ReadonlyMap<string, VillageCategory>;
  /** Last season's Charter, for hysteresis and the append-only rule. */
  previous?: Charter | null;
  season: number;
  /** ISO day (YYYY-MM-DD) the Charter is sealed. */
  sealed: string;
  /** Highest rank that is chartered (default 10,000). */
  rankLimit?: number;
}

/** `rank,host` lines -> registrable domain -> best (lowest) rank. */
export function parseRanks(csv: string): Map<string, number> {
  const ranks = new Map<string, number>();
  for (const line of csv.split("\n")) {
    const comma = line.indexOf(",");
    if (comma < 0) {
      continue;
    }
    const rank = Number(line.slice(0, comma));
    if (!Number.isFinite(rank) || rank < 1) {
      continue;
    }
    const site = siteOf(line.slice(comma + 1));
    if (site === null) {
      continue;
    }
    const best = ranks.get(site);
    if (best === undefined || rank < best) {
      ranks.set(site, rank);
    }
  }
  return ranks;
}

const BIOME_IDS = Object.keys(BIOMES) as BiomeId[];

function isBiomeId(value: unknown): value is BiomeId {
  return typeof value === "string" && Object.hasOwn(BIOMES, value);
}

/** Same fallback the classifier uses for a site the table does not know. */
function hashedBiome(domain: string): BiomeId {
  const rng = createRng(`biome:v2:${domain}`);
  return BIOME_IDS[rng.nextInt(0, BIOME_IDS.length)] as BiomeId;
}

/** Picks one category from the mapped labels: Radar then UT1, in category order. */
export function pickVillageCategory(
  radarLabels: readonly string[],
  ut1Labels: readonly string[],
  mapping: VillageCategoryMapping,
): VillageCategory {
  const found: VillageCategory[] = [];
  for (const label of radarLabels) {
    const c = mapping.radar[label];
    if (c !== undefined && (VILLAGE_CATEGORIES as readonly string[]).includes(c)) {
      found.push(c as VillageCategory);
    }
  }
  if (found.length === 0) {
    for (const label of ut1Labels) {
      const c = mapping.ut1[label];
      if (c !== undefined && (VILLAGE_CATEGORIES as readonly string[]).includes(c)) {
        found.push(c as VillageCategory);
      }
    }
  }
  if (found.length === 0) {
    return VILLAGE_CATEGORY_NONE;
  }
  return found.sort(
    (a, b) =>
      (VILLAGE_CATEGORIES as readonly string[]).indexOf(a) -
      (VILLAGE_CATEGORIES as readonly string[]).indexOf(b),
  )[0] as VillageCategory;
}

/** UT1 blacklist archives -> domain -> category labels (the archive's folder name). */
export function ut1CategoryLabels(
  files: Iterable<{ name: string; data: Uint8Array }>,
): Map<string, string[]> {
  const labels = new Map<string, string[]>();
  const decoder = new TextDecoder();
  for (const { name, data } of files) {
    const m = /(?:^|\/)([^/]+)\/domains$/.exec(name);
    if (!m) {
      continue;
    }
    const label = m[1] as string;
    for (const line of decoder.decode(data).split("\n")) {
      const host = line.trim().toLowerCase();
      if (host.length === 0 || host.startsWith("#")) {
        continue;
      }
      const site = siteOf(host);
      if (site !== null && site === host) {
        const list = labels.get(site);
        if (list) {
          list.push(label);
        } else {
          labels.set(site, [label]);
        }
      }
    }
  }
  return labels;
}

/** Builds the Charter from fixed inputs. Pure: no network and no file system. */
export function buildCharter(input: BuildCharterInput): Charter {
  const rankLimit = input.rankLimit ?? CHARTER_RANK_LIMIT;
  const deny = input.deny ?? new Set<string>();
  const previousYear = input.previous?.sealed.slice(0, 4);
  const sameYear = previousYear === input.sealed.slice(0, 4);
  const previousTier = new Map<string, VillageTier>();
  const previousBiome = new Map<string, BiomeId>();
  if (sameYear && input.previous) {
    for (const entry of input.previous.entries) {
      previousTier.set(entry.domain, entry.tier);
      previousBiome.set(entry.domain, entry.biome);
    }
  }

  const entries = new Map<string, CharterEntry>();
  const denied = (domain: string) => deny.has(domain) || input.infrastructure.has(domain);
  const biomeOf = (domain: string): BiomeId | null => {
    const curatedBiome = input.curated[domain];
    if (isBiomeId(curatedBiome)) {
      return curatedBiome;
    }
    const looked = input.lookup(domain);
    if (looked.biome === "sensitive") {
      return null;
    }
    if (looked.biome !== null && looked.confidence === "high") {
      return looked.biome;
    }
    return hashedBiome(domain);
  };

  const add = (domain: string, biome: BiomeId, rank: number | null): void => {
    if (entries.has(domain) || denied(domain)) {
      return;
    }
    const curated = Object.hasOwn(input.curated, domain);
    const tier = sealTier({
      rank,
      curated,
      capital: input.capitals.has(domain),
      previous: previousTier.get(domain),
    });
    if (tier < 1) {
      return;
    }
    const category = input.categories?.get(domain) ?? VILLAGE_CATEGORY_NONE;
    entries.set(domain, { domain, biome, category, tier, rankBucket: rankBucketFor(rank) });
  };

  const ranked = [...input.ranks.entries()]
    .filter(([, rank]) => rank <= rankLimit)
    .sort((a, b) => a[1] - b[1]);
  for (const [domain, rank] of ranked) {
    const biome = biomeOf(domain);
    if (biome === null) {
      continue;
    }
    add(domain, biome, rank);
  }

  for (const [domain, biome] of Object.entries(input.curated)) {
    if (isBiomeId(biome)) {
      add(domain, biome, input.ranks.get(domain) ?? null);
    }
  }

  if (sameYear) {
    for (const domain of previousTier.keys()) {
      if (entries.has(domain) || denied(domain)) {
        continue;
      }
      const biome = biomeOf(domain) ?? previousBiome.get(domain) ?? null;
      if (biome === null) {
        continue;
      }
      add(domain, biome, input.ranks.get(domain) ?? null);
    }
  }

  return {
    format: CHARTER_FORMAT,
    season: input.season,
    sealed: input.sealed,
    entries: [...entries.values()].sort((a, b) =>
      a.domain < b.domain ? -1 : a.domain > b.domain ? 1 : 0,
    ),
  };
}

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

async function download(url: string, file: string): Promise<string> {
  if (existsSync(file)) {
    return file;
  }
  console.log(`downloading ${url}`);
  const response = await fetch(url, {
    headers: { "user-agent": "WildwebCharter/1.0 (charter builder)" },
  });
  if (!response.ok) {
    throw new Error(`${url}: HTTP ${response.status}`);
  }
  writeFileSync(file, Buffer.from(await response.arrayBuffer()));
  return file;
}

function readRanks(file: string): string {
  return file.endsWith(".zip")
    ? execFileSync("unzip", ["-p", file], { maxBuffer: 1 << 30 }).toString("utf8")
    : readFileSync(file, "utf8");
}

async function main(): Promise<void> {
  const work = arg("work") ?? path.join(tmpdir(), "wildweb-charter");
  mkdirSync(work, { recursive: true });
  const sealed = arg("date") ?? new Date().toISOString().slice(0, 10);
  const season = Number(arg("season") ?? 1);
  const ranksFile = arg("ranks") ?? (await download(TRANCO_URL, path.join(work, "tranco.zip")));
  const mappingJson = JSON.parse(
    readFileSync(path.join(REPO_ROOT, "data/site-categories.json"), "utf8"),
  ) as {
    infrastructureDomains: string[];
    villageCategory?: VillageCategoryMapping;
  };
  const categoriesMapping: VillageCategoryMapping = mappingJson.villageCategory ?? {
    radar: {},
    ut1: {},
  };
  const curated = JSON.parse(
    readFileSync(path.join(REPO_ROOT, "data/domains.json"), "utf8"),
  ) as Record<string, BiomeId>;
  const siteTable = decodeSiteTable(
    readFileSync(arg("site-table") ?? path.join(REPO_ROOT, "data/site-table.bin")),
  );
  const previousFile = arg("previous") ?? path.join(REPO_ROOT, "data/charter.json");
  const previous = existsSync(previousFile)
    ? parseCharter(readFileSync(previousFile, "utf8"))
    : null;
  const denyFile = arg("deny") ?? path.join(REPO_ROOT, "data/charter-deny.json");
  const deny = new Set<string>(
    existsSync(denyFile) ? (JSON.parse(readFileSync(denyFile, "utf8")) as string[]) : [],
  );

  const ut1File = arg("ut1") ?? (await download(UT1_URL, path.join(work, "ut1.tgz")));
  const ut1Labels = ut1CategoryLabels(tarEntries(readFileSync(ut1File)));
  const radarCacheFile = arg("radar-cache");
  const radarCache =
    radarCacheFile && existsSync(radarCacheFile)
      ? parseRadarCache(readFileSync(radarCacheFile, "utf8"))
      : null;

  const ranks = parseRanks(readRanks(ranksFile));
  const wanted = new Set<string>();
  for (const [domain, rank] of ranks) {
    if (rank <= CHARTER_RANK_LIMIT) {
      wanted.add(domain);
    }
  }
  for (const domain of Object.keys(curated)) {
    wanted.add(domain);
  }
  const categories = new Map<string, VillageCategory>();
  for (const domain of wanted) {
    const category = pickVillageCategory(
      radarCache?.get(domain)?.categories ?? [],
      ut1Labels.get(domain) ?? [],
      categoriesMapping,
    );
    if (category !== VILLAGE_CATEGORY_NONE) {
      categories.set(domain, category);
    }
  }

  const charter = buildCharter({
    ranks,
    lookup: (domain) => lookupSite(domain, siteTable),
    curated,
    capitals: new Set(LANDMARKS.map((l) => l.domain)),
    infrastructure: new Set(mappingJson.infrastructureDomains),
    deny,
    categories,
    previous,
    season,
    sealed,
  });
  const out = arg("out") ?? path.join(REPO_ROOT, "data/charter.json");
  writeFileSync(out, serializeCharter(charter));
  const tiers = [0, 0, 0, 0, 0];
  for (const entry of charter.entries) {
    tiers[entry.tier] = (tiers[entry.tier] ?? 0) + 1;
  }
  console.log(
    `charter: ${charter.entries.length} sites (season ${charter.season}, sealed ${charter.sealed}); ` +
      `tiers ${tiers.join("/")} (hamlet/village/town/city/capital); categories ${categories.size}`,
  );
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error: unknown) => {
    console.error(error);
    process.exit(1);
  });
}
