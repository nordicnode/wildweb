// Builds the site category table (site sorting v2, ADR-0130).
//
//   node --import ./scripts/art/ts-hooks.mjs scripts/site-table/build.ts \
//     --out <dir> [--work <download dir>] [--tranco <csv|zip>] [--ut1 <tgz>] \
//     [--wikidata <tsv>] [--radar-cache <tsv>] [--seed-limit N] [--date YYYY-MM-DD]
//
// Writes <out>/site-table.bin, <out>/site-table.json (stats) and, when Radar was
// used, <out>/radar-cache.tsv. Inputs that are not given are downloaded into
// --work (default: a temp dir):
//   Tranco top-1M        https://tranco-list.eu/top-1m.csv.zip
//   UT1 blacklists       https://dsi.ut-capitole.fr/blacklists/download/blacklists.tar.gz
//   Wikidata P856 + P31  QLever SPARQL endpoint (https://qlever.dev/api/wikidata)
// Cloudflare Radar is asked only when RADAR_API_TOKEN is set, under 1,200
// requests per 5 minutes, for at most RADAR_BUDGET_MINUTES (default 40) per run,
// never-asked domains first (rank order), then entries older than 8 weeks.
// Radar is asked only about the top RADAR_SEED_LIMIT (default 200,000) seed domains.

import { execFileSync } from "node:child_process";
import { createReadStream, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import {
  addWikidataLine,
  buildSiteTable,
  type CategoryMappingJson,
  loadMapping,
  parseRadarCache,
  parseRadarResponse,
  type RadarCache,
  radarQueue,
  reduceTranco,
  serializeRadarCache,
  tarEntries,
  ut1Votes,
  type Votes,
} from "./lib.ts";

const REPO_ROOT = fileURLToPath(new URL("../..", import.meta.url));
const UA = "WildwebSiteTable/1.0 (+https://github.com/wildweb-dev/wildweb; site category table)";
const TRANCO_URL = "https://tranco-list.eu/top-1m.csv.zip";
const UT1_URL = "https://dsi.ut-capitole.fr/blacklists/download/blacklists.tar.gz";
const QLEVER_URL = "https://qlever.dev/api/wikidata";
const WIKIDATA_QUERY =
  "PREFIX wdt: <http://www.wikidata.org/prop/direct/> SELECT ?url ?class WHERE { ?item wdt:P856 ?url . ?item wdt:P31 ?class }";
const RADAR_URL = "https://api.cloudflare.com/client/v4/radar/ranking/domain/";
/** 260 ms between requests = at most ~1,154 per 5 minutes (limit 1,200). */
const RADAR_INTERVAL_MS = 260;

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

async function download(url: string, file: string, init: RequestInit = {}): Promise<string> {
  if (existsSync(file)) {
    return file;
  }
  console.log(`downloading ${url}`);
  const response = await fetch(url, {
    ...init,
    headers: { "user-agent": UA, ...(init.headers ?? {}) },
  });
  if (!response.ok) {
    throw new Error(`${url}: HTTP ${response.status}`);
  }
  writeFileSync(file, Buffer.from(await response.arrayBuffer()));
  return file;
}

function readTranco(file: string): string {
  if (file.endsWith(".zip")) {
    return execFileSync("unzip", ["-p", file], { maxBuffer: 1 << 30 }).toString("utf8");
  }
  return readFileSync(file, "utf8");
}

async function readWikidata(
  file: string,
  mapping: ReturnType<typeof loadMapping>,
  wanted: ReadonlySet<string>,
): Promise<Votes> {
  const votes: Votes = new Map();
  const rl = createInterface({
    input: createReadStream(file),
    crlfDelay: Number.POSITIVE_INFINITY,
  });
  for await (const line of rl) {
    addWikidataLine(votes, line, mapping, wanted);
  }
  return votes;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function fillRadar(
  token: string,
  seed: readonly string[],
  cache: RadarCache,
  today: string,
  budgetMs: number,
): Promise<number> {
  const queue = radarQueue(seed, cache, today);
  const deadline = Date.now() + budgetMs;
  let asked = 0;
  let next = Date.now();
  for (const domain of queue) {
    if (Date.now() >= deadline) {
      break;
    }
    const wait = next - Date.now();
    if (wait > 0) {
      await sleep(wait);
    }
    next = Date.now() + RADAR_INTERVAL_MS;
    const response = await fetch(`${RADAR_URL}${encodeURIComponent(domain)}`, {
      headers: { authorization: `Bearer ${token}`, "user-agent": UA },
    });
    if (response.status === 429) {
      console.log("radar: rate limited, waiting 60 s");
      await sleep(60_000);
      continue;
    }
    if (response.status === 401 || response.status === 403) {
      throw new Error(`radar: token refused (HTTP ${response.status})`);
    }
    asked++;
    const categories = response.ok ? parseRadarResponse(await response.json()) : [];
    if (response.ok || response.status === 404 || response.status === 400) {
      cache.set(domain, { checked: today, categories });
    }
    if (asked % 1000 === 0) {
      console.log(`radar: ${asked} asked, ${queue.length - asked} queued`);
    }
  }
  console.log(`radar: asked ${asked} of ${queue.length} queued`);
  return asked;
}

async function main(): Promise<void> {
  const out = arg("out") ?? path.join(REPO_ROOT, "data");
  const work = arg("work") ?? path.join(tmpdir(), "wildweb-site-table");
  mkdirSync(out, { recursive: true });
  mkdirSync(work, { recursive: true });
  const date = arg("date") ?? new Date().toISOString().slice(0, 10);
  const seedLimit = Number(arg("seed-limit") ?? Number.POSITIVE_INFINITY);
  const mapping = loadMapping(
    JSON.parse(
      readFileSync(path.join(REPO_ROOT, "data/site-categories.json"), "utf8"),
    ) as CategoryMappingJson,
  );

  const trancoFile = arg("tranco") ?? (await download(TRANCO_URL, path.join(work, "tranco.zip")));
  const seed = reduceTranco(readTranco(trancoFile), mapping.infrastructure, seedLimit);
  console.log(`seed: ${seed.length} registrable domains`);
  const wanted = new Set(seed);

  const ut1File = arg("ut1") ?? (await download(UT1_URL, path.join(work, "ut1.tgz")));
  const ut1 = ut1Votes(tarEntries(readFileSync(ut1File)), mapping);
  console.log(`ut1: ${ut1.size} categorised registrable domains`);

  const wdFile =
    arg("wikidata") ??
    (await download(QLEVER_URL, path.join(work, "wikidata.tsv"), {
      method: "POST",
      headers: {
        accept: "text/tab-separated-values",
        "content-type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({ query: WIKIDATA_QUERY }).toString(),
    }));
  const wikidata = await readWikidata(wdFile, mapping, wanted);
  console.log(`wikidata: ${wikidata.size} seed domains with a mapped class`);

  let radar: RadarCache | undefined;
  const cacheFile = arg("radar-cache");
  const token = process.env.RADAR_API_TOKEN;
  if (cacheFile && existsSync(cacheFile)) {
    radar = parseRadarCache(readFileSync(cacheFile, "utf8"));
  }
  if (token) {
    radar ??= new Map();
    const radarSeed = seed
      .slice(0, Number(process.env.RADAR_SEED_LIMIT ?? 200_000))
      // UT1 already says these are ads/CDNs/redirectors: do not spend requests on them.
      .filter((d) => {
        const targets = ut1.get(d);
        return !targets?.every((t) => t === "infra");
      });
    const minutes = Number(process.env.RADAR_BUDGET_MINUTES ?? 40);
    await fillRadar(token, radarSeed, radar, date, minutes * 60_000);
  } else {
    console.log("radar: RADAR_API_TOKEN not set, skipped");
  }
  if (radar) {
    writeFileSync(path.join(out, "radar-cache.tsv"), serializeRadarCache(radar));
  }

  const { bytes, stats } = buildSiteTable({
    seed,
    ut1,
    wikidata,
    mapping,
    date,
    ...(radar ? { radar } : {}),
  });
  writeFileSync(path.join(out, "site-table.bin"), bytes);
  writeFileSync(path.join(out, "site-table.json"), `${JSON.stringify(stats, null, 2)}\n`);
  console.log(JSON.stringify(stats, null, 2));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error: unknown) => {
    console.error(error);
    process.exit(1);
  });
}
