// Trains the page-signal Naive Bayes for site sorting v2 (ADR-0131) and writes
// data/page-nb.bin. Offline only: players never run this, and nothing it fetches
// ships except the trained weights.
//
//   node --import ./scripts/art/ts-hooks.mjs scripts/train-page-nb.ts labels [--per-class 220]
//   node --import ./scripts/art/ts-hooks.mjs scripts/train-page-nb.ts crawl  [--budget 100] [--concurrency 12]
//   node --import ./scripts/art/ts-hooks.mjs scripts/train-page-nb.ts train
//
// 1. labels: builds .cache/page-nb/labels.csv from data/site-categories.json
//    (the same category mapping the site table uses, ADR-0130): UT1 category
//    lists (CC BY-SA 4.0), Wikidata official websites by type (CC0) and the
//    curated hand list (data/domains.json). Every domain in data/eval-domains.csv
//    is left out, so the eval set stays unseen. A fixed hash order picks the
//    sample, so the same sources give the same labels.
// 2. crawl: fetches each labelled homepage once, politely: a named User-Agent,
//    robots.txt honoured for "/", 8 s timeout, first 512 KB only, a few requests
//    at a time. Extracted signals (not the HTML) go to .cache/page-nb/pages.jsonl.
//    Resumable: run it again until it reports nothing left (each run stops after
//    --budget seconds so it fits a short shell session).
// 3. train: trains on the cached signals and writes data/page-nb.bin.
//
// Bigger model: raise --per-class (UT1 alone has tens of thousands of shopping
// and press domains), run crawl until done on a machine with time, then train.

import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  fnv1a,
  PAGE_CLASSES,
  type PageClass,
  type PageSignals,
  trainPageNb,
} from "../shared/src/page-classify";
import { signalsFromHtml } from "../shared/src/page-signals-html";
import { registrableDomainOf } from "../shared/src/public-suffix";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const cacheDir = path.join(root, ".cache/page-nb");
const labelsFile = path.join(cacheDir, "labels.csv");
const pagesFile = path.join(cacheDir, "pages.jsonl");
const modelFile = path.join(root, "data/page-nb.bin");
const UA =
  "WildwebPageNB/0.1 (+https://github.com/wildweb-dev/wildweb; one-off homepage fetch to train an on-device site classifier)";
const MAX_BYTES = 512 * 1024;

type Label = { domain: string; label: PageClass; source: string };
export type PageRecord = {
  domain: string;
  label: PageClass;
  source: string;
  signals?: PageSignals;
};

function arg(name: string, fallback: number): number {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? Number(process.argv[i + 1]) : fallback;
}

function regDomain(hostOrUrl: string): string | null {
  let host = hostOrUrl.trim().toLowerCase();
  try {
    if (host.includes("/")) host = new URL(host.includes("://") ? host : `http://${host}`).hostname;
  } catch {
    return null;
  }
  host = host.replace(/^www\./, "").replace(/\.$/, "");
  if (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(host)) return null;
  return registrableDomainOf(host);
}

export function evalDomains(): Set<string> {
  const csv = readFileSync(path.join(root, "data/eval-domains.csv"), "utf8");
  return new Set(
    csv
      .split("\n")
      .slice(1)
      .map((l) => l.split(",")[0]?.trim())
      .filter((d): d is string => Boolean(d)),
  );
}

async function ut1Domains(category: string): Promise<string[]> {
  const tgz = path.join(cacheDir, `ut1-${category}.tar.gz`);
  if (!existsSync(tgz)) {
    const res = await fetch(`https://dsi.ut-capitole.fr/blacklists/download/${category}.tar.gz`, {
      headers: { "User-Agent": UA },
      signal: AbortSignal.timeout(60_000),
    });
    if (!res.ok) throw new Error(`UT1 ${category}: HTTP ${res.status}`);
    writeFileSync(tgz, Buffer.from(await res.arrayBuffer()));
  }
  const out = execFileSync("tar", ["-xzOf", tgz, `${category}/domains`], {
    maxBuffer: 256 * 1024 * 1024,
  });
  return out.toString("utf8").split("\n");
}

async function wikidataSites(qid: string): Promise<string[]> {
  const query = `SELECT ?w WHERE { ?i wdt:P31 wd:${qid}; wdt:P856 ?w } LIMIT 3000`;
  const url = `https://query.wikidata.org/sparql?query=${encodeURIComponent(query)}`;
  const res = await fetch(url, {
    headers: { "User-Agent": UA, Accept: "application/sparql-results+json" },
    signal: AbortSignal.timeout(60_000),
  });
  if (!res.ok) throw new Error(`Wikidata ${qid}: HTTP ${res.status}`);
  const json = (await res.json()) as { results: { bindings: { w: { value: string } }[] } };
  return json.results.bindings.map((b) => b.w.value);
}

function isPageClass(value: unknown): value is PageClass {
  return typeof value === "string" && (PAGE_CLASSES as readonly string[]).includes(value);
}

async function buildLabels(): Promise<void> {
  const perClass = arg("per-class", 220);
  const categories = JSON.parse(
    readFileSync(path.join(root, "data/site-categories.json"), "utf8"),
  ) as {
    ut1: Record<string, unknown>;
    wikidata: Record<string, unknown>;
  };
  const held = evalDomains();
  // candidates[class] = Map<domain, source>; first source to claim a domain wins,
  // and a domain claimed by two classes is dropped as ambiguous.
  const byDomain = new Map<string, Label | null>();
  const add = (raw: string, label: PageClass, source: string) => {
    const d = regDomain(raw);
    if (!d || held.has(d)) return;
    const prev = byDomain.get(d);
    if (prev === undefined) byDomain.set(d, { domain: d, label, source });
    else if (prev && prev.label !== label) byDomain.set(d, null);
  };
  const curated = JSON.parse(readFileSync(path.join(root, "data/domains.json"), "utf8")) as Record<
    string,
    PageClass
  >;
  for (const [d, b] of Object.entries(curated)) add(d, b, "curated");
  for (const [qid, raw] of Object.entries(categories.wikidata)) {
    const label = Array.isArray(raw) ? raw[0] : raw;
    if (!isPageClass(label)) continue;
    try {
      for (const w of await wikidataSites(qid)) add(w, label, `wikidata:${qid}`);
      console.log(`wikidata ${qid} -> ${label}`);
    } catch (e) {
      console.warn(String(e));
    }
  }
  for (const [cat, raw] of Object.entries(categories.ut1)) {
    // "infra" and null are not page classes: infrastructure domains and unknown
    // categories stay out of the training set.
    if (!isPageClass(raw)) continue;
    try {
      for (const d of await ut1Domains(cat)) add(d, raw, `ut1:${cat}`);
      console.log(`ut1 ${cat} -> ${raw}`);
    } catch (e) {
      console.warn(String(e));
    }
  }
  const rows: Label[] = [];
  for (const cls of PAGE_CLASSES) {
    const all = [...byDomain.values()].filter((l): l is Label => l !== null && l.label === cls);
    // Curated first (best labels), then a fixed hash order through the rest, with
    // each source capped so one big list does not crowd out the others.
    const order = (l: Label) => (l.source === "curated" ? 0 : 1) * 2 ** 32 + fnv1a(l.domain);
    all.sort((a, b) => order(a) - order(b));
    const perSource = new Map<string, number>();
    const capPerSource = Math.ceil(perClass / 2);
    const picked: Label[] = [];
    for (const l of all) {
      if (picked.length >= perClass) break;
      const n = perSource.get(l.source) ?? 0;
      if (l.source !== "curated" && n >= capPerSource) continue;
      perSource.set(l.source, n + 1);
      picked.push(l);
    }
    console.log(`${cls}: ${picked.length} of ${all.length}`);
    rows.push(...picked);
  }
  writeFileSync(
    labelsFile,
    `domain,label,source\n${rows.map((r) => `${r.domain},${r.label},${r.source}`).join("\n")}\n`,
  );
  console.log(`wrote ${rows.length} labels to ${path.relative(root, labelsFile)}`);
}

function readLabels(): Label[] {
  return readFileSync(labelsFile, "utf8")
    .split("\n")
    .slice(1)
    .filter(Boolean)
    .map((l) => {
      const [domain = "", label = "", source = ""] = l.split(",");
      return { domain, label: label as PageClass, source };
    });
}

function readPages(): PageRecord[] {
  if (!existsSync(pagesFile)) return [];
  return readFileSync(pagesFile, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l) as PageRecord);
}

async function readCapped(res: Response): Promise<string> {
  const reader = res.body?.getReader();
  if (!reader) return "";
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (total < MAX_BYTES) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    total += value.length;
  }
  await reader.cancel().catch(() => {});
  return new TextDecoder("utf-8", { fatal: false }).decode(
    Buffer.concat(chunks).subarray(0, MAX_BYTES),
  );
}

function robotsBlocksRoot(text: string): boolean {
  let applies = false;
  let blocked = false;
  for (const raw of text.split("\n")) {
    const line = raw.replace(/#.*/, "").trim();
    const [k, ...rest] = line.split(":");
    const v = rest.join(":").trim();
    if (/^user-agent$/i.test(k ?? "")) applies = v === "*" || /wildweb/i.test(v);
    else if (applies && /^disallow$/i.test(k ?? "") && v === "/") blocked = true;
  }
  return blocked;
}

const BOT_WALL =
  /just a moment|attention required|access denied|are you a robot|verify you are human|403 forbidden|captcha|request blocked|not acceptable/i;

/** Fetches one homepage; null when it fails, is not HTML or is a bot wall. */
export async function fetchSignals(domain: string, timeoutMs = 8000): Promise<PageSignals | null> {
  try {
    const robots = await fetch(`https://${domain}/robots.txt`, {
      headers: { "User-Agent": UA },
      signal: AbortSignal.timeout(4000),
    }).catch(() => null);
    if (robots?.ok && robotsBlocksRoot((await readCapped(robots)).slice(0, 65536))) return null;
    const res = await fetch(`https://${domain}/`, {
      headers: { "User-Agent": UA, Accept: "text/html", "Accept-Language": "en;q=0.9,*;q=0.5" },
      redirect: "follow",
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok || !(res.headers.get("content-type") ?? "").includes("html")) return null;
    const html = await readCapped(res);
    if (html.length < 600) return null;
    const s = signalsFromHtml(html);
    if (!s.title || BOT_WALL.test(s.title)) return null;
    return s;
  } catch {
    return null;
  }
}

async function crawl(): Promise<void> {
  mkdirSync(cacheDir, { recursive: true });
  const budgetMs = arg("budget", 100) * 1000;
  const concurrency = arg("concurrency", 12);
  const done = new Set(readPages().map((p) => p.domain));
  const todo = readLabels().filter((l) => !done.has(l.domain));
  // Interleave classes so a short run still covers all of them.
  todo.sort((a, b) => fnv1a(a.domain) - fnv1a(b.domain));
  const deadline = Date.now() + budgetMs;
  let next = 0;
  let ok = 0;
  let tried = 0;
  const worker = async () => {
    while (next < todo.length && Date.now() < deadline - 9000) {
      const l = todo[next++];
      if (!l) break;
      const signals = await fetchSignals(l.domain);
      tried++;
      if (signals) ok++;
      const rec: PageRecord = signals ? { ...l, signals } : { ...l };
      appendFileSync(pagesFile, `${JSON.stringify(rec)}\n`);
    }
  };
  await Promise.all(Array.from({ length: concurrency }, worker));
  console.log(`crawl: ${ok}/${tried} usable this run, ${todo.length - tried} left`);
}

function train(): void {
  const pages = readPages().filter((p) => p.signals?.title);
  const held = evalDomains();
  const docs = pages
    .filter((p) => !held.has(p.domain))
    .sort((a, b) => (a.domain < b.domain ? -1 : a.domain > b.domain ? 1 : 0))
    .map((p) => ({ label: p.label, signals: p.signals as PageSignals }));
  const bytes = trainPageNb(docs);
  writeFileSync(modelFile, bytes);
  const per = PAGE_CLASSES.map((c) => `${c} ${docs.filter((d) => d.label === c).length}`).join(
    ", ",
  );
  console.log(
    `trained on ${docs.length} pages (${per}); wrote ${bytes.length} bytes to data/page-nb.bin`,
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const cmd = process.argv[2];
  mkdirSync(cacheDir, { recursive: true });
  if (cmd === "labels") await buildLabels();
  else if (cmd === "crawl") await crawl();
  else if (cmd === "train") train();
  else {
    console.error("usage: train-page-nb.ts labels|crawl|train");
    process.exit(1);
  }
}
