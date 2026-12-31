// Evaluates the page-signal scorer (ADR-0131) on the hand-labelled eval set.
//
//   node --import ./scripts/art/ts-hooks.mjs scripts/eval-page-classify.ts            # offline, saved signals
//   node --import ./scripts/art/ts-hooks.mjs scripts/eval-page-classify.ts --refresh  # re-fetch homepages first
//
// data/eval-domains.csv lists `domain,label` (label = a biome or `sensitive`).
// Those domains are never used for training (scripts/train-page-nb.ts skips them).
// data/eval-signals.json keeps the signals read from each homepage (null when the
// fetch failed or hit a bot wall), so the eval runs offline and deterministically.
// The HTML fixtures under shared/test/fixtures/pages are scored too.
// Prints, for full signals and for title only: accuracy on answered pages,
// abstain rate, overall accuracy and a confusion matrix.

import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  classifyPage,
  PAGE_CLASSES,
  type PageClass,
  type PageSignals,
  parsePageNb,
} from "../shared/src/page-classify";
import { signalsFromHtml } from "../shared/src/page-signals-html";
import { fetchSignals } from "./train-page-nb";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const signalsFile = path.join(root, "data/eval-signals.json");
const fixturesDir = path.join(root, "shared/test/fixtures/pages");

type Case = { name: string; label: PageClass; signals: PageSignals };

const labels = readFileSync(path.join(root, "data/eval-domains.csv"), "utf8")
  .split("\n")
  .slice(1)
  .filter(Boolean)
  .map((l) => {
    const [domain = "", label = ""] = l.split(",");
    return { domain: domain.trim(), label: label.trim() as PageClass };
  });

if (process.argv.includes("--refresh")) {
  const out: Record<string, PageSignals | null> = {};
  let next = 0;
  const worker = async () => {
    while (next < labels.length) {
      const row = labels[next++];
      if (!row) break;
      const { domain } = row;
      out[domain] = await fetchSignals(domain, 10_000);
    }
  };
  await Promise.all(Array.from({ length: 12 }, worker));
  const sorted = Object.fromEntries(labels.map((l) => [l.domain, out[l.domain] ?? null]));
  writeFileSync(signalsFile, `${JSON.stringify(sorted, null, 1)}\n`);
}

const saved = JSON.parse(readFileSync(signalsFile, "utf8")) as Record<string, PageSignals | null>;
const model = parsePageNb(new Uint8Array(readFileSync(path.join(root, "data/page-nb.bin"))));

const cases: Case[] = [];
let unreachable = 0;
for (const { domain, label } of labels) {
  const s = saved[domain];
  if (s?.title) cases.push({ name: domain, label, signals: s });
  else unreachable++;
}
const fixtureLabels = JSON.parse(
  readFileSync(path.join(fixturesDir, "labels.json"), "utf8"),
) as Record<string, PageClass>;
for (const file of readdirSync(fixturesDir)
  .filter((f) => f.endsWith(".html"))
  .sort()) {
  const name = file.replace(/\.html$/, "");
  const label = fixtureLabels[name];
  if (!label) continue;
  cases.push({
    name: `fixture:${name}`,
    label,
    signals: signalsFromHtml(readFileSync(path.join(fixturesDir, file), "utf8")),
  });
}

function report(title: string, pick: (s: PageSignals) => PageSignals): void {
  const matrix = new Map<string, number>();
  let correct = 0;
  let abstained = 0;
  const wrong: string[] = [];
  for (const c of cases) {
    const got = classifyPage(pick(c.signals), model).biome;
    const key = `${c.label}>${got ?? "abstain"}`;
    matrix.set(key, (matrix.get(key) ?? 0) + 1);
    if (got === null) abstained++;
    else if (got === c.label) correct++;
    else wrong.push(`${c.name} (${c.label} -> ${got})`);
  }
  const answered = cases.length - abstained;
  const pct = (n: number, d: number) => (d === 0 ? "-" : `${((100 * n) / d).toFixed(1)}%`);
  console.log(
    `\n== ${title}: ${cases.length} pages (${unreachable} eval domains unreachable, skipped)`,
  );
  console.log(
    `accuracy on answered ${pct(correct, answered)} (${correct}/${answered}), abstain ${pct(abstained, cases.length)}, overall ${pct(correct, cases.length)}`,
  );
  const cols = [...PAGE_CLASSES, "abstain"];
  const short = (s: string) => s.slice(0, 7).padStart(8);
  console.log(`${"want\\got".padEnd(10)}${cols.map(short).join("")}`);
  for (const want of PAGE_CLASSES) {
    console.log(
      `${want.padEnd(10)}${cols.map((g) => String(matrix.get(`${want}>${g}`) ?? 0).padStart(8)).join("")}`,
    );
  }
  if (wrong.length > 0) console.log(`wrong: ${wrong.join(", ")}`);
}

report("full page signals", (s) => s);
report("title only", (s) => ({ title: s.title }));
